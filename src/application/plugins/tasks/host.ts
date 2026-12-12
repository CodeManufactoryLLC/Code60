import { randomUUID } from "node:crypto";
import {
  ALL_PROJECT_TASKS_LIMIT,
  type AllProjectTasks,
  type AllProjectTasksRequest,
  type DeleteProjectTask,
  type ParsedSaveProjectTask,
  type PlaceProjectTask,
  PROJECT_TASK_COLUMNS,
  type ProjectTaskBoard,
  type ProjectTaskIdentity,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import { type ProjectTaskStore, projectTaskStore } from "./store.js";

/** Names the columns a person cannot fill, such as a Factory's (KB-ARCH-019). */
export interface ProjectTaskGuard {
  locked(project: string): readonly string[];
}

/** Human-only per-project tasks in the connected database, keyed by project path. */
export class HostProjectTasks {
  constructor(
    private readonly ports: PluginHostPorts,
    private readonly guard?: ProjectTaskGuard,
  ) {}

  list(request: ProjectTaskIdentity): ProjectTaskBoard {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.board(this.tasks(), this.ports.project(request));
  }

  /**
   * Boards of every known project with tasks, the most recently changed first. A board that
   * would pass `ALL_PROJECT_TASKS_LIMIT` is left out whole, and counted.
   */
  listAll(request: AllProjectTasksRequest): AllProjectTasks {
    this.ports.assertDatabase(request.databaseEpoch);
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    const tasks = this.tasks();
    const boards: AllProjectTasks["boards"] = [];
    let count = 0;
    let omitted = 0;
    for (const path of tasks.projectsWithTasks()) {
      const projectId = known.get(path);
      if (projectId === undefined) continue;
      const board = this.board(tasks, path);
      if (count + board.tasks.length > ALL_PROJECT_TASKS_LIMIT) {
        omitted++;
        continue;
      }
      count += board.tasks.length;
      boards.push({ ...board, projectId });
    }
    return { boards, omitted };
  }

  /** Creates a task at the top of Backlog, or edits one; a task changes column only by `place`. */
  save(request: ParsedSaveProjectTask): Promise<ProjectTaskBoard> {
    return this.mutate(request, (tasks, project, at) => {
      const fields = { name: request.name, description: request.description, tags: request.tags };
      if (request.id === undefined || request.revision === undefined)
        tasks.createProjectTask(project, { id: randomUUID(), ...fields }, at);
      else
        tasks.updateProjectTask(
          project,
          { id: request.id, revision: request.revision, ...fields },
          at,
        );
    });
  }

  /** Moves a task to an exact position, in its own column or another one. */
  place(request: PlaceProjectTask): Promise<ProjectTaskBoard> {
    return this.mutate(request, (tasks, project, at) => {
      this.assertOpen(tasks, project, request.status, request.id);
      tasks.placeProjectTask(
        project,
        {
          id: request.id,
          revision: request.revision,
          status: request.status,
          index: request.index,
        },
        at,
      );
    });
  }

  delete(request: DeleteProjectTask): Promise<ProjectTaskBoard | null> {
    return this.ports.write(request.databaseEpoch, async () => {
      const tasks = this.tasks();
      const project = this.ports.project(request);
      const task = tasks.projectTasks(project).find((entry) => entry.id === request.id);
      if (!task) throw new Error("This task no longer exists");
      if (
        !(await this.ports.confirm(
          "delete-project-task",
          `Delete "${task.name}"? This cannot be undone.`,
        ))
      )
        return null;
      // The project may have closed while the confirmation was open.
      const current = this.ports.project(request);
      tasks.deleteProjectTask(current, request.id);
      return this.published(tasks, current);
    });
  }

  private tasks(): ProjectTaskStore {
    return projectTaskStore(this.ports.storage());
  }

  private board(tasks: ProjectTaskStore, project: string): ProjectTaskBoard {
    const locked = PROJECT_TASK_COLUMNS.map((column) => column.id).filter((id) =>
      this.locked(project).includes(id),
    );
    return { tasks: tasks.projectTasks(project), ...(locked.length ? { locked } : {}) };
  }

  private locked(project: string): readonly string[] {
    return this.guard?.locked(project) ?? [];
  }

  /** Refuses a person's move or new task into a locked column; a task already there may stay. */
  private assertOpen(
    tasks: ProjectTaskStore,
    project: string,
    status: string,
    taskId?: string,
  ): void {
    if (!this.locked(project).includes(status)) return;
    const saved = taskId && tasks.projectTasks(project).find((task) => task.id === taskId);
    if (saved && saved.status === status) return;
    const name = PROJECT_TASK_COLUMNS.find((column) => column.id === status)?.name;
    throw new Error(
      `Only the Factory moves tasks into ${name ?? "this column"}. Use Write spec on the task instead.`,
    );
  }

  private mutate(
    identity: ProjectTaskIdentity,
    write: (tasks: ProjectTaskStore, project: string, at: string) => void,
  ): Promise<ProjectTaskBoard> {
    return this.ports.write(identity.databaseEpoch, async () => {
      const tasks = this.tasks();
      const project = this.ports.project(identity);
      write(tasks, project, this.ports.now());
      return this.published(tasks, project);
    });
  }

  private published(tasks: ProjectTaskStore, project: string): ProjectTaskBoard {
    this.ports.changed();
    return this.board(tasks, project);
  }
}
