import {
  ALL_PROJECT_TASKS_LIMIT,
  type AllProjectTasks,
  type AllProjectTasksRequest,
  type DeleteProjectTask,
  isFactoryStatus,
  type MoveProjectTask,
  type ParsedSaveProjectTask,
  PROJECT_TASK_MOVE_LABELS,
  PROJECT_TASK_MOVES,
  type ProjectTask,
  type ProjectTaskBoard,
  type ProjectTaskIdentity,
  type ProjectTaskStatus,
  projectTaskStatusName,
  QUEUE_STATUS,
  type ReorderProjectTask,
} from "../../../bridge/index.js";
import type { FactoryBuildState } from "../factory/builds.js";
import { specApproved, type TaskSpecPairs } from "../pairs.js";
import type { PluginHostPorts } from "../ports.js";
import { prepareContext } from "../specs/context.js";
import { specStore } from "../specs/store.js";
import { type ProjectTaskStore, projectTaskStore } from "./store.js";

/** What Back to Ready asks of the Factory: stop its work on the task and take it out of the queue. */
export interface ProjectTaskFactory {
  release(project: string, taskId: string, note: string): Promise<void>;
}

/** Where a manual run that ended leaves its task. */
const RUN_ENDED: Partial<Record<FactoryBuildState, ProjectTaskStatus>> = {
  completed: "done",
  failed: "factory-attention",
  cancelled: "factory-attention",
  missing: "factory-attention",
};

/**
 * Human-only per-project tasks in the connected database, keyed by project path. Every task has
 * one spec: `pairs` makes and removes them together.
 */
export class HostProjectTasks {
  constructor(
    private readonly ports: PluginHostPorts,
    private readonly pairs: TaskSpecPairs,
    private readonly factory?: ProjectTaskFactory,
  ) {}

  list(request: ProjectTaskIdentity): ProjectTaskBoard {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.board(this.tasks(), this.ports.project(request));
  }

  /**
   * Tasks of every known project with tasks, the most recently changed first. A project that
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

  /**
   * Creates a task and its spec (no id), or edits a task's name and tags. A new task's
   * description becomes its spec's intent; a new name renames the spec too.
   */
  save(request: ParsedSaveProjectTask): Promise<ProjectTaskBoard> {
    return this.mutate(request, async (tasks, project, at) => {
      if (request.id === undefined || request.revision === undefined) {
        if (request.creationId && tasks.taskOfCreation(project, request.creationId))
          return "announced";
        using cleanup = new DisposableStack();
        const context = request.context?.length
          ? await prepareContext(this.ports, project, request.context, at, cleanup)
          : [];
        if (context.length) {
          this.ports.assertDatabase(request.databaseEpoch);
          if (this.ports.project(request) !== project)
            throw new Error("The project changed. Confirm the files and try again.");
        }
        this.pairs.create(
          project,
          {
            creationId: request.creationId,
            context,
            name: request.name,
            intent: request.description,
            tags: request.tags,
            issue: request.issue,
          },
          at,
        );
        // The pair announced itself; announcing again would publish the snapshot twice.
        return "announced";
      }
      const before = this.find(tasks, project, request.id);
      tasks.updateProjectTask(
        project,
        { id: request.id, revision: request.revision, name: request.name, tags: request.tags },
        at,
      );
      const after = this.find(tasks, project, request.id);
      if (before.name !== after.name) this.pairs.taskRenamed(project, after, at);
    });
  }

  /**
   * Back to Ready or Mark done (`PROJECT_TASK_MOVES`). Back to Ready stops the Factory's work on
   * the task; a task whose spec is not fully approved goes to Spec instead.
   */
  /** `by` is who moved it: a person in the page, or the built-in Relay's tool (SEC-2.4.7). */
  move(request: MoveProjectTask, by: "person" | "relay" = "person"): Promise<ProjectTaskBoard> {
    return this.mutate(request, async (tasks, project, at) => {
      const task = this.find(tasks, project, request.id);
      if (task.revision !== request.revision)
        throw new Error("This spec changed. Reload and try again.");
      const from: readonly string[] = PROJECT_TASK_MOVES[request.to];
      if (!from.includes(task.status))
        throw new Error(
          `${PROJECT_TASK_MOVE_LABELS[request.to]} does not apply to a spec in ${projectTaskStatusName(task.status)}.`,
        );
      let status: ProjectTaskStatus = request.to;
      if (request.to === "ready") {
        if (isFactoryStatus(task.status))
          await this.factory?.release(
            project,
            task.id,
            `Stopped: ${by === "relay" ? "Relay" : "a person"} moved it back to Ready.`,
          );
        if (!this.approved(project, task)) status = "spec";
      }
      tasks.placeProjectTask(
        project,
        { id: task.id, revision: task.revision, status, index: 0 },
        at,
      );
    });
  }

  /** Puts a queued task at a position in the Factory's queue, which builds the first task. */
  reorder(request: ReorderProjectTask): Promise<ProjectTaskBoard> {
    return this.mutate(request, async (tasks, project, at) => {
      const task = this.find(tasks, project, request.id);
      if (task.status !== QUEUE_STATUS) throw new Error("Only queued specs can be reordered.");
      tasks.placeProjectTask(
        project,
        { id: task.id, revision: request.revision, status: QUEUE_STATUS, index: request.index },
        at,
      );
    });
  }

  /** Deletes a task and its spec, after confirmation. */
  delete(request: DeleteProjectTask): Promise<ProjectTaskBoard | null> {
    return this.ports.write(request.databaseEpoch, async () => {
      const tasks = this.tasks();
      const project = this.ports.project(request);
      const task = this.find(tasks, project, request.id);
      if (
        !(await this.ports.confirm(
          "delete-project-task",
          `Delete "${task.name}" and its spec? This cannot be undone.`,
        ))
      )
        return null;
      // The project may have closed while the confirmation was open.
      const current = this.ports.project(request);
      await this.pairs.delete(current, { taskId: request.id });
      return this.published(tasks, current);
    });
  }

  /**
   * Follows each manual run: a Running task moves to Done when its spec's workflow completed, and
   * to Needs attention when it failed, was cancelled or is gone. Safe to repeat.
   */
  async followRuns(
    state: (workflowId: string) => Promise<FactoryBuildState>,
    epoch?: number,
  ): Promise<void> {
    let running: { project: string; task: ProjectTask }[];
    try {
      this.ports.assertDatabase(epoch);
      running = this.tasks().tasksWithStatus("running");
    } catch {
      // No database is connected, or it changed.
      return;
    }
    for (const { project, task } of running) {
      let next: ProjectTaskStatus | undefined;
      try {
        const workflowId = specStore(this.ports.storage()).get(project, task.specId).run
          ?.workflowId;
        next = workflowId ? RUN_ENDED[await state(workflowId)] : "factory-attention";
      } catch {
        // The spec could not be read; the next round tries again.
        continue;
      }
      if (!next) continue;
      const status = next;
      await this.ports
        .write(epoch, async () => {
          const tasks = this.tasks();
          const saved = tasks.projectTasks(project).find((entry) => entry.id === task.id);
          // A person moved it while the workflow was read.
          if (saved?.status !== "running") return;
          tasks.placeProjectTask(
            project,
            { id: saved.id, revision: saved.revision, status, index: 0 },
            this.ports.now(),
          );
          this.ports.changed();
        })
        .catch(() => undefined);
    }
  }

  private approved(project: string, task: ProjectTask): boolean {
    try {
      return specApproved(specStore(this.ports.storage()).get(project, task.specId));
    } catch {
      return false;
    }
  }

  private find(tasks: ProjectTaskStore, project: string, id: string): ProjectTask {
    const task = tasks.projectTasks(project).find((entry) => entry.id === id);
    if (!task) throw new Error("This spec no longer exists");
    return task;
  }

  private tasks(): ProjectTaskStore {
    return projectTaskStore(this.ports.storage());
  }

  private board(tasks: ProjectTaskStore, project: string): ProjectTaskBoard {
    return { tasks: tasks.projectTasks(project) };
  }

  private mutate(
    identity: ProjectTaskIdentity & { creationId?: string | undefined },
    write: (
      tasks: ProjectTaskStore,
      project: string,
      at: string,
    ) => Promise<void> | Promise<"announced" | undefined>,
  ): Promise<ProjectTaskBoard> {
    return this.ports.write(identity.databaseEpoch, async () => {
      const tasks = this.tasks();
      const project = this.ports.project(identity);
      if ((await write(tasks, project, this.ports.now())) !== "announced")
        return this.published(tasks, project);
      const board = this.board(tasks, project);
      // Both the first save and a replay resolve to the committed pair within this write.
      if (identity.creationId) {
        const task = tasks.taskOfCreation(project, identity.creationId);
        if (!task)
          throw new Error("Could not confirm the saved spec. Check Projects before retrying.");
        board.creation = { id: identity.creationId, taskId: task.id };
      }
      return board;
    });
  }

  private published(tasks: ProjectTaskStore, project: string): ProjectTaskBoard {
    this.ports.changed();
    return this.board(tasks, project);
  }
}
