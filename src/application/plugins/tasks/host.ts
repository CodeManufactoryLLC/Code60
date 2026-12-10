import { randomUUID } from "node:crypto";
import type {
  DeleteProjectTask,
  DeleteProjectTaskColumn,
  ParsedSaveProjectTask,
  PlaceProjectTask,
  PlaceProjectTaskColumn,
  ProjectTaskBoard,
  ProjectTaskIdentity,
  SaveProjectTaskColumn,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import { type ProjectTaskStore, projectTaskStore } from "./store.js";

const taskCount = (count: number) => (count === 1 ? "1 task" : `${count} tasks`);

/** Names the columns a person cannot change or fill, such as a Factory's (KB-ARCH-019). */
export interface ProjectTaskGuard {
  locked(project: string): readonly string[];
}

/** Human-only per-project tasks and columns in the connected database, keyed by project path. */
export class HostProjectTasks {
  constructor(
    private readonly ports: PluginHostPorts,
    private readonly guard?: ProjectTaskGuard,
  ) {}

  list(request: ProjectTaskIdentity): ProjectTaskBoard {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.board(this.tasks(), this.ports.project(request));
  }

  save(request: ParsedSaveProjectTask): Promise<ProjectTaskBoard> {
    return this.mutate(request, (tasks, project, at) => {
      const fields = {
        name: request.name,
        description: request.description,
        status: request.status,
        tags: request.tags,
      };
      if (request.id === undefined || request.revision === undefined) {
        this.assertOpen(tasks, project, request.status);
        tasks.createProjectTask(project, { id: randomUUID(), ...fields }, at);
      } else {
        this.assertOpen(tasks, project, request.status, request.id);
        tasks.updateProjectTask(
          project,
          { id: request.id, revision: request.revision, ...fields },
          at,
        );
      }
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

  /** Adds a column at the end of the board, or renames one. */
  saveColumn(request: SaveProjectTaskColumn): Promise<ProjectTaskBoard> {
    return this.mutate(request, (tasks, project) => {
      if (request.id === undefined)
        tasks.createProjectColumn(project, { id: randomUUID(), name: request.name });
      else {
        this.assertOwn(project, request.id, "rename");
        tasks.renameProjectColumn(project, request.id, request.name);
      }
    });
  }

  placeColumn(request: PlaceProjectTaskColumn): Promise<ProjectTaskBoard> {
    return this.mutate(request, (tasks, project) =>
      tasks.placeProjectColumn(project, request.id, request.index),
    );
  }

  /** Confirms first, naming where the column's tasks go. */
  deleteColumn(request: DeleteProjectTaskColumn): Promise<ProjectTaskBoard | null> {
    return this.ports.write(request.databaseEpoch, async () => {
      const tasks = this.tasks();
      const project = this.ports.project(request);
      const column = tasks.projectColumns(project).find((entry) => entry.id === request.id);
      if (!column) throw new Error("This column no longer exists");
      this.assertOwn(project, column.id, "delete");
      const target = tasks.fallbackColumn(project, column.id);
      if (!target) throw new Error("A project needs at least one column");
      const count = tasks.projectTasks(project).filter((task) => task.status === column.id).length;
      const message = count
        ? `Delete "${column.name}"? Its ${taskCount(count)} will move to "${target.name}".`
        : `Delete "${column.name}"?`;
      if (!(await this.ports.confirm("delete-project-task-column", message))) return null;
      const current = this.ports.project(request);
      tasks.deleteProjectColumn(current, column.id, this.ports.now());
      return this.published(tasks, current);
    });
  }

  private tasks(): ProjectTaskStore {
    return projectTaskStore(this.ports.storage());
  }

  private board(tasks: ProjectTaskStore, project: string): ProjectTaskBoard {
    const columns = tasks.projectColumns(project);
    const locked = this.locked(project).filter((id) => columns.some((column) => column.id === id));
    return {
      columns,
      tasks: tasks.projectTasks(project),
      ...(locked.length ? { locked } : {}),
    };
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
    const name = tasks.projectColumns(project).find((column) => column.id === status)?.name;
    throw new Error(
      `Only the Factory moves tasks into ${name ?? "this column"}. Use Write spec on the task instead.`,
    );
  }

  private assertOwn(project: string, column: string, action: "rename" | "delete"): void {
    if (this.locked(project).includes(column))
      throw new Error(
        `The Factory uses this column. Turn the Factory off for this project to ${action} it.`,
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
