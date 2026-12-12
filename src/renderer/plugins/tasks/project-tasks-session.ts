import {
  type AllProjectTasks,
  type AllProjectTasksRequest,
  type ApplicationClient,
  type DeleteProjectTask,
  type PlaceProjectTask,
  PROJECT_TASK_COLUMNS,
  type ProjectTask,
  type ProjectTaskBoard,
  type ProjectTaskIdentity,
  type ProjectTaskStatus,
  type SaveProjectTask,
} from "../../../bridge/index.js";
import { errorMessage } from "../../kit.js";
import {
  columnIndex,
  columnName,
  columnTasks,
  optimisticPlace,
  placeAnnouncement,
  samePlace,
  type TaskDraft,
  taskSaveRequest,
  tasksByStatus,
} from "./project-tasks-model.js";

/** The Project Tasks plugin's methods, as the page calls them. Each returns the board. */
export interface ProjectTasksApi {
  projectTasks(request: ProjectTaskIdentity): Promise<ProjectTaskBoard>;
  /** Boards of every known project with tasks; does not return one project's board. */
  allProjectTasks(request: AllProjectTasksRequest): Promise<AllProjectTasks>;
  saveProjectTask(request: SaveProjectTask): Promise<ProjectTaskBoard>;
  placeProjectTask(request: PlaceProjectTask): Promise<ProjectTaskBoard>;
  /** Asks for confirmation; null when declined. */
  deleteProjectTask(request: DeleteProjectTask): Promise<ProjectTaskBoard | null>;
}

const adapters = new WeakMap<object, ProjectTasksApi>();

/** Project Tasks over `plugin-call`; one adapter per client, so page sessions stay stable. */
export function projectTasksApi(client: Pick<ApplicationClient, "pluginCall">): ProjectTasksApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      projectTasks: (request) => client.pluginCall("tasks", "list", request),
      allProjectTasks: (request) => client.pluginCall("tasks", "listAll", request),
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
  `${identity.projectId ?? ""}:${identity.databaseEpoch ?? ""}`;

/**
 * Owns one Projects page's task list and requests. A result is applied only while the
 * page still shows the project and database instance it was requested for.
 */
export class ProjectTasksSession {
  tasks: ProjectTask[] = [];
  /** Columns only the project's Factory fills; empty when it is off. */
  locked: readonly ProjectTaskStatus[] = [];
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

  /** Whether the session holds this project and database instance. */
  shows(identity: ProjectTaskIdentity): boolean {
    return identityKey(identity) === this.key;
  }

  /** Switches to another project or database instance and drops results for the old one. */
  show(identity: ProjectTaskIdentity | undefined): void {
    const key = identity ? identityKey(identity) : "";
    if (key === this.key) return;
    this.key = key;
    this.generation++;
    this.tasks = [];
    this.locked = [];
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
      const board = await this.api.projectTasks(identity);
      if (!current()) return;
      this.apply(board);
      this.loaded = true;
      this.error = "";
    } catch (cause) {
      if (!current()) return;
      this.error = failureText("Could not load tasks.", cause);
    }
    this.publish();
  }

  /**
   * Shows a project whose board the page already read with every project's tasks, so a task
   * of any project can be changed at once. Leaves the board alone while a write is pending.
   */
  adopt(identity: ProjectTaskIdentity, board: ProjectTaskBoard): void {
    this.show(identity);
    if (this.busy) return;
    this.apply(board);
    this.loaded = true;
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
      samePlace(
        columnTasks(tasksByStatus(this.tasks, PROJECT_TASK_COLUMNS), live.status),
        live,
        status,
        index,
      )
    )
      return false;
    const previous = this.board();
    this.tasks = optimisticPlace(previous.tasks, PROJECT_TASK_COLUMNS, live.id, status, index);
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
      const column = columnTasks(tasksByStatus(this.tasks, PROJECT_TASK_COLUMNS), status);
      const position = columnIndex(column, live);
      if (position >= 0) {
        this.announcement = placeAnnouncement(
          live,
          position,
          column.length,
          columnName(PROJECT_TASK_COLUMNS, status),
        );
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

  /**
   * Runs an action of another plugin on a task, such as the Factory's Write spec, then reads
   * the board again. Resolves true when the action succeeded.
   */
  async act(
    identity: ProjectTaskIdentity,
    failure: string,
    action: () => Promise<unknown>,
  ): Promise<boolean> {
    return this.mutate(identity, failure, async () => {
      await action();
      return this.api.projectTasks(identity);
    });
  }

  private board(): ProjectTaskBoard {
    return {
      tasks: this.tasks,
      ...(this.locked.length ? { locked: [...this.locked] } : {}),
    };
  }

  private apply(board: ProjectTaskBoard): void {
    this.tasks = board.tasks;
    this.locked = board.locked ?? [];
  }

  private async mutate(
    identity: ProjectTaskIdentity,
    failure: string,
    request: () => Promise<ProjectTaskBoard | null>,
    restore?: ProjectTaskBoard,
  ): Promise<boolean> {
    if (this.busy || identityKey(identity) !== this.key) return false;
    const current = this.capture();
    this.busy = true;
    this.error = "";
    this.publish();
    try {
      const board = await request();
      if (!current()) return false;
      if (board) this.apply(board);
      else if (restore) this.apply(restore);
      return board !== null;
    } catch (cause) {
      if (!current()) return false;
      if (restore) this.apply(restore);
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
