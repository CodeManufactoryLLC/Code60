import type {
  ApplicationClient,
  DeleteProjectTask,
  PlaceProjectTask,
  ProjectTask,
  ProjectTaskIdentity,
  ProjectTaskStatus,
  SaveProjectTask,
} from "../../../bridge/index.js";
import { errorMessage } from "../../kit.js";
import {
  columnIndex,
  optimisticPlace,
  placeAnnouncement,
  samePlace,
  type TaskDraft,
  taskSaveRequest,
  tasksByStatus,
} from "./project-tasks-model.js";

/** The Project Tasks plugin's methods, as the page calls them. */
export interface ProjectTasksApi {
  projectTasks(request: ProjectTaskIdentity): Promise<ProjectTask[]>;
  saveProjectTask(request: SaveProjectTask): Promise<ProjectTask[]>;
  placeProjectTask(request: PlaceProjectTask): Promise<ProjectTask[]>;
  /** Asks for confirmation; null when declined. */
  deleteProjectTask(request: DeleteProjectTask): Promise<ProjectTask[] | null>;
}

const adapters = new WeakMap<object, ProjectTasksApi>();

/** Project Tasks over `plugin-call`; one adapter per client, so page sessions stay stable. */
export function projectTasksApi(client: Pick<ApplicationClient, "pluginCall">): ProjectTasksApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      projectTasks: (request) => client.pluginCall("tasks", "list", request),
      saveProjectTask: (request) => client.pluginCall("tasks", "save", request),
      placeProjectTask: (request) => client.pluginCall("tasks", "place", request),
      deleteProjectTask: (request) => client.pluginCall("tasks", "delete", request),
    };
    adapters.set(client, api);
  }
  return api;
}

const failureText = (failure: string, cause: unknown) =>
  `${failure} ${errorMessage(cause, "Try again.")}`;

const identityKey = (identity: ProjectTaskIdentity) =>
  `${identity.projectId ?? ""}:${identity.projectPath ?? ""}:${identity.databaseEpoch ?? ""}`;

/**
 * Owns one Projects page's task list and requests. A result is applied only while the page
 * still shows the project and database instance it was requested for.
 */
export class ProjectTasksSession {
  tasks: ProjectTask[] = [];
  loaded = false;
  busy = false;
  error = "";
  announcement = "";
  private key = "";
  private generation = 0;
  private disposed = false;

  constructor(
    private readonly api: ProjectTasksApi,
    private readonly publish: () => void,
  ) {}

  /** Switches to another project or database instance and drops results for the old one. */
  show(identity: ProjectTaskIdentity | undefined): void {
    const key = identity ? identityKey(identity) : "";
    if (key === this.key) return;
    this.key = key;
    this.generation++;
    this.tasks = [];
    this.loaded = false;
    this.busy = false;
    this.error = "";
    this.announcement = "";
    this.publish();
  }

  async load(identity: ProjectTaskIdentity): Promise<void> {
    this.show(identity);
    const current = this.capture();
    try {
      const tasks = await this.api.projectTasks(identity);
      if (!current()) return;
      this.tasks = tasks;
      this.loaded = true;
      this.error = "";
    } catch (cause) {
      if (!current()) return;
      this.error = failureText("Could not load tasks.", cause);
    }
    this.publish();
  }

  /** Resolves true when saved, so the dialog can close. */
  save(identity: ProjectTaskIdentity, draft: TaskDraft, existing?: ProjectTask): Promise<boolean> {
    return this.mutate(identity, "Could not save task.", () =>
      this.api.saveProjectTask(taskSaveRequest(draft, identity, existing)),
    );
  }

  /**
   * Puts a task at `index` of the `status` column. Resolves false without a request when the
   * task would stay where it is, while another write is pending, or when the save fails.
   */
  async place(
    identity: ProjectTaskIdentity,
    task: ProjectTask,
    status: ProjectTaskStatus,
    index: number,
  ): Promise<boolean> {
    const live = this.tasks.find((entry) => entry.id === task.id) ?? task;
    if (
      this.busy ||
      identityKey(identity) !== this.key ||
      samePlace(tasksByStatus(this.tasks)[live.status], live, status, index)
    )
      return false;
    const previous = this.tasks;
    this.tasks = optimisticPlace(previous, live.id, status, index);
    const placed = await this.mutate(
      identity,
      "Could not move task.",
      () =>
        this.api.placeProjectTask({
          ...identity,
          id: live.id,
          status,
          revision: live.revision,
          index,
        }),
      previous,
    );
    if (placed) {
      const column = tasksByStatus(this.tasks)[status];
      const position = columnIndex(column, live);
      if (position >= 0) {
        this.announcement = placeAnnouncement(live, position, column.length, status);
        this.publish();
      }
    }
    return placed;
  }

  remove(identity: ProjectTaskIdentity, task: ProjectTask): Promise<boolean> {
    return this.mutate(identity, "Could not delete task.", () =>
      this.api.deleteProjectTask({ ...identity, id: task.id }),
    );
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
  }

  private capture() {
    const generation = this.generation;
    return () => !this.disposed && generation === this.generation;
  }

  private async mutate(
    identity: ProjectTaskIdentity,
    failure: string,
    request: () => Promise<ProjectTask[] | null>,
    restore?: ProjectTask[],
  ): Promise<boolean> {
    if (this.busy || identityKey(identity) !== this.key) return false;
    const current = this.capture();
    this.busy = true;
    this.error = "";
    this.publish();
    try {
      const tasks = await request();
      if (!current()) return false;
      if (tasks) this.tasks = tasks;
      else if (restore) this.tasks = restore;
      return tasks !== null;
    } catch (cause) {
      if (!current()) return false;
      if (restore) this.tasks = restore;
      this.error = failureText(failure, cause);
      return false;
    } finally {
      if (current()) {
        this.busy = false;
        this.publish();
      }
    }
  }
}
