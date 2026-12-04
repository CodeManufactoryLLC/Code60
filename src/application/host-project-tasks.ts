import { randomUUID } from "node:crypto";
import {
  type DeleteProjectTask,
  type PlaceProjectTask,
  type ProjectTask,
  type ProjectTaskIdentity,
  parseDeleteProjectTask,
  parsePlaceProjectTask,
  parseProjectTaskIdentity,
  parseSaveProjectTask,
  type SaveProjectTask,
} from "../bridge/index.js";
import type { ProjectDatabase } from "./projects.js";

/** What project tasks read from the application host that owns them. */
export interface HostProjectTasksPorts {
  /** Canonical path of the addressed open project; throws when it is closed or stale. */
  project(identity: ProjectTaskIdentity): string;
  /** Checks the database epoch for reads. */
  assertDatabase(epoch: number | undefined): void;
  /** Serialized, epoch-checked database write. */
  write<T>(epoch: number | undefined, operation: () => Promise<T>): Promise<T>;
  database(): ProjectDatabase;
  confirm(id: "delete-project-task", message: string): Promise<boolean>;
  now(): string;
  /** Publishes a new snapshot. */
  changed(): void;
}

/** Human-only per-project tasks stored in the connected database, keyed by project path. */
export class HostProjectTasks {
  #revision = 0;

  constructor(private readonly ports: HostProjectTasksPorts) {}

  /** Bumped after each write so open views reload their list without polling. */
  get revision(): number {
    return this.#revision;
  }

  list(value: ProjectTaskIdentity): ProjectTask[] {
    const request = parseProjectTaskIdentity(value);
    this.ports.assertDatabase(request.databaseEpoch);
    return this.ports.database().projectTasks(this.ports.project(request));
  }

  async save(value: SaveProjectTask): Promise<ProjectTask[]> {
    const request = parseSaveProjectTask(value);
    return this.mutate(request, (database, project, at) => {
      const fields = {
        name: request.name,
        description: request.description,
        status: request.status,
      };
      if (request.id === undefined || request.revision === undefined)
        database.createProjectTask(project, { id: randomUUID(), ...fields }, at);
      else
        database.updateProjectTask(
          project,
          { id: request.id, revision: request.revision, ...fields },
          at,
        );
    });
  }

  /** Moves a task to an exact position, in its own column or another one. */
  async place(value: PlaceProjectTask): Promise<ProjectTask[]> {
    const request = parsePlaceProjectTask(value);
    return this.mutate(request, (database, project, at) =>
      database.placeProjectTask(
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

  async delete(value: DeleteProjectTask): Promise<ProjectTask[] | null> {
    const request = parseDeleteProjectTask(value);
    return this.ports.write(request.databaseEpoch, async () => {
      const database = this.ports.database();
      const project = this.ports.project(request);
      const task = database.projectTasks(project).find((entry) => entry.id === request.id);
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
      database.deleteProjectTask(current, request.id);
      return this.published(database, current);
    });
  }

  private mutate(
    identity: ProjectTaskIdentity,
    write: (database: ProjectDatabase, project: string, at: string) => void,
  ): Promise<ProjectTask[]> {
    return this.ports.write(identity.databaseEpoch, async () => {
      const database = this.ports.database();
      const project = this.ports.project(identity);
      write(database, project, this.ports.now());
      return this.published(database, project);
    });
  }

  private published(database: ProjectDatabase, project: string): ProjectTask[] {
    this.#revision++;
    this.ports.changed();
    return database.projectTasks(project);
  }
}
