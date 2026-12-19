import {
  type ApplicationClient,
  type DeleteProjectTask,
  type MoveProjectTask,
  type ProjectTask,
  type ProjectTaskBoard,
  type ProjectTaskIdentity,
  type ProjectTaskMove,
  projectTaskStatusName,
  QUEUE_STATUS,
  type ReorderProjectTask,
  type SaveProjectTask,
} from "../../../bridge/index.js";
import { errorMessage } from "../../kit.js";
import {
  groupIndex,
  type IssueRef,
  issueSpecRequest,
  optimisticPlace,
  placeAnnouncement,
  queuedTasks,
  samePlace,
  specOfIssue,
  type TaskDraft,
  taskSaveRequest,
} from "./project-tasks-model.js";

/** The Projects plugin's methods, as the page calls them. Each returns the project's tasks. */
export interface ProjectTasksApi {
  projectTasks(request: ProjectTaskIdentity): Promise<ProjectTaskBoard>;
  saveProjectTask(request: SaveProjectTask): Promise<ProjectTaskBoard>;
  moveProjectTask(request: MoveProjectTask): Promise<ProjectTaskBoard>;
  reorderProjectTask(request: ReorderProjectTask): Promise<ProjectTaskBoard>;
  /** Asks for confirmation; null when declined. */
  deleteProjectTask(request: DeleteProjectTask): Promise<ProjectTaskBoard | null>;
}

const adapters = new WeakMap<object, ProjectTasksApi>();

/** Projects over `plugin-call`; one adapter per client, so page sessions stay stable. */
export function projectTasksApi(client: Pick<ApplicationClient, "pluginCall">): ProjectTasksApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      projectTasks: (request) => client.pluginCall("tasks", "list", request),
      saveProjectTask: (request) => client.pluginCall("tasks", "save", request),
      moveProjectTask: (request) => client.pluginCall("tasks", "move", request),
      reorderProjectTask: (request) => client.pluginCall("tasks", "reorder", request),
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
  loaded = false;
  busy = false;
  private actionError = "";
  private loadError = "";

  get error(): string {
    return this.loadError || this.actionError;
  }

  set error(message: string) {
    this.loadError = "";
    this.actionError = message;
  }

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
      // A refresh can follow a committed write whose reply was lost. Keep its retry notice.
      this.loadError = "";
    } catch (cause) {
      if (!current()) return;
      this.loadError = failureText("Could not load tasks.", cause);
    }
    this.publish();
  }

  /**
   * Shows a project whose tasks the Line already read with every project's tasks, so a spec
   * of any project can be changed at once. Leaves them alone while a write is pending.
   */
  adopt(identity: ProjectTaskIdentity, board: ProjectTaskBoard): void {
    this.show(identity);
    if (this.busy) return;
    this.apply(board);
    this.loaded = true;
    this.publish();
  }

  /** A committed save closes the dialog even if navigation fails. */
  async openCreated(
    identity: ProjectTaskIdentity,
    open: (() => unknown) | undefined,
  ): Promise<void> {
    if (!this.shows(identity)) return;
    const current = this.capture();
    try {
      if (open) {
        await open();
        return;
      }
    } catch {
      // The pair is saved. Recovery is the same as for an ambiguous board.
    }

    if (!current()) return;
    this.error = "Could not open the saved spec. Open it from Projects.";
    this.publish();
  }

  /** Use the save reply itself, even if a concurrent board refresh lands before navigation. */
  async save(
    identity: ProjectTaskIdentity,
    draft: TaskDraft,
    existing?: ProjectTask,
  ): Promise<ProjectTaskBoard | false> {
    let reply: ProjectTaskBoard | undefined;
    const saved = await this.mutate(identity, "Could not save the spec.", async () => {
      const request = taskSaveRequest(draft, identity, existing);
      const board = await this.api.saveProjectTask(request);
      const creation = board.creation;
      if (
        request.creationId !== undefined &&
        (!creation ||
          creation.id !== request.creationId ||
          !board.tasks.some((task) => task.id === creation.taskId))
      ) {
        throw new Error("Could not confirm the saved spec. Retry this draft to check again.");
      }
      reply = board;
      return board;
    });
    return saved && reply ? reply : false;
  }

  /**
   * Make spec on a GitHub issue: reads the issue's body with `body` when given, then creates a spec
   * linked to the issue. A body that cannot be read leaves the spec with the title alone. Resolves
   * the new spec's task, or undefined when nothing was created.
   */
  async makeSpec(
    identity: ProjectTaskIdentity,
    issue: IssueRef,
    body?: () => Promise<string>,
  ): Promise<ProjectTask | undefined> {
    if (this.busy || identityKey(identity) !== this.key) return undefined;
    const current = this.capture();
    this.busy = true;
    this.error = "";
    this.publish();
    const text = body ? await body().catch(() => "") : "";
    // Another project shown meanwhile cleared busy; nothing is created for this one.
    if (!current()) return undefined;
    this.busy = false;
    const saved = await this.mutate(identity, "Could not create the spec.", () =>
      this.api.saveProjectTask(issueSpecRequest(identity, issue, text)),
    );
    return saved ? specOfIssue(this.tasks, issue.number) : undefined;
  }

  /** Back to Ready or Mark done. Resolves true when the move was saved. */
  move(identity: ProjectTaskIdentity, task: ProjectTask, to: ProjectTaskMove): Promise<boolean> {
    const live = this.tasks.find((entry) => entry.id === task.id) ?? task;
    return this.mutate(identity, "Could not move the spec.", () =>
      this.api.moveProjectTask({ ...identity, id: live.id, revision: live.revision, to }),
    );
  }

  /**
   * Puts a queued task at `index` of the Factory's queue. Resolves false without a request when
   * the task would stay where it is, while another write is pending, or when the save fails.
   */
  async reorder(identity: ProjectTaskIdentity, task: ProjectTask, index: number): Promise<boolean> {
    const live = this.tasks.find((entry) => entry.id === task.id) ?? task;
    if (
      this.busy ||
      identityKey(identity) !== this.key ||
      live.status !== QUEUE_STATUS ||
      samePlace(queuedTasks(this.tasks), live, index)
    )
      return false;
    const previous = this.board();
    this.tasks = optimisticPlace(previous.tasks, live.id, QUEUE_STATUS, index);
    const placed = await this.mutate(
      identity,
      "Could not move the spec.",
      () =>
        this.api.reorderProjectTask({ ...identity, id: live.id, revision: live.revision, index }),
      previous,
    );
    if (placed) {
      const queue = queuedTasks(this.tasks);
      const position = groupIndex(queue, live);
      if (position >= 0) {
        this.announcement = placeAnnouncement(
          live,
          position,
          queue.length,
          projectTaskStatusName(QUEUE_STATUS),
        );
        this.publish();
      }
    }
    return placed;
  }

  remove(identity: ProjectTaskIdentity, task: ProjectTask): Promise<boolean> {
    return this.mutate(identity, "Could not delete the spec.", () =>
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
   * Runs an action of another plugin on a task, such as the Factory's queue, then reads the
   * project's tasks again. Resolves true when the action succeeded.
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
    return { tasks: this.tasks };
  }

  private apply(board: ProjectTaskBoard): void {
    this.tasks = board.tasks;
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
