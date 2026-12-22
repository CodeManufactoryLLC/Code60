import {
  FACTORY_DEFAULT_SETTINGS,
  type FactoryItem,
  type FactorySettings,
  modelSettingsSchema,
  type SpecTask,
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";

/** One row per project's Factory, and one per task that has a spec. A spec serves one task. */
export const FACTORY_MIGRATIONS: PluginMigrations = {
  plugin: "factory",
  scripts: [
    "CREATE TABLE IF NOT EXISTS code60_factory (" +
      "project_path TEXT PRIMARY KEY, enabled INTEGER NOT NULL, revision INTEGER NOT NULL, " +
      "updated_at TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS code60_factory_items (" +
      "project_path TEXT NOT NULL, task_id TEXT NOT NULL, spec_id TEXT NOT NULL, " +
      "approved_revision INTEGER, updated_at TEXT NOT NULL, PRIMARY KEY (project_path, task_id));" +
      "CREATE UNIQUE INDEX IF NOT EXISTS code60_factory_items_spec " +
      "ON code60_factory_items (project_path, spec_id)",
    // Settings a person saved, and the build the Factory last started for a task.
    "ALTER TABLE code60_factory ADD COLUMN settings TEXT;" +
      "ALTER TABLE code60_factory ADD COLUMN last_started_at TEXT;" +
      "ALTER TABLE code60_factory_items ADD COLUMN build TEXT",
    // The line's gates, one row for every project.
    "CREATE TABLE IF NOT EXISTS code60_factory_line (" +
      "id INTEGER PRIMARY KEY CHECK (id = 1), settings TEXT, revision INTEGER NOT NULL, " +
      "pulled_at TEXT, updated_at TEXT NOT NULL)",
    // A new change may replace the active item. Keep the evidence of earlier merges.
    `CREATE TABLE IF NOT EXISTS code60_deliveries(
      project_path TEXT NOT NULL,spec_id TEXT NOT NULL,revision INTEGER NOT NULL,
      merge_commit TEXT NOT NULL,pull INTEGER NOT NULL,merged_at TEXT NOT NULL,
      checks TEXT NOT NULL,workflow_id TEXT,
      PRIMARY KEY(project_path,spec_id,merge_commit))`,
    // Older hosts must never deliver a build while a human amendment is pending.
    "CREATE INDEX IF NOT EXISTS code60_factory_active_builds ON code60_factory_items(project_path,approved_revision)",
    // Older readers would drop pinned model settings and run a different model.
    "ALTER TABLE code60_factory_items ADD COLUMN model_settings TEXT",
    // An older Factory would silently start builds without the project's verification policy.
    `UPDATE code60_factory SET settings = json_insert(settings, '$.verification',
      json('{"skipIndependentVerification":false,"newVerifierPerRound":true,"monotonicScope":false,"enforceMaxRounds":false,"maxRounds":3,"untilResolved":false,"level":"high"}'))
      WHERE json_valid(settings)`,
  ],
  // The specs a system gate asked the spec's Work Owner about. Older readers ignore the column, so
  // it does not raise the format (VER-4.1.3).
  columns: [{ table: "code60_factory_line", name: "asked", type: "TEXT" }],
};

interface FactoryState {
  enabled: boolean;
  /** 0 until the project's Factory is first saved. */
  revision: number;
  settings: FactorySettings;
  lastStartedAt?: string;
}

/** How a merge commit's checks ended: `accepted` when some failed and were judged unrelated. */
export type FactoryMergeEvidence = "passed" | "none" | "accepted";

/** Factory state in the connected database, keyed by project path. */
export interface FactoryStore {
  state(project: string): FactoryState;
  /** Saves the switch and settings when the stored revision is `revision`; throws when stale. */
  save(
    project: string,
    next: Pick<FactoryState, "enabled" | "settings">,
    revision: number,
    at: string,
  ): FactoryState;
  /** Records that a build started now; not a change a person made, so no new revision. */
  started(project: string, at: string): void;
  /** Projects whose Factory is on. */
  enabledProjects(): string[];
  /** Every saved Factory: its project, its switch and when it last started a build. */
  saved(): { project: string; enabled: boolean; lastStartedAt?: string }[];
  items(project: string): FactoryItem[];
  itemOfTask(project: string, taskId: string): FactoryItem | undefined;
  itemOfSpec(project: string, specId: string): FactoryItem | undefined;
  saveItem(project: string, item: FactoryItem, at: string, checks?: FactoryMergeEvidence): void;
  deliveries(project: string, specId: string): NonNullable<SpecTask["deliveries"]>;
  deleteItem(project: string, taskId: string): void;
  /**
   * The spec the Factory builds or last built with `workflowId`, as its latest workflow or the
   * first workflow of its build, in any project; undefined for none.
   */
  specOfWorkflow(workflowId: string): { project: string; specId: string } | undefined;
}

const itemColumns =
  "task_id AS taskId, spec_id AS specId, approved_revision AS approvedRevision, build, model_settings";

type Build = Pick<
  FactoryItem,
  | "provider"
  | "verifier"
  | "builtWith"
  | "workflowId"
  | "workflowIds"
  | "amendment"
  | "amendedReview"
  | "submissionStarted"
  | "builtRevision"
  | "attempts"
  | "startedAt"
  | "firstStartedAt"
  | "doneAt"
  | "building"
  | "note"
  | "detail"
  | "commit"
  | "specFileCommit"
  | "opening"
  | "pull"
  | "repository"
  | "pullState"
  | "sent"
  | "stage"
  | "buildWorkflowId"
  | "headBranch"
  | "reviews"
  | "approvedCommit"
  | "accepted"
  | "rerun"
  | "findings"
  | "guidance"
  | "commenting"
  | "repairing"
  | "updating"
  | "updates"
  | "cleanUpdates"
  | "mergedAt"
  | "baseCommit"
  | "merging"
  | "mergeAsked"
  | "mergeCommit"
  | "labels"
  | "stoppedAt"
  | "asked"
  | "extraReviews"
  | "heldFor"
  | "releasedFor"
  | "passed"
  | "escalation"
>;

const json = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const readItem = (row: Record<string, unknown>): FactoryItem => ({
  taskId: String(row.taskId),
  specId: String(row.specId),
  ...(row.approvedRevision === null || row.approvedRevision === undefined
    ? {}
    : { approvedRevision: Number(row.approvedRevision) }),
  ...(json(row.build) as Build),
  ...(typeof row.model_settings === "string"
    ? { modelSettings: modelSettingsSchema.parse(JSON.parse(row.model_settings)) }
    : {}),
});

const buildOf = ({
  provider,
  verifier,
  builtWith,
  workflowId,
  workflowIds,
  amendment,
  amendedReview,
  submissionStarted,
  builtRevision,
  attempts,
  startedAt,
  firstStartedAt,
  doneAt,
  building,
  note,
  detail,
  commit,
  specFileCommit,
  opening,
  pull,
  repository,
  pullState,
  sent,
  stage,
  buildWorkflowId,
  headBranch,
  reviews,
  approvedCommit,
  accepted,
  rerun,
  findings,
  guidance,
  commenting,
  repairing,
  updating,
  updates,
  cleanUpdates,
  mergedAt,
  baseCommit,
  merging,
  mergeAsked,
  mergeCommit,
  labels,
  stoppedAt,
  asked,
  extraReviews,
  heldFor,
  releasedFor,
  passed,
  escalation,
}: FactoryItem): Build => ({
  ...(escalation ? { escalation } : {}),
  ...(passed ? { passed } : {}),
  ...(heldFor ? { heldFor } : {}),
  ...(releasedFor ? { releasedFor } : {}),
  ...(provider ? { provider } : {}),
  ...(verifier ? { verifier } : {}),
  ...(builtWith ? { builtWith } : {}),
  ...(asked ? { asked } : {}),
  ...(labels ? { labels } : {}),
  ...(stoppedAt ? { stoppedAt } : {}),
  ...(extraReviews ? { extraReviews } : {}),
  ...(merging ? { merging } : {}),
  ...(mergeAsked ? { mergeAsked } : {}),
  ...(mergeCommit ? { mergeCommit } : {}),
  ...(stage ? { stage } : {}),
  ...(buildWorkflowId ? { buildWorkflowId } : {}),
  ...(headBranch ? { headBranch } : {}),
  ...(reviews ? { reviews } : {}),
  ...(approvedCommit ? { approvedCommit } : {}),
  ...(accepted ? { accepted } : {}),
  ...(rerun ? { rerun } : {}),
  ...(findings ? { findings } : {}),
  ...(guidance ? { guidance } : {}),
  ...(commenting ? { commenting } : {}),
  ...(repairing ? { repairing } : {}),
  ...(updating ? { updating } : {}),
  ...(updates ? { updates } : {}),
  ...(cleanUpdates ? { cleanUpdates } : {}),
  ...(mergedAt ? { mergedAt } : {}),
  ...(baseCommit ? { baseCommit } : {}),
  ...(commit ? { commit } : {}),
  ...(specFileCommit ? { specFileCommit } : {}),
  ...(opening ? { opening } : {}),
  ...(pull ? { pull } : {}),
  ...(repository ? { repository } : {}),
  ...(pullState ? { pullState } : {}),
  ...(sent?.length ? { sent } : {}),
  ...(workflowId ? { workflowId } : {}),
  ...(workflowIds?.length ? { workflowIds } : {}),
  ...(amendment ? { amendment } : {}),
  ...(amendedReview ? { amendedReview } : {}),
  ...(submissionStarted ? { submissionStarted } : {}),
  ...(builtRevision ? { builtRevision } : {}),
  ...(attempts ? { attempts } : {}),
  ...(startedAt ? { startedAt } : {}),
  ...(firstStartedAt ? { firstStartedAt } : {}),
  ...(doneAt ? { doneAt } : {}),
  ...(building ? { building } : {}),
  ...(note ? { note } : {}),
  ...(note && detail ? { detail } : {}),
});

export function factoryStore(store: PluginStore): FactoryStore {
  const state = (project: string): FactoryState => {
    const row = store.get(
      "SELECT enabled, revision, settings, last_started_at AS lastStartedAt FROM code60_factory WHERE project_path = ?",
      project,
    );
    if (!row) return { enabled: false, revision: 0, settings: { ...FACTORY_DEFAULT_SETTINGS } };
    const settings = json(row.settings) as Partial<FactorySettings>;
    return {
      enabled: Number(row.enabled) === 1,
      revision: Number(row.revision),
      settings: {
        ...FACTORY_DEFAULT_SETTINGS,
        ...settings,
        verification: { ...FACTORY_DEFAULT_SETTINGS.verification, ...settings?.verification },
      },
      ...(typeof row.lastStartedAt === "string" ? { lastStartedAt: row.lastStartedAt } : {}),
    };
  };
  const item = (where: string, project: string, id: string): FactoryItem | undefined => {
    const row = store.get(
      `SELECT ${itemColumns} FROM code60_factory_items WHERE project_path = ? AND ${where} = ?`,
      project,
      id,
    );
    return row && readItem(row);
  };
  return {
    state,
    save: (project, next, revision, at) =>
      store.transaction(() => {
        const saved = state(project);
        if (saved.revision !== revision)
          throw new Error("The Factory changed. Reload and try again.");
        store.run(
          "INSERT INTO code60_factory (project_path, enabled, revision, settings, updated_at) " +
            "VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_path) DO UPDATE SET " +
            "enabled = excluded.enabled, revision = excluded.revision, " +
            "settings = excluded.settings, updated_at = excluded.updated_at",
          project,
          next.enabled ? 1 : 0,
          revision + 1,
          JSON.stringify(next.settings),
          at,
        );
        return state(project);
      }),
    started: (project, at) => {
      store.run(
        "UPDATE code60_factory SET last_started_at = ? WHERE project_path = ?",
        at,
        project,
      );
    },
    enabledProjects: () =>
      store
        .all(
          "SELECT project_path AS path FROM code60_factory WHERE enabled = 1 ORDER BY project_path",
        )
        .map((row) => String(row.path)),
    saved: () =>
      store
        .all(
          "SELECT project_path AS path, enabled, last_started_at AS lastStartedAt FROM code60_factory ORDER BY project_path",
        )
        .map((row) => ({
          project: String(row.path),
          enabled: Number(row.enabled) === 1,
          ...(typeof row.lastStartedAt === "string" ? { lastStartedAt: row.lastStartedAt } : {}),
        })),
    items: (project) =>
      store
        .all(
          `SELECT ${itemColumns} FROM code60_factory_items WHERE project_path = ? ORDER BY updated_at, task_id`,
          project,
        )
        .map(readItem),
    itemOfTask: (project, taskId) => item("task_id", project, taskId),
    itemOfSpec: (project, specId) => item("spec_id", project, specId),
    deliveries: (project, specId) =>
      store
        .all(
          "SELECT revision,merge_commit,pull,merged_at,checks FROM code60_deliveries WHERE project_path=? AND spec_id=? ORDER BY merged_at DESC,rowid DESC LIMIT 50",
          project,
          specId,
        )
        .map((row) => ({
          revision: Number(row.revision),
          commit: String(row.merge_commit),
          pull: Number(row.pull),
          mergedAt: String(row.merged_at),
          checks: row.checks === "passed" || row.checks === "accepted" ? row.checks : "none",
        })),
    saveItem: (project, entry, at, checks) => {
      const save = () => {
        const build = buildOf(entry);
        store.run(
          "INSERT INTO code60_factory_items (project_path, task_id, spec_id, approved_revision, build, model_settings, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_path, task_id) DO UPDATE SET " +
            "spec_id = excluded.spec_id, approved_revision = excluded.approved_revision, " +
            "build = excluded.build, model_settings = excluded.model_settings, updated_at = excluded.updated_at",
          project,
          entry.taskId,
          entry.specId,
          entry.approvedRevision ?? null,
          Object.keys(build).length ? JSON.stringify(build) : null,
          entry.modelSettings ? JSON.stringify(entry.modelSettings) : null,
          at,
        );
        if (checks && entry.mergeCommit && entry.mergedAt && entry.pull && entry.builtRevision) {
          store.run(
            "INSERT INTO code60_deliveries(project_path,spec_id,revision,merge_commit,pull,merged_at,checks,workflow_id) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(project_path,spec_id,merge_commit) DO NOTHING",
            project,
            entry.specId,
            entry.builtRevision,
            entry.mergeCommit,
            entry.pull,
            entry.mergedAt,
            checks,
            entry.workflowId ?? null,
          );
        }
      };
      if (checks) store.transaction(save);
      else save();
    },
    specOfWorkflow: (workflowId) => {
      const row = store.get(
        "SELECT project_path AS projectPath, spec_id AS specId FROM code60_factory_items " +
          "WHERE json_extract(build, '$.workflowId') = ? " +
          "OR json_extract(build, '$.buildWorkflowId') = ? ORDER BY updated_at DESC LIMIT 1",
        workflowId,
        workflowId,
      );
      return row ? { project: String(row.projectPath), specId: String(row.specId) } : undefined;
    },
    deleteItem: (project, taskId) => {
      store.run(
        "DELETE FROM code60_factory_items WHERE project_path = ? AND task_id = ?",
        project,
        taskId,
      );
    },
  };
}
