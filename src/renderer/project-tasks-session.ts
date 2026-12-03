import type {
  ApplicationClient,
  ProjectTask,
  ProjectTaskIdentity,
  ProjectTaskStatus,
} from "../bridge/index.js";
import { errorMessage } from "./error-message.js";
import {
  moveAnnouncement,
  optimisticMove,
  type TaskDraft,
  taskSaveRequest,
} from "./project-tasks-model.js";

export type ProjectTasksApi = Pick<
  ApplicationClient,
  "projectTasks" | "saveProjectTask" | "moveProjectTask" | "deleteProjectTask"
>;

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

  async move(identity: ProjectTaskIdentity, task: ProjectTask, status: ProjectTaskStatus) {
    if (task.status === status || this.busy) return false;
    const previous = this.tasks;
    this.tasks = optimisticMove(previous, task.id, status);
    const moved = await this.mutate(
      identity,
      "Could not move task.",
      () => this.api.moveProjectTask({ ...identity, id: task.id, status, revision: task.revision }),
      previous,
    );
    if (moved) {
      this.announcement = moveAnnouncement(task, status);
      this.publish();
    }
    return moved;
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
