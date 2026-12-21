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
  specSchema,
  specStepsApproved,
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";
import { readAttachments, saveAttachments } from "./attachments.js";
import { createDocuments, readDocuments, recordDocuments, saveDocuments } from "./documents.js";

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
    `CREATE TABLE IF NOT EXISTS code60_spec_attachments(
      project_path TEXT NOT NULL, spec_id TEXT NOT NULL, item_id TEXT NOT NULL,
      path TEXT NOT NULL, metadata TEXT NOT NULL,
      PRIMARY KEY(project_path,spec_id,item_id), UNIQUE(project_path,spec_id,path));
      UPDATE code60_capabilities SET layout=2 WHERE layout=1;`,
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
  lastApproved(project: string, id: string): Spec | undefined;
  approved(project: string, id: string, revision: number): Spec | undefined;
  create(project: string, spec: Spec): void;
  /** Saves `spec` when the stored revision is `spec.revision - 1`; throws when it is stale. */
  save(project: string, spec: Spec, previousContext?: Spec["context"]): void;
  withCurrentContext(project: string, approved: Spec): Spec;
  /**
   * Renames a spec when its task is renamed. A title is not content a person approves, so the
   * revision stays: a queued spec stays queued.
   */
  retitle(project: string, id: string, title: string, at: string): void;
  delete(project: string, id: string): boolean;
  /** The spec whose plan a person ran as `workflowId`, in any project; undefined for none. */
  ofRun(workflowId: string): { project: string; specId: string } | undefined;
}

const columns = `id, title, content, revision, created_at AS createdAt, updated_at AS updatedAt,
  CASE WHEN json_valid(content) THEN json_type(content, '$.intent') END AS structured,
  (SELECT COUNT(*) FROM code60_spec_attachments a WHERE a.spec_id=code60_specs.id AND a.project_path=code60_specs.project_path) AS attachments`;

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

const contentOf = (spec: Spec, folder: boolean, bound = folder): string =>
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
    context: bound ? [] : spec.context,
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
      contextItems: spec.context.length + Number(row.attachments),
    };
  } catch {
    return null;
  }
}

/** Before folder-backed specs, the approved row itself was the source of truth.
 * Pin it before changing context, or when resuming an already queued legacy build.
 * Never infer an outcome from Markdown, a draft, or a different revision. */
function legacyApproval(store: PluginStore, project: string, id: string, target?: number) {
  const row = store.get(
    `SELECT ${columns} FROM code60_specs WHERE project_path=? AND id=?`,
    project,
    id,
  );
  if (!row?.structured || (target !== undefined && target !== row.revision)) return;
  const spec = readSpec(row);
  if (
    !specStepsApproved(spec.steps) ||
    spec.steps.intent.approvedRevision !== undefined ||
    spec.steps.requirements.approvedRevision !== undefined ||
    store.get("SELECT 1 FROM code60_approved_outcomes WHERE project_path=? AND id=?", project, id)
  )
    return;
  spec.steps.intent.approvedRevision = spec.revision;
  spec.steps.requirements.approvedRevision = spec.revision;
  store.transaction(() => {
    if (
      !store.run(
        `UPDATE code60_specs SET content=json_set(content,
      '$.steps.intent.approvedRevision',revision,'$.steps.requirements.approvedRevision',revision)
      WHERE project_path=? AND id=? AND revision=? AND content=?`,
        project,
        id,
        spec.revision,
        String(row.content),
      )
    )
      throw new Error("Reopen the changed spec.");
    recordDocuments(store, project, spec, undefined);
  });
  return spec;
}

/** Only move inline context. Never render or parse any structured spec step here. */
function materializeContext(store: PluginStore, project: string, spec: Spec) {
  store.transaction(() => {
    if (
      !store.get(
        "SELECT 1 FROM code60_capabilities WHERE project_path=? AND id=?",
        project,
        spec.id,
      )
    )
      createDocuments(store, project, spec, true);
    if (!spec.context.length) return;
    saveAttachments(store, project, spec, [], true);
    if (
      !store.run(
        "UPDATE code60_specs SET content=json_set(content,'$.context',json('[]')) WHERE project_path=? AND id=? AND revision=?",
        project,
        spec.id,
        spec.revision,
      )
    )
      throw new Error("Reopen the changed spec.");
  });
}

/** A search may be the first access to a pre-attachment spec. Avoid reading its draft documents. */
export function materializeInlineAttachments(store: PluginStore, project: string, id: string) {
  const row = store.get(
    `SELECT ${columns} FROM code60_specs WHERE project_path=? AND id=?`,
    project,
    id,
  );
  if (!store.capabilityRoot || !row) return;
  const spec = readSpec(row);
  if (spec.context.length || row.structured) materializeContext(store, project, spec);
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
      return row
        ? parseValue(specSchema, JSON.parse(String(row.body)))
        : legacyApproval(store, project, id);
    },
    approved: (project, id, revision) => {
      const row = store.get(
        "SELECT body FROM code60_approved_outcomes o WHERE project_path=? AND id=? AND revision=? AND EXISTS(SELECT 1 FROM code60_specs s WHERE s.id=o.id AND s.project_path=o.project_path)",
        project,
        id,
        revision,
      );
      return row
        ? parseValue(specSchema, JSON.parse(String(row.body)))
        : legacyApproval(store, project, id, revision);
    },
    withCurrentContext: (project, approved) => {
      // Never read a draft document into a queued build, even if the draft is unreadable.
      const row = store.get(
        `SELECT ${columns} FROM code60_specs WHERE project_path=? AND id=?`,
        project,
        approved.id,
      );
      if (!row) throw new Error("This spec no longer exists");
      const current = readSpec(row);
      if (store.capabilityRoot && current.context.length)
        materializeContext(store, project, current);
      const context = store.capabilityRoot
        ? readAttachments(store, project, approved.id)
        : current.context;
      return { ...approved, context: context.filter((item) => !item.attachment?.unavailable) };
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
      if (
        row.structured &&
        specStepsApproved(spec.steps) &&
        !spec.steps.requirements.approvedRevision
      ) {
        const original = legacyApproval(store, project, id);
        if (original) spec.steps = original.steps;
      }
      if (spec.context.length) materializeContext(store, project, spec);
      spec.context = readAttachments(store, project, id);
      if (row.structured) return spec;
      const observed = readDocuments(store, project, spec);
      if (observed) {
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
        recordDocuments(store, project, refreshed, observed);
        onExternalEdit?.(project, refreshed);
        return refreshed;
      }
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
      if (store.capabilityRoot && spec.context.length) saveAttachments(store, project, spec, []);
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
      if (
        store.capabilityRoot &&
        previousContext &&
        !store.get(
          "SELECT 1 FROM code60_capabilities WHERE project_path=? AND id=?",
          project,
          spec.id,
        )
      )
        materializeContext(store, project, readSpec(prior));
      const digests =
        store.capabilityRoot && !prior.structured
          ? saveDocuments(store, project, readSpec(prior), spec)
          : undefined;
      if (store.capabilityRoot && previousContext)
        saveAttachments(store, project, spec, previousContext);
      const changed = store.run(
        "UPDATE code60_specs SET title = ?, content = ?, revision = ?, updated_at = ? " +
          "WHERE project_path = ? AND id = ? AND revision = ?",
        spec.title,
        contentOf(spec, !!digests, !!store.capabilityRoot),
        spec.revision,
        spec.updatedAt,
        project,
        spec.id,
        spec.revision - 1,
      );
      if (changed === 0)
        throw new Error("This spec changed since it was read. Read it again and retry.");
      recordDocuments(store, project, spec, digests);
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
      store.run(
        "DELETE FROM code60_spec_attachments WHERE project_path=? AND spec_id=?",
        project,
        id,
      );
      store.run("DELETE FROM code60_capabilities WHERE project_path=? AND id=?", project, id);
      return (
        store.run("DELETE FROM code60_specs WHERE project_path = ? AND id = ?", project, id) > 0
      );
    },
  };
}
