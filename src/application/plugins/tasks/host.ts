import { randomUUID } from "node:crypto";
import type {
  DeleteProjectTask,
  ParsedSaveProjectTask,
  PlaceProjectTask,
  ProjectTask,
  ProjectTaskIdentity,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import { type ProjectTaskStore, projectTaskStore } from "./store.js";

/** Human-only per-project tasks stored in the connected database, keyed by project path. */
export class HostProjectTasks {
  constructor(private readonly ports: PluginHostPorts) {}

  list(request: ProjectTaskIdentity): ProjectTask[] {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.tasks().projectTasks(this.ports.project(request));
  }

  save(request: ParsedSaveProjectTask): Promise<ProjectTask[]> {
    return this.mutate(request, (tasks, project, at) => {
      const fields = {
        name: request.name,
        description: request.description,
        status: request.status,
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
  place(request: PlaceProjectTask): Promise<ProjectTask[]> {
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

  delete(request: DeleteProjectTask): Promise<ProjectTask[] | null> {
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

  private mutate(
    identity: ProjectTaskIdentity,
    write: (tasks: ProjectTaskStore, project: string, at: string) => void,
  ): Promise<ProjectTask[]> {
    return this.ports.write(identity.databaseEpoch, async () => {
      const tasks = this.tasks();
      const project = this.ports.project(identity);
      write(tasks, project, this.ports.now());
      return this.published(tasks, project);
    });
  }

  private published(tasks: ProjectTaskStore, project: string): ProjectTask[] {
    this.ports.changed();
    return tasks.projectTasks(project);
  }
}
