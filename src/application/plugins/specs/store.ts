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
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";

/** One row per spec. Step content and step states are one JSON document, checked on every read. */
export const SPECS_MIGRATIONS: PluginMigrations = {
  plugin: "specs",
  scripts: [
    "CREATE TABLE IF NOT EXISTS code60_specs (" +
      "id TEXT PRIMARY KEY, project_path TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, " +
      "revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS code60_specs_project ON code60_specs (project_path, updated_at)",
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
  "intent" | "requirements" | "design" | "plan" | "steps" | "run" | "context" | "owner"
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
  create(project: string, spec: Spec): void;
  /** Saves `spec` when the stored revision is `spec.revision - 1`; throws when it is stale. */
  save(project: string, spec: Spec): void;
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

const contentOf = (spec: Spec): string =>
  JSON.stringify({
    intent: spec.intent,
    requirements: spec.requirements,
    design: spec.design,
    plan: spec.plan,
    steps: spec.steps,
    context: spec.context,
    ...(spec.run ? { run: spec.run } : {}),
    owner: spec.owner ?? specOwner(spec.id),
  } satisfies SpecContent);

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

export function specStore(store: PluginStore): SpecStore {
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
    get: (project, id) => {
      const row = store.get(
        `SELECT ${columns} FROM code60_specs WHERE project_path = ? AND id = ?`,
        project,
        id,
      );
      if (!row) throw new Error("This spec no longer exists");
      return readSpec(row);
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
      store.run(
        "INSERT INTO code60_specs (id, project_path, title, content, revision, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
        spec.id,
        project,
        spec.title,
        contentOf(spec),
        spec.revision,
        spec.createdAt,
        spec.updatedAt,
      );
    },
    save: (project, spec) => {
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
      const changed = store.run(
        "UPDATE code60_specs SET title = ?, content = ?, revision = ?, updated_at = ? " +
          "WHERE project_path = ? AND id = ? AND revision = ?",
        spec.title,
        contentOf(spec),
        spec.revision,
        spec.updatedAt,
        project,
        spec.id,
        spec.revision - 1,
      );
      if (changed === 0)
        throw new Error("This spec changed since it was read. Read it again and retry.");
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
    delete: (project, id) =>
      store.run("DELETE FROM code60_specs WHERE project_path = ? AND id = ?", project, id) > 0,
  };
}
