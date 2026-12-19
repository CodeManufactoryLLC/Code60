import { randomUUID } from "node:crypto";
import {
  canRunManually,
  type FactoryItem,
  NEW_PROJECT_TASK_STATUS,
  type ProjectTask,
  type ProjectTaskIssue,
  type ProjectTaskStatus,
  QUEUE_STATUS,
  SPEC_LIMITS,
  SPEC_STEPS,
  type Spec,
  type SpecContextItem,
} from "../../bridge/index.js";
import { factoryStore } from "./factory/store.js";
import { newSpec, specStore } from "./specs/store.js";
import type { PluginMigrations, PluginStore } from "./store.js";
import { projectTaskStore } from "./tasks/store.js";

/** A person approved every step, so the spec may be built as it is (KB-SUB-001). */
export const specApproved = (spec: Spec): boolean =>
  SPEC_STEPS.every((step) => spec.steps[step].status === "approved");

/**
 * Statuses a spec written again sends back to Spec: work on the task has not started, or it is
 * over. Building, In review, Deploying and Running keep going; the Factory checks the approved
 * revision itself before it builds.
 */
const REOPENED: readonly ProjectTaskStatus[] = [
  "ready",
  "factory-queued",
  "factory-attention",
  "done",
];

/** The status a task in `status` takes after its spec is saved as `spec`. */
export function settledStatus(status: ProjectTaskStatus, spec: Spec): ProjectTaskStatus {
  const approved = specApproved(spec);
  if (status === NEW_PROJECT_TASK_STATUS && approved) return "ready";
  if (!approved && REOPENED.includes(status)) return NEW_PROJECT_TASK_STATUS;
  return status;
}

/** A task's name as a spec title: single-line, trimmed, within the title limit. */
const titleOf = (name: string): string => name.slice(0, SPEC_LIMITS.title).trim();

/** How a pair change tells the Projects and Specs pages that their data changed. */
export interface PairNotices {
  tasks(): void;
  specs(): void;
}

export interface NewPair {
  name: string;
  /** The new spec's intent; the name when empty. */
  intent: string;
  tags?: readonly string[];
  context?: SpecContextItem[];
  creationId?: string | undefined;
  /** The GitHub issue Make spec made it from. */
  issue?: ProjectTaskIssue | undefined;
}

/**
 * Every task has exactly one spec and every spec exactly one task. They are made,
 * renamed and removed together here, and a spec's approval decides its task's status. Each method
 * runs inside the caller's database write.
 */
export class TaskSpecPairs {
  constructor(
    private readonly storage: () => PluginStore,
    private readonly notices: PairNotices,
    /** Cancels what the Factory runs for a task; the caller then forgets or keeps the item. */
    private readonly stop: (project: string, item: FactoryItem) => Promise<void>,
  ) {}

  /** Creates a spec and its task, which starts at the top of Spec. */
  create(project: string, fields: NewPair, at: string): { task: ProjectTask; spec: Spec } {
    const store = this.storage();
    const tasks = projectTaskStore(store);
    const title = titleOf(fields.name);
    const spec = newSpec(title, (fields.intent.trim() || title).slice(0, SPEC_LIMITS.intent), at);
    const id = randomUUID();
    if (fields.context) spec.context = fields.context;
    const task = tasks.createProjectTask(
      project,
      { id, specId: spec.id, name: title, tags: fields.tags ?? [], issue: fields.issue },
      at,
      { creationId: fields.creationId, insertSpec: () => specStore(store).create(project, spec) },
    );
    if (task.id !== id) return { task, spec: specStore(store).get(project, task.specId) };
    this.notices.tasks();
    this.notices.specs();
    return { task, spec };
  }

  /** Deletes a task and its spec together, and stops and forgets the Factory's work on it. */
  async delete(project: string, ref: { taskId: string } | { specId: string }): Promise<void> {
    const store = this.storage();
    const tasks = projectTaskStore(store);
    const task =
      "taskId" in ref
        ? tasks.projectTasks(project).find((entry) => entry.id === ref.taskId)
        : tasks.projectTaskOfSpec(project, ref.specId);
    const specId = task?.specId ?? ("specId" in ref ? ref.specId : undefined);
    const factory = factoryStore(store);
    const item = task && factory.itemOfTask(project, task.id);
    if (item) {
      await this.stop(project, item);
      factory.deleteItem(project, item.taskId);
    }
    if (task) tasks.deleteProjectTask(project, task.id);
    if (specId) specStore(store).delete(project, specId);
    this.notices.tasks();
    this.notices.specs();
  }

  /**
   * A spec was saved: its task takes the spec's title, moves to Ready once every step is approved,
   * and goes back to Spec when a step was written again (`settledStatus`). A queued task leaves the
   * queue, so a person approves and queues the new revision (KB-SUB-001).
   */
  specSaved(project: string, spec: Spec, at: string): void {
    const store = this.storage();
    const tasks = projectTaskStore(store);
    const before = tasks.projectTaskOfSpec(project, spec.id);
    if (!before) return;
    let task = before;
    if (task.name !== spec.title) {
      tasks.updateProjectTask(
        project,
        { id: task.id, revision: task.revision, name: spec.title },
        at,
      );
      task = tasks.projectTaskOfSpec(project, spec.id) ?? task;
    }
    const status = settledStatus(task.status, spec);
    if (status !== task.status) {
      if (task.status === QUEUE_STATUS) {
        const factory = factoryStore(store);
        const item = factory.itemOfTask(project, task.id);
        if (item) {
          const { approvedRevision: _approved, ...rest } = item;
          factory.saveItem(
            project,
            {
              ...rest,
              note: "The spec changed after it was queued. Approve it and queue it again.",
            },
            at,
          );
        }
      }
      tasks.placeProjectTask(
        project,
        { id: task.id, revision: task.revision, status, index: 0 },
        at,
      );
    }
    if (task !== before || status !== before.status) this.notices.tasks();
  }

  /** A person started the plan's workflow with Run Manually: the task is Running until it ends. */
  runStarted(project: string, spec: Spec, at: string): void {
    const tasks = projectTaskStore(this.storage());
    const task = tasks.projectTaskOfSpec(project, spec.id);
    if (!task || !canRunManually(task.status)) return;
    tasks.placeProjectTask(
      project,
      { id: task.id, revision: task.revision, status: "running", index: 0 },
      at,
    );
    this.notices.tasks();
  }

  /** A person renamed a task: its spec takes the same title. */
  taskRenamed(project: string, task: ProjectTask, at: string): void {
    specStore(this.storage()).retitle(project, task.specId, titleOf(task.name), at);
    this.notices.specs();
  }
}

/**
 * Gives every task a spec and every spec a task, once, after every plugin's tables exist:
 * a task takes the spec the Factory linked to it, or a new spec from its name and description; a
 * spec without a task gets one. Statuses then follow the specs, and each status is renumbered.
 */
export function pairTasksAndSpecs(store: PluginStore): void {
  const at = new Date().toISOString();
  const specs = specStore(store);
  const factory = factoryStore(store);
  const specExists = (project: string, id: string) =>
    !!store.get(
      "SELECT 1 AS found FROM code60_specs WHERE project_path = ? AND id = ?",
      project,
      id,
    );
  const specTaken = (project: string, id: string) =>
    !!store.get(
      "SELECT 1 AS found FROM code60_project_tasks WHERE project_path = ? AND spec_id = ?",
      project,
      id,
    );
  for (const row of store.all(
    "SELECT id, project_path AS project, name, description FROM code60_project_tasks " +
      "WHERE spec_id IS NULL ORDER BY project_path, created_at, id",
  )) {
    const project = String(row.project);
    const id = String(row.id);
    const linked = factory.itemOfTask(project, id)?.specId;
    let specId =
      linked && specExists(project, linked) && !specTaken(project, linked) ? linked : undefined;
    if (!specId) {
      const title = titleOf(String(row.name)) || "Untitled task";
      const intent = (String(row.description).trim() || title).slice(0, SPEC_LIMITS.intent);
      const spec = newSpec(title, intent, at);
      // Written directly: the migration must not stop at the spec limit.
      store.run(
        "INSERT INTO code60_specs (id, project_path, title, content, revision, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, 1, ?, ?)",
        spec.id,
        project,
        spec.title,
        JSON.stringify({
          intent: spec.intent,
          requirements: [],
          design: null,
          plan: null,
          steps: spec.steps,
        }),
        at,
        at,
      );
      specId = spec.id;
    }
    // A blank name would not read back, which would hide every task of the project: it takes the
    // spec's title instead.
    const title = String(
      store.get("SELECT title FROM code60_specs WHERE id = ?", specId)?.title ?? "Untitled task",
    );
    store.run(
      "UPDATE code60_project_tasks SET spec_id = ?, description = '', " +
        "name = CASE WHEN trim(name) = '' THEN ? ELSE name END WHERE id = ?",
      specId,
      title,
      id,
    );
  }
  for (const row of store.all(
    "SELECT s.id, s.project_path AS project, s.title, s.created_at AS createdAt FROM code60_specs s " +
      "WHERE NOT EXISTS (SELECT 1 FROM code60_project_tasks t " +
      "WHERE t.project_path = s.project_path AND t.spec_id = s.id) ORDER BY s.created_at, s.id",
  ))
    store.run(
      "INSERT INTO code60_project_tasks (id, project_path, spec_id, name, description, status, tags, position, revision, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, '', ?, '[]', 0, 1, ?, ?)",
      randomUUID(),
      String(row.project),
      String(row.id),
      titleOf(String(row.title)) || "Untitled task",
      NEW_PROJECT_TASK_STATUS,
      String(row.createdAt),
      at,
    );
  for (const row of store.all(
    "SELECT id, project_path AS project, spec_id AS specId, status FROM code60_project_tasks",
  )) {
    const project = String(row.project);
    const status = String(row.status) as ProjectTaskStatus;
    let spec: Spec | undefined;
    try {
      spec = specs.get(project, String(row.specId));
    } catch {
      // An unreadable spec stays in Spec, where a person sees it.
    }
    const item = factory.itemOfTask(project, String(row.id));
    if (item && item.specId !== row.specId)
      factory.saveItem(project, { taskId: item.taskId, specId: String(row.specId) }, at);
    const approved = !!spec && specApproved(spec);
    let next = status;
    if (status === NEW_PROJECT_TASK_STATUS && approved) next = spec?.run ? "running" : "ready";
    else if (
      status === QUEUE_STATUS &&
      (!approved || !item || item.specId !== row.specId || item.approvedRevision !== spec?.revision)
    )
      next = approved ? "ready" : NEW_PROJECT_TASK_STATUS;
    if (next !== status)
      store.run(
        "UPDATE code60_project_tasks SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?",
        next,
        at,
        String(row.id),
      );
  }
  store.run(
    "DELETE FROM code60_factory_items WHERE NOT EXISTS (SELECT 1 FROM code60_project_tasks t " +
      "WHERE t.project_path = code60_factory_items.project_path AND t.id = code60_factory_items.task_id)",
  );
  store.exec(
    "WITH ordered AS (SELECT id, ROW_NUMBER() OVER (PARTITION BY project_path, status " +
      "ORDER BY position, created_at, id) - 1 AS next FROM code60_project_tasks) " +
      "UPDATE code60_project_tasks SET position = " +
      "(SELECT next FROM ordered WHERE ordered.id = code60_project_tasks.id)",
  );
}

/**
 * Runs after the tasks, specs and Factory tables. Its own version key, so it runs
 * once per database however the plugins' own versions move.
 */
export const PAIRING_MIGRATIONS: PluginMigrations = {
  plugin: "task-specs",
  scripts: [pairTasksAndSpecs],
};
