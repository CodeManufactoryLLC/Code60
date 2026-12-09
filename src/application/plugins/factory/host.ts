import { randomUUID } from "node:crypto";
import {
  FACTORY_BRANCH_PREFIX,
  FACTORY_COLUMN_IDS,
  FACTORY_COLUMNS,
  FACTORY_LIMITS,
  FACTORY_RESTART_COLUMNS,
  FACTORY_SPEC_COLUMNS,
  type Factory,
  type FactoryColumnId,
  type FactoryIdentity,
  type FactoryItem,
  isFactoryColumn,
  PROJECT_TASK_COLUMN_LIMIT,
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  type SaveFactorySettings,
  type SetFactoryEnabled,
  SPEC_LIMITS,
  SPEC_STEPS,
  type Spec,
  type StartedFactorySpec,
  type StartFactorySpec,
  specPlanWorkflow,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import { newSpec } from "../specs/host.js";
import { type SpecStore, specStore } from "../specs/store.js";
import { type ProjectTaskStore, projectTaskStore } from "../tasks/store.js";
import type { FactoryBuildState, FactoryBuilds } from "./builds.js";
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

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, FACTORY_LIMITS.note);

/** GitHub's own limit for a pull request body is 65536 characters. */
const PULL_BODY = 60_000;

/** The body of a build's pull request: the intent and the requirements a person approved. */
function pullRequestBody(spec: Spec): string {
  const requirements = spec.requirements.map(
    (requirement) => `- **${requirement.id} ${requirement.title}**: ${requirement.text}`,
  );
  return [
    "## Intent",
    spec.intent,
    ...(requirements.length ? ["## Requirements", requirements.join("\n")] : []),
    "Built by the Code60 Factory from a spec a person approved.",
  ]
    .join("\n\n")
    .slice(0, PULL_BODY);
}

/** Why a build that ended, or that the Factory ended, puts its task in Needs attention. */
const STOPPED: Partial<Record<FactoryBuildState, string>> = {
  failed: "The build failed. Open Workflows to see why.",
  cancelled: "The build was cancelled.",
  missing: "The record of the build's workflow is missing.",
  waiting: "The build asked for an answer, and the Factory does not wait for one. It was stopped.",
};

/**
 * One Factory per project (KB-ARCH-019). It owns the Factory columns of the project's board and
 * moves a task between Spec and Queued as its spec is written and approved. `tick` builds the
 * oldest queued task and follows the build. Only a person in the page reaches `setEnabled`,
 * `saveSettings` and `startSpec`; no agent tool leads here (SEC-2.3.1, SEC-2.3.2).
 */
export class HostFactory {
  private ticking = false;
  /** The database epoch the running tick was given; its writes fail when the database changed. */
  private epoch: number | undefined;

  constructor(
    private readonly ports: PluginHostPorts,
    private readonly notices: FactoryNotices,
    /** Absent until the gateway provides the workflow service. */
    private readonly builds: () => FactoryBuilds | undefined = () => undefined,
  ) {}

  get(request: FactoryIdentity): Factory {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.read(this.ports.project(request));
  }

  setEnabled(request: SetFactoryEnabled): Promise<Factory> {
    return this.ports.write(request.databaseEpoch, async () => {
      const project = this.ports.project(request);
      const factory = this.factory();
      const saved = factory.state(project);
      if (saved.revision !== request.revision)
        throw new Error("The Factory changed. Reload and try again.");
      if (request.enabled) this.addColumns(project);
      const at = this.ports.now();
      factory.save(
        project,
        { enabled: request.enabled, settings: saved.settings },
        request.revision,
        at,
      );
      // Turning the Factory off stops what it is building (SEC-2.3.7).
      if (!request.enabled)
        for (const item of factory.items(project).filter((entry) => entry.building)) {
          factory.saveItem(
            project,
            { ...item, building: false, note: "Stopped: the Factory was turned off." },
            at,
          );
          await this.cancel(item);
        }
      this.ports.changed();
      // The board's locked columns follow the switch.
      this.notices.tasks();
      return this.read(project);
    });
  }

  saveSettings(request: SaveFactorySettings): Promise<Factory> {
    return this.ports.write(request.databaseEpoch, async () => {
      const project = this.ports.project(request);
      const factory = this.factory();
      factory.save(
        project,
        { enabled: factory.state(project).enabled, settings: request.settings },
        request.revision,
        this.ports.now(),
      );
      this.ports.changed();
      return this.read(project);
    });
  }

  /**
   * One step for each open project whose Factory is on: follow the build in progress, or start
   * the oldest queued task when the schedule allows. Safe to repeat. A closed project, a Factory
   * that is off and a task a person moved out of Building all stop here (SEC-2.3.7).
   */
  async tick(openProjects: readonly string[], epoch?: number): Promise<void> {
    const builds = this.builds();
    if (!builds || this.ticking) return;
    this.ticking = true;
    this.epoch = epoch;
    try {
      let projects: string[];
      try {
        projects = this.factory().enabledProjects();
      } catch {
        // No database is connected.
        return;
      }
      for (const project of projects.filter((path) => openProjects.includes(path)))
        try {
          await this.step(project, builds);
        } catch {
          // The next tick reads the saved state again.
        }
    } finally {
      this.ticking = false;
    }
  }

  private async step(project: string, builds: FactoryBuilds): Promise<void> {
    for (const item of this.factory()
      .items(project)
      .filter((entry) => entry.building))
      await this.follow(project, item, builds);
    if (!this.factory().state(project).enabled) return;
    // One task at a time.
    if (
      this.factory()
        .items(project)
        .some((entry) => entry.building)
    )
      return;
    await this.startNext(project, builds);
  }

  /** Moves a building task on when its workflow ended, and stops a build that may not go on. */
  private async follow(project: string, item: FactoryItem, builds: FactoryBuilds): Promise<void> {
    const task = this.task(project, item.taskId);
    if (task?.status !== "factory-building") {
      // A person moved or deleted the task: that is Stop.
      await this.cancel(item);
      await this.change(project, item.taskId, null, {
        note: "Stopped: the task was moved out of Building.",
      });
      return;
    }
    if (!item.workflowId) return;
    const state = await builds.state(item.workflowId);
    if (state === "completed") {
      await this.deliver(project, item, builds);
      return;
    }
    const limit = this.factory().state(project).settings.maxMinutes;
    const elapsed = Date.parse(this.ports.now()) - Date.parse(item.startedAt ?? "");
    const late = elapsed > limit * 60_000;
    const note = STOPPED[state] ?? (late ? `The build took longer than ${limit} minutes.` : "");
    if (!note) return;
    if (state === "waiting" || state === "running") await this.cancel(item);
    await this.change(project, item.taskId, "factory-attention", { note });
  }

  /**
   * Sends a finished build out, one change per step: first the push, then the pull request. The
   * step before it checked that the Factory is on and the task is still in Building, so a person
   * can stop between the two (SEC-2.3.7). Each change is recorded on the task (SEC-2.3.8), and the
   * branch, the base and the commit come from saved state alone (SEC-2.3.5).
   */
  private async deliver(project: string, item: FactoryItem, builds: FactoryBuilds): Promise<void> {
    const branch = `${FACTORY_BRANCH_PREFIX}${item.taskId}`;
    const at = this.ports.now();
    type Sent = NonNullable<FactoryItem["sent"]>[number];
    const sent = (entry: Omit<Sent, "at">): Sent[] =>
      [...(item.sent ?? []), { ...entry, at }].slice(-FACTORY_LIMITS.sent);
    if (!item.commit) {
      let commit: string;
      try {
        commit = await builds.push(project, branch);
      } catch (error) {
        await this.change(project, item.taskId, "factory-attention", {
          sent: sent({ kind: "push", outcome: "failed" }),
          note: `Built on ${branch}, but not pushed. ${message(error)}`.slice(
            0,
            FACTORY_LIMITS.note,
          ),
        });
        return;
      }
      await this.change(project, item.taskId, "factory-building", {
        commit,
        sent: sent({ kind: "push", commit, outcome: "done" }),
        note: `Pushed ${branch}.`,
      });
      return;
    }
    const commit = item.commit;
    if (item.opening) {
      // Code60 stopped between asking and the answer. It never asks twice (SEC-4.5.4).
      await this.change(project, item.taskId, "factory-attention", {
        opening: false,
        sent: sent({ kind: "pull-request", commit, outcome: "unknown" }),
        note: `Code60 stopped while it opened the pull request for ${branch}, so there may or may not be one. Look on GitHub.`,
      });
      return;
    }
    const spec = this.specOf(project, item.specId);
    // Saved before GitHub is asked, so a restart in between does not ask again.
    await this.change(project, item.taskId, "factory-building", { opening: true });
    const answer = await builds.openPullRequest(project, {
      head: branch,
      base: this.factory().state(project).settings.baseBranch,
      title: (spec?.title || item.taskName || branch).slice(0, 300),
      body: spec ? pullRequestBody(spec) : "",
    });
    if (answer.outcome === "done") {
      await this.change(project, item.taskId, "factory-review", {
        opening: false,
        pull: answer.number,
        repository: answer.repository.slice(0, 150),
        sent: sent({ kind: "pull-request", commit, outcome: "done", number: answer.number }),
        note: `Pull request ${answer.number} is open in ${answer.repository}.`.slice(
          0,
          FACTORY_LIMITS.note,
        ),
      });
      return;
    }
    await this.change(project, item.taskId, "factory-attention", {
      opening: false,
      sent: sent({ kind: "pull-request", commit, outcome: answer.outcome }),
      note: (answer.outcome === "unknown"
        ? `GitHub did not answer when Code60 opened the pull request for ${branch}, so there may or may not be one. Look on GitHub.`
        : `Pushed ${branch}, but the pull request was not opened. ${answer.reason}`
      ).slice(0, FACTORY_LIMITS.note),
    });
  }

  /** Starts a build for the first task in Queued whose spec is still approved as it was. */
  private async startNext(project: string, builds: FactoryBuilds): Promise<void> {
    const { settings, lastStartedAt } = this.factory().state(project);
    const now = this.ports.now();
    if (
      lastStartedAt &&
      Date.parse(now) - Date.parse(lastStartedAt) < settings.everyMinutes * 60_000
    )
      return;
    const queued = this.tasks()
      .projectTasks(project)
      .filter((task) => task.status === "factory-queued");
    for (const task of queued) {
      const item = this.factory().itemOfTask(project, task.id);
      // A card a person left in Queued while the Factory was off has no spec to build.
      if (!item) continue;
      const spec = this.specOf(project, item.specId);
      if (!spec || !approved(spec) || spec.revision !== item.approvedRevision) {
        // The spec changed while nothing was watching: it needs a person again (SEC-2.3.2).
        await this.change(project, task.id, "factory-spec", {
          approvedRevision: undefined,
          note: "The spec changed after it was approved. Approve it again.",
        });
        continue;
      }
      const attempts = item.builtRevision === spec.revision ? (item.attempts ?? 0) : 0;
      if (attempts >= settings.maxAttempts) {
        await this.change(project, task.id, "factory-attention", {
          note: `The Factory built this task ${plural(attempts, "time")}, which is the limit. Change the spec or raise the limit.`,
        });
        continue;
      }
      let tasks: ReturnType<typeof specPlanWorkflow>["tasks"];
      try {
        tasks = specPlanWorkflow(spec).tasks.map((entry) => ({
          ...entry,
          checks:
            settings.checkCommand && !entry.checks.includes(settings.checkCommand)
              ? [...entry.checks.slice(0, 29), settings.checkCommand]
              : entry.checks,
        }));
      } catch (error) {
        await this.change(project, task.id, "factory-attention", { note: message(error) });
        continue;
      }
      const workflowId = randomUUID();
      // Saved before the workflow starts, so a restart in between finds the claim.
      await this.change(project, task.id, "factory-building", {
        workflowId,
        builtRevision: spec.revision,
        attempts: attempts + 1,
        startedAt: now,
        building: true,
        note: undefined,
        commit: undefined,
        opening: undefined,
        pull: undefined,
        repository: undefined,
      });
      try {
        const outcome = await builds.start({
          workflowId,
          taskId: task.id,
          specId: spec.id,
          specRevision: spec.revision,
          name: spec.title,
          repository: project,
          baseBranch: settings.baseBranch,
          branch: `${FACTORY_BRANCH_PREFIX}${task.id}`,
          tasks,
          autoApprove: settings.autoApprove,
          maxMinutes: settings.maxMinutes,
        });
        if (outcome === "busy") {
          await this.change(project, task.id, "factory-queued", {
            workflowId: undefined,
            attempts,
            startedAt: undefined,
            building: false,
            note: "Waiting: another workflow is using this project's checkout.",
          });
          return;
        }
        await this.ports.write(this.epoch, async () => {
          this.factory().started(project, now);
          this.ports.changed();
        });
      } catch (error) {
        await this.change(project, task.id, "factory-attention", {
          building: false,
          note: `The build could not start. ${message(error)}`.slice(0, FACTORY_LIMITS.note),
        });
      }
      return;
    }
  }

  /** Saves what changed about a task's build and moves the task; `null` leaves it where it is. */
  private change(
    project: string,
    taskId: string,
    status: FactoryColumnId | null,
    patch: Partial<FactoryItem>,
  ): Promise<void> {
    return this.ports.write(this.epoch, async () => {
      const factory = this.factory();
      const item = factory.itemOfTask(project, taskId);
      if (!item) return;
      const at = this.ports.now();
      const building = status === "factory-building";
      factory.saveItem(project, { ...item, building, ...patch }, at);
      const task = this.task(project, taskId);
      if (!task) factory.deleteItem(project, taskId);
      else if (status && task.status !== status) {
        this.tasks().placeProjectTask(
          project,
          { id: task.id, revision: task.revision, status, index: PROJECT_TASK_LIMIT },
          at,
        );
        this.notices.tasks();
      }
      this.ports.changed();
    });
  }

  private async cancel(item: FactoryItem): Promise<void> {
    if (!item.workflowId) return;
    try {
      await this.builds()?.cancel(item.workflowId);
    } catch {
      // The workflow may already have ended; the task still stops here.
    }
  }

  private task(project: string, id: string): ProjectTask | undefined {
    return this.tasks()
      .projectTasks(project)
      .find((entry) => entry.id === id);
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
      if (isFactoryColumn(task.status) && !FACTORY_RESTART_COLUMNS.includes(task.status))
        throw new Error("The Factory is already working on this task.");
      const at = this.ports.now();
      const linked = factory.itemOfTask(project, task.id);
      const spec = (linked && this.specOf(project, linked.specId)) ?? this.create(project, task);
      this.settle(project, linked ?? { taskId: task.id, specId: spec.id }, spec, task, at);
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
    const names = new Map(
      this.tasks()
        .projectTasks(project)
        .map((task) => [task.id, task.name]),
    );
    return {
      ...factory.state(project),
      items: factory.items(project).map((item) => {
        const taskName = names.get(item.taskId);
        return taskName === undefined ? item : { ...item, taskName };
      }),
    };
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
    link: FactoryItem,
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
        // Builds of this revision still count toward the limit (SEC-2.3.4).
        ...(link.builtRevision === spec.revision
          ? { builtRevision: link.builtRevision, attempts: link.attempts }
          : {}),
        // What was sent for the task stays on record (SEC-2.3.8).
        ...(link.sent ? { sent: link.sent } : {}),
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
