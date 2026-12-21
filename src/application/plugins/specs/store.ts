import { randomUUID } from "node:crypto";
import {
  ALL_SPECS_LIMIT,
  formatOwner,
  type OwnerAddress,
  type ProjectSpecSummary,
  parseValue,
  SPEC_LIMITS,
  type Spec,
  type SpecSummary,
  specContextProblems,
  specSchema,
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";
import {
  createDocuments,
  currentContext,
  folderFor,
  inlineContext,
  readDocuments,
  recordDocuments,
  saveAttachment,
  saveDocuments,
} from "./documents.js";

/** One row per spec. Step content and step states are one JSON document, checked on every read. */
export const SPECS_MIGRATIONS: PluginMigrations = {
  plugin: "specs",
  scripts: [
    "CREATE TABLE IF NOT EXISTS code60_specs (" +
      "id TEXT PRIMARY KEY, project_path TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, " +
      "revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS code60_specs_project ON code60_specs (project_path, updated_at)",
    `CREATE TABLE IF NOT EXISTS code60_capabilities(project_path TEXT NOT NULL,id TEXT PRIMARY KEY,folder TEXT NOT NULL,layout INTEGER NOT NULL,hashes TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS code60_approved_outcomes(project_path TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(project_path,id,revision));
      CREATE TABLE IF NOT EXISTS code60_file_history(project_path TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,author TEXT NOT NULL,at TEXT NOT NULL,body TEXT NOT NULL);`,
  ],
};

/** A spec's owner is always its own Work Owner (REQ-1.2). */
const specOwner = (id: string): OwnerAddress => formatOwner({ kind: "spec", specId: id });

/** A spec as it starts: the intent is a draft and the other steps are empty. */
export const newSpec = (title: string, intent: string, at: string): Spec => {
  const id = randomUUID();
  return {
    id,
    title,
    intent,
    requirements: [],
    design: null,
    plan: null,
    steps: {
      intent: { status: "draft" },
      requirements: { status: "empty" },
      design: { status: "empty" },
      plan: { status: "empty" },
    },
    context: [],
    owner: specOwner(id),
    revision: 1,
    createdAt: at,
    updatedAt: at,
  };
};

type SpecContent = Pick<
  Spec,
  | "intent"
  | "requirementsMarkdown"
  | "designMarkdown"
  | "requirements"
  | "design"
  | "plan"
  | "planMarkdown"
  | "steps"
  | "run"
  | "context"
  | "owner"
>;

/** Specs in the connected database, keyed by project path. */
export interface SpecStore {
  /** The project's specs, most recently changed first. */
  list(project: string): SpecSummary[];
  /**
   * Specs of the projects `known` maps from path to stored ID, most recently changed first, at
   * most `ALL_SPECS_LIMIT`. Rows of a project the database no longer knows are left out.
   */
  listAll(known: ReadonlyMap<string, string>): ProjectSpecSummary[];
  /** Throws when the spec is missing or belongs to another project. */
  get(project: string, id: string): Spec;
  forWorker(project: string, approved: Spec): Spec;
  lastApproved(project: string, id: string): Spec | undefined;
  approved(project: string, id: string, revision: number): Spec | undefined;
  create(project: string, spec: Spec): void;
  /** Saves `spec` when the stored revision is `spec.revision - 1`; throws when it is stale. */
  save(project: string, spec: Spec, previousContext?: Spec["context"]): void;
  /**
   * Renames a spec when its task is renamed. A title is not content a person approves, so the
   * revision stays: a queued spec stays queued.
   */
  retitle(project: string, id: string, title: string, at: string): void;
  delete(project: string, id: string): boolean;
  /** The spec whose plan a person ran as `workflowId`, in any project; undefined for none. */
  ofRun(workflowId: string): { project: string; specId: string } | undefined;
}

const columns = "id, title, content, revision, created_at AS createdAt, updated_at AS updatedAt";

function readSpec(row: Record<string, unknown>): Spec {
  let content: unknown;
  try {
    content = JSON.parse(String(row.content));
  } catch {
    throw new Error("This spec is unreadable");
  }
  // Specs saved before context existed have no `context`; the schema reads them as having none.
  const spec = parseValue(specSchema, {
    // Folder-backed records persist state only. Reconstruct document text at
    // the point of use, including on a cold start. Lists need just the state.
    ...(content && typeof content === "object" && !("intent" in content)
      ? { intent: "", requirements: [], design: null, plan: null }
      : {}),
    ...(content as Partial<SpecContent>),
    id: row.id,
    title: row.title,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
  // Specs saved before owners existed get theirs here, and keep it with their next save (REQ-2.1).
  return spec.owner ? spec : { ...spec, owner: specOwner(spec.id) };
}

/** The owner a stored row saved, or undefined when it saved none (an older spec). */
function savedOwner(row: Record<string, unknown> | undefined): string | undefined {
  const owner = row?.owner;
  return typeof owner === "string" ? owner : undefined;
}

const contentOf = (spec: Spec, folder: boolean): string =>
  JSON.stringify({
    ...(folder
      ? {}
      : {
          intent: spec.intent,
          requirements: spec.requirements,
          requirementsMarkdown: spec.requirementsMarkdown,
          designMarkdown: spec.designMarkdown,
          design: spec.design,
          plan: spec.plan,
          planMarkdown: spec.planMarkdown,
        }),
    steps: spec.steps,
    context: spec.context,
    ...(spec.run ? { run: spec.run } : {}),
    owner: spec.owner ?? specOwner(spec.id),
  } satisfies Partial<SpecContent>);

/** The summary of a stored row; null when the row is damaged, so it hides no other spec. */
function summaryOf(row: Record<string, unknown>): SpecSummary | null {
  try {
    const spec = readSpec(row);
    return {
      id: spec.id,
      title: spec.title,
      steps: spec.steps,
      revision: spec.revision,
      updatedAt: spec.updatedAt,
      contextItems: spec.context.length,
    };
  } catch {
    return null;
  }
}

export function specStore(
  store: PluginStore,
  onExternalEdit?: (project: string, spec: Spec) => void,
): SpecStore {
  return {
    list: (project) =>
      store
        .all(
          `SELECT ${columns} FROM code60_specs WHERE project_path = ? ORDER BY updated_at DESC, id`,
          project,
        )
        .flatMap((row) => summaryOf(row) ?? []),
    listAll: (known) => {
      const specs: ProjectSpecSummary[] = [];
      for (const row of store.all(
        `SELECT project_path AS projectPath, ${columns} FROM code60_specs ORDER BY updated_at DESC, id`,
      )) {
        const projectId = known.get(String(row.projectPath));
        const summary = projectId === undefined ? null : summaryOf(row);
        if (projectId === undefined || !summary) continue;
        specs.push({ ...summary, projectId });
        if (specs.length === ALL_SPECS_LIMIT) break;
      }
      return specs;
    },
    lastApproved: (project, id) => {
      const row = store.get(
        "SELECT body FROM code60_approved_outcomes WHERE project_path=? AND id=? ORDER BY revision DESC LIMIT 1",
        project,
        id,
      );
      return row ? parseValue(specSchema, JSON.parse(String(row.body))) : undefined;
    },
    approved: (project, id, revision) => {
      const row = store.get(
        "SELECT body FROM code60_approved_outcomes o WHERE project_path=? AND id=? AND revision=? AND EXISTS(SELECT 1 FROM code60_specs s WHERE s.id=o.id AND s.project_path=o.project_path)",
        project,
        id,
        revision,
      );
      return row ? parseValue(specSchema, JSON.parse(String(row.body))) : undefined;
    },
    forWorker: (project, approved) => {
      if (!store.capabilityRoot) return approved;
      return { ...approved, context: currentContext(store, project, approved.id) };
    },
    get: (project, id) => {
      const row = store.get(
        `SELECT ${columns} FROM code60_specs WHERE project_path = ? AND id = ?`,
        project,
        id,
      );
      if (!row) throw new Error("This spec no longer exists");
      const spec = readSpec(row);
      if (!store.capabilityRoot) return spec;
      const folder = store.get(
        "SELECT layout FROM code60_capabilities WHERE project_path=? AND id=?",
        project,
        id,
      );
      if (!folder || folder.layout === 1) {
        folderFor(store, project, id);
        return specStore(store, onExternalEdit).get(project, id);
      }
      const observed = readDocuments(store, project, spec);
      const live = currentContext(store, project, id);
      // A revision-only client must also detect a stale editor. Track only the
      // file fingerprints, preserving unavailable entries and approval state.
      let changedFile = false;
      for (const saved of spec.context) {
        const item = live.find((entry) => entry.id === saved.id);
        if (item?.fileDigest && item.fileDigest !== saved.fileDigest) {
          saved.fileDigest = item.fileDigest;
          changedFile = true;
        }
      }
      if (observed || changedFile) {
        const refreshed = parseValue(specSchema, {
          ...spec,
          revision: spec.revision + 1,
          updatedAt: new Date().toISOString(),
        });
        if (
          !store.run(
            "UPDATE code60_specs SET content=?,revision=?,updated_at=? WHERE project_path=? AND id=? AND revision=?",
            contentOf(refreshed, true),
            refreshed.revision,
            refreshed.updatedAt,
            project,
            id,
            spec.revision,
          )
        )
          throw new Error("Reopen the changed spec.");
        refreshed.context = live;
        if (observed) {
          recordDocuments(store, project, refreshed, observed);
          onExternalEdit?.(project, refreshed);
        }
        return refreshed;
      }
      spec.context = live;
      return parseValue(specSchema, spec);
    },
    create: (project, spec) => {
      if (spec.owner && spec.owner !== specOwner(spec.id))
        throw new Error("A spec is owned by its own Work Owner.");
      const count = store.get(
        "SELECT COUNT(*) AS count FROM code60_specs WHERE project_path = ?",
        project,
      );
      if (Number(count?.count ?? 0) >= SPEC_LIMITS.specs)
        throw new Error(`A project can have at most ${SPEC_LIMITS.specs} specs`);
      createDocuments(store, project, spec);
      store.run(
        "INSERT INTO code60_specs (id, project_path, title, content, revision, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
        spec.id,
        project,
        spec.title,
        contentOf(spec, !!store.capabilityRoot),
        spec.revision,
        spec.createdAt,
        spec.updatedAt,
      );
      recordDocuments(store, project, spec, undefined);
    },
    save: (project, spec, previousContext) => {
      // A spec's owner is fixed when it is created (REQ-1.6).
      const stored = savedOwner(
        store.get(
          "SELECT json_extract(content, '$.owner') AS owner FROM code60_specs " +
            "WHERE project_path = ? AND id = ?",
          project,
          spec.id,
        ),
      );
      if ((spec.owner ?? specOwner(spec.id)) !== (stored ?? specOwner(spec.id)))
        throw new Error("A spec's owner cannot change.");
      const prior = store.get(
        `SELECT ${columns} FROM code60_specs WHERE project_path=? AND id=?`,
        project,
        spec.id,
      );
      if (!prior || Number(prior.revision) !== spec.revision - 1)
        throw new Error("This spec changed since it was read. Read it again and retry.");
      const original = readSpec(prior);
      const digests = store.capabilityRoot
        ? saveDocuments(store, project, original, spec)
        : undefined;
      // The live view can omit a temporarily unavailable file. Only an explicit
      // removal from that view may discard its persisted attachment identity.
      let metadata = spec;
      if (digests) {
        const context = previousContext
          ? [
              ...spec.context,
              ...original.context.filter(
                (item) => !previousContext.some((visible) => visible.id === item.id),
              ),
            ]
          : original.context;
        if (previousContext) {
          const problem = specContextProblems(context, "files");
          if (problem) throw new Error(problem);
          saveAttachment(folderFor(store, project, spec.id), previousContext, spec.context);
          spec.context = inlineContext(spec.context);
        }
        metadata = { ...spec, context: inlineContext(context) };
      } else if (store.capabilityRoot && previousContext) {
        // Specs from before capability folders still have their documents in SQLite.
        createDocuments(store, project, spec);
      }
      const changed = store.run(
        "UPDATE code60_specs SET title = ?, content = ?, revision = ?, updated_at = ? " +
          "WHERE project_path = ? AND id = ? AND revision = ?",
        spec.title,
        contentOf(metadata, !!digests || (!!store.capabilityRoot && !!previousContext)),
        spec.revision,
        spec.updatedAt,
        project,
        spec.id,
        spec.revision - 1,
      );
      if (changed === 0)
        throw new Error("This spec changed since it was read. Read it again and retry.");
      recordDocuments(store, project, spec, digests);
      // Removing or shortening an earlier body may free space for a file
      // that was only a reference in the submitted view.
      if (digests && previousContext?.some((item) => item.fileOnly))
        spec.context = currentContext(store, project, spec.id);
    },
    retitle: (project, id, title, at) => {
      store.run(
        "UPDATE code60_specs SET title = ?, updated_at = ? WHERE project_path = ? AND id = ? AND title != ?",
        title,
        at,
        project,
        id,
        title,
      );
    },
    ofRun: (workflowId) => {
      const row = store.get(
        "SELECT project_path AS projectPath, id FROM code60_specs " +
          "WHERE json_extract(content, '$.run.workflowId') = ? ORDER BY updated_at DESC, id LIMIT 1",
        workflowId,
      );
      return row ? { project: String(row.projectPath), specId: String(row.id) } : undefined;
    },
    delete: (project, id) => {
      store.run("DELETE FROM code60_capabilities WHERE project_path=? AND id=?", project, id);
      return (
        store.run("DELETE FROM code60_specs WHERE project_path = ? AND id = ?", project, id) > 0
      );
    },
  };
}
