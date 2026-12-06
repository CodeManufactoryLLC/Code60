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

/** Human-only per-project tasks and columns in the connected database, keyed by project path. */
export class HostProjectTasks {
  constructor(private readonly ports: PluginHostPorts) {}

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
    return this.mutate(request, (tasks, project, at) =>
      tasks.placeProjectTask(
        project,
        {
          id: request.id,
          revision: request.revision,
          status: request.status,
          index: request.index,
        },
        at,
      ),
    );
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
      else tasks.renameProjectColumn(project, request.id, request.name);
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
    return { columns: tasks.projectColumns(project), tasks: tasks.projectTasks(project) };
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
