import {
  FACTORY_COLUMN_IDS,
  FACTORY_COLUMNS,
  FACTORY_SPEC_COLUMNS,
  type Factory,
  type FactoryColumnId,
  type FactoryIdentity,
  type FactoryItem,
  isFactoryColumn,
  PROJECT_TASK_COLUMN_LIMIT,
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  type SetFactoryEnabled,
  SPEC_LIMITS,
  SPEC_STEPS,
  type Spec,
  type StartedFactorySpec,
  type StartFactorySpec,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import { newSpec } from "../specs/host.js";
import { type SpecStore, specStore } from "../specs/store.js";
import { type ProjectTaskStore, projectTaskStore } from "../tasks/store.js";
import { type FactoryStore, factoryStore } from "./store.js";

/** How the Factory tells the Projects and Specs pages that it changed their data. */
export interface FactoryNotices {
  tasks(): void;
  specs(): void;
}

const plural = (count: number, word: string) => (count === 1 ? `1 ${word}` : `${count} ${word}s`);

/** A person approved every step, so the spec may be built as it is (SEC-2.3.2). */
const approved = (spec: Spec): boolean =>
  SPEC_STEPS.every((step) => spec.steps[step].status === "approved");

/**
 * One Factory per project (KB-ARCH-019). It owns the Factory columns of the project's board and
 * moves a task between Spec and Queued as its spec is written and approved. Only a person in the
 * page reaches `setEnabled` and `startSpec`; no agent tool leads here (SEC-2.3.1, SEC-2.3.2).
 */
export class HostFactory {
  constructor(
    private readonly ports: PluginHostPorts,
    private readonly notices: FactoryNotices,
  ) {}

  get(request: FactoryIdentity): Factory {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.read(this.ports.project(request));
  }

  setEnabled(request: SetFactoryEnabled): Promise<Factory> {
    return this.ports.write(request.databaseEpoch, async () => {
      const project = this.ports.project(request);
      const factory = this.factory();
      if (factory.state(project).revision !== request.revision)
        throw new Error("The Factory changed. Reload and try again.");
      if (request.enabled) this.addColumns(project);
      factory.setEnabled(project, request.enabled, request.revision, this.ports.now());
      this.ports.changed();
      // The board's locked columns follow the switch.
      this.notices.tasks();
      return this.read(project);
    });
  }

  /** Creates the task's spec, or finds the one it has, and puts the task in Spec or Queued. */
  startSpec(request: StartFactorySpec): Promise<StartedFactorySpec> {
    return this.ports.write(request.databaseEpoch, async () => {
      const project = this.ports.project(request);
      const factory = this.factory();
      if (!factory.state(project).enabled)
        throw new Error("Turn on the Factory for this project first.");
      const task = this.tasks()
        .projectTasks(project)
        .find((entry) => entry.id === request.taskId);
      if (!task) throw new Error("This task no longer exists");
      if (isFactoryColumn(task.status) && !FACTORY_SPEC_COLUMNS.includes(task.status))
        throw new Error("The Factory is already working on this task.");
      const at = this.ports.now();
      const linked = factory.itemOfTask(project, task.id);
      const spec = (linked && this.specOf(project, linked.specId)) ?? this.create(project, task);
      this.settle(project, { taskId: task.id, specId: spec.id }, spec, task, at);
      this.ports.changed();
      return { specId: spec.id };
    });
  }

  /** The columns a person cannot change or fill while the project's Factory is on. */
  lockedColumns(project: string): readonly FactoryColumnId[] {
    return this.factory().state(project).enabled ? FACTORY_COLUMN_IDS : [];
  }

  /**
   * A spec was written or approved. Its task moves to Queued when every step is approved and back
   * to Spec otherwise. A task outside those two columns is left alone: a person moved it out, or
   * the Factory is working on it.
   */
  specChanged(project: string, spec: Spec): void {
    const factory = this.factory();
    if (!factory.state(project).enabled) return;
    const item = factory.itemOfSpec(project, spec.id);
    if (!item) return;
    const task = this.tasks()
      .projectTasks(project)
      .find((entry) => entry.id === item.taskId);
    if (!task) {
      factory.deleteItem(project, item.taskId);
      return;
    }
    if (!FACTORY_SPEC_COLUMNS.includes(task.status as FactoryColumnId)) return;
    this.settle(project, item, spec, task, this.ports.now());
    this.ports.changed();
  }

  /** A spec was deleted: its task leaves the Factory columns and loses the link. */
  specDeleted(project: string, specId: string): void {
    const factory = this.factory();
    const item = factory.itemOfSpec(project, specId);
    if (!item) return;
    factory.deleteItem(project, item.taskId);
    const tasks = this.tasks();
    const task = tasks.projectTasks(project).find((entry) => entry.id === item.taskId);
    const home = tasks.projectColumns(project).find((column) => !isFactoryColumn(column.id));
    if (task && home && FACTORY_SPEC_COLUMNS.includes(task.status as FactoryColumnId)) {
      tasks.placeProjectTask(
        project,
        { id: task.id, revision: task.revision, status: home.id, index: 0 },
        this.ports.now(),
      );
      this.notices.tasks();
    }
    this.ports.changed();
  }

  private read(project: string): Factory {
    const factory = this.factory();
    return { ...factory.state(project), items: factory.items(project) };
  }

  /** Adds the missing Factory columns in order, before Done when the board has it. */
  private addColumns(project: string): void {
    const tasks = this.tasks();
    const columns = tasks.projectColumns(project);
    const missing = FACTORY_COLUMNS.filter(
      (column) => !columns.some((entry) => entry.id === column.id),
    );
    const room = PROJECT_TASK_COLUMN_LIMIT - columns.length;
    if (missing.length > room)
      throw new Error(
        `The Factory adds ${plural(missing.length, "column")} and the board has room for ${room}. Delete ${plural(missing.length - room, "column")} first.`,
      );
    const done = columns.findIndex((column) => column.id === "done");
    for (const [offset, column] of missing.entries()) {
      tasks.createProjectColumn(project, { ...column });
      if (done >= 0) tasks.placeProjectColumn(project, column.id, done + offset);
    }
  }

  private specOf(project: string, id: string): Spec | undefined {
    try {
      return this.specs().get(project, id);
    } catch {
      // The spec was deleted while the Factory plugin was off; the task gets a new one.
      return undefined;
    }
  }

  private create(project: string, task: ProjectTask): Spec {
    const spec = newSpec(
      task.name.slice(0, SPEC_LIMITS.title).trim(),
      (task.description.trim() || task.name).slice(0, SPEC_LIMITS.intent),
      this.ports.now(),
    );
    this.specs().create(project, spec);
    this.notices.specs();
    return spec;
  }

  /** Saves the link and puts the task at the end of Queued or Spec, where the oldest is first. */
  private settle(
    project: string,
    link: Pick<FactoryItem, "taskId" | "specId">,
    spec: Spec,
    task: ProjectTask,
    at: string,
  ): void {
    const ready = approved(spec);
    this.factory().saveItem(
      project,
      {
        taskId: link.taskId,
        specId: link.specId,
        ...(ready ? { approvedRevision: spec.revision } : {}),
      },
      at,
    );
    const status: FactoryColumnId = ready ? "factory-queued" : "factory-spec";
    if (task.status === status) return;
    this.tasks().placeProjectTask(
      project,
      { id: task.id, revision: task.revision, status, index: PROJECT_TASK_LIMIT },
      at,
    );
    this.notices.tasks();
  }

  private factory(): FactoryStore {
    return factoryStore(this.ports.storage());
  }

  private tasks(): ProjectTaskStore {
    return projectTaskStore(this.ports.storage());
  }

  private specs(): SpecStore {
    return specStore(this.ports.storage());
  }
}
