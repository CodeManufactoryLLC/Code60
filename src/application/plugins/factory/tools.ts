import {
  agentActor,
  canApproveSpec,
  FACTORY_TOOL_LIMITS,
  FACTORY_UNTRUSTED_NOTICE,
  type Factory,
  type FactoryChangeResult,
  type FactoryItem,
  type FactorySpecAction,
  type FactoryStatusResult,
  type FactoryTool,
  type FactoryToolSpec,
  nextSpecStepToWrite,
  PROJECT_TASK_MOVES,
  type ProjectTask,
  parseFactoryToolArgs,
  projectTaskStatusName,
  QUEUE_FROM_STATUS,
  QUEUE_STATUS,
  type SpecSummary,
  specStepsApproved,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import type { HostSpecs } from "../specs/host.js";
import type { HostProjectTasks } from "../tasks/host.js";
import type { HostFactory } from "./host.js";

/** The project a Factory tool call acts on: the folder Relay named, and the database epoch. */
export interface FactoryToolScope {
  project: string;
  epoch: number;
}

/** What the Factory tools reach: the same host methods the Factory and Projects pages call. */
export interface FactoryToolHosts {
  ports: Pick<PluginHostPorts, "knownProjects">;
  factory: Pick<HostFactory, "get" | "queue" | "resume" | "pullNow" | "line"> &
    Partial<Pick<HostFactory, "discussion">>;
  specs: Pick<HostSpecs, "list" | "approve">;
  tasks: Pick<HostProjectTasks, "list" | "move">;
}

const untrusted = { untrusted: true as const, notice: FACTORY_UNTRUSTED_NOTICE };

const cut = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}…`;

/** A Factory that may start a build at its next check when asked to pull now. */
function canPullNow(factory: Factory, tasks: readonly ProjectTask[]): boolean {
  return (
    factory.enabled &&
    !factory.items.some(
      (item) => item.building || item.stage === "review" || item.stage === "repair",
    ) &&
    tasks.some((task) => task.status === QUEUE_STATUS)
  );
}

/** The steps a spec allows now, as the page's buttons would offer them. */
function specActions(
  task: ProjectTask,
  spec: SpecSummary | undefined,
  item: FactoryItem | undefined,
  direct: boolean,
): FactorySpecAction[] {
  const actions: FactorySpecAction[] = [];
  if (spec && canApproveSpec(spec.steps)) actions.push("approve");
  if (task.status === QUEUE_FROM_STATUS && spec && specStepsApproved(spec.steps))
    actions.push("queue");
  if (task.status === "factory-attention" && item?.stoppedAt) actions.push("continue");
  if (!direct && item?.asked && item.workflowId) actions.push("answer");
  if ((PROJECT_TASK_MOVES.ready as readonly string[]).includes(task.status))
    actions.push("back_to_ready");
  return actions;
}

function specEntry(
  task: ProjectTask,
  spec: SpecSummary | undefined,
  item: FactoryItem | undefined,
  buildLimit: number | null,
  discussion: ReturnType<HostFactory["discussion"]>,
): FactoryToolSpec {
  const builds =
    item?.approvedRevision && item.builtRevision === item.approvedRevision
      ? (item.attempts ?? 0)
      : 0;
  return {
    specId: task.specId,
    title: spec?.title ?? task.name,
    revision: spec?.revision ?? 0,
    stage: projectTaskStatusName(task.status),
    written: spec ? nextSpecStepToWrite(spec.steps) === null : false,
    approved: spec ? specStepsApproved(spec.steps) : false,
    ...(item ? { builds: { done: builds, limit: buildLimit } } : {}),
    ...(item?.workflowId ? { workflowId: item.workflowId } : {}),
    ...(item?.provider ? { provider: item.provider } : {}),
    ...(item?.pull
      ? {
          pull: {
            number: item.pull,
            ...(item.repository ? { repository: item.repository } : {}),
          },
        }
      : {}),
    ...(task.status === "factory-attention" && item?.stoppedAt
      ? { stoppedAt: item.stoppedAt }
      : {}),
    ...((discussion ? discussion !== "active" : item?.asked) ? { waiting: true as const } : {}),
    ...(item?.note ? { note: cut(item.note, FACTORY_TOOL_LIMITS.note) } : {}),
    ...(item?.findings ? { findings: cut(item.findings, FACTORY_TOOL_LIMITS.findings) } : {}),
    actions: specActions(task, spec, item, !!discussion),
  };
}

/**
 * The built-in Relay's Factory tools (SEC-2.4.7): read a project's line, approve a written spec,
 * and take the Factory page's steps on a spec. Each step calls the host method the page's button
 * calls, with every check it makes; the spec comes from the call and its revision guards against
 * a change in between. Nothing here turns a Factory on or changes its settings (SEC-2.4.1).
 */
export class FactoryTools {
  constructor(private readonly hosts: FactoryToolHosts) {}

  async call(name: FactoryTool, args: unknown, scope: FactoryToolScope): Promise<unknown> {
    switch (name) {
      case "code60_factory_status":
        parseFactoryToolArgs(name, args);
        return this.status(scope);
      case "code60_approve_spec": {
        const input = parseFactoryToolArgs(name, args);
        const identity = this.identity(scope);
        const spec = await this.hosts.specs.approve(
          { ...identity, id: input.specId, revision: input.revision },
          agentActor("relay"),
        );
        const task = this.hosts.tasks
          .list(identity)
          .tasks.find((entry) => entry.specId === spec.id);
        const stage = projectTaskStatusName(task?.status ?? QUEUE_FROM_STATUS);
        return {
          ...untrusted,
          spec: { specId: spec.id, revision: spec.revision, stage },
          next: `Approved. The spec is at revision ${spec.revision} in ${stage}. Queue it with code60_factory_control when it should be built.`,
        } satisfies FactoryChangeResult;
      }
      case "code60_factory_control": {
        const input = parseFactoryToolArgs(name, args);
        const identity = this.identity(scope);
        if (input.action === "pull_now") {
          this.hosts.factory.pullNow(identity);
          return {
            ...untrusted,
            next: "The Factory starts the first queued spec at its next check, within 30 seconds.",
          } satisfies FactoryChangeResult;
        }
        const task = this.task(scope, input.specId, input.revision);
        const request = { ...identity, taskId: task.id, revision: task.revision };
        const board =
          input.action === "queue"
            ? await this.hosts.factory.queue(
                { ...request, ...(input.provider ? { provider: input.provider } : {}) },
                "relay",
              )
            : input.action === "continue"
              ? await this.hosts.factory.resume(request, "relay")
              : await this.hosts.tasks.move(
                  { ...identity, id: task.id, revision: task.revision, to: "ready" },
                  "relay",
                );
        const moved = board.tasks.find((entry) => entry.id === task.id);
        const stage = projectTaskStatusName(moved?.status ?? task.status);
        return {
          ...untrusted,
          spec: { specId: input.specId, revision: input.revision, stage },
          next:
            input.action === "queue"
              ? `Queued last in ${stage}. Follow it with code60_factory_status.`
              : input.action === "continue"
                ? `Continued in ${stage}. Follow it with code60_factory_status.`
                : `Moved to ${stage}. What the Factory sent for it stays on record.`,
        } satisfies FactoryChangeResult;
      }
    }
  }

  private status(scope: FactoryToolScope): FactoryStatusResult {
    const identity = this.identity(scope);
    const factory = this.hosts.factory.get(identity);
    const { tasks } = this.hosts.tasks.list(identity);
    const specs = new Map(this.hosts.specs.list(identity).specs.map((spec) => [spec.id, spec]));
    const items = new Map(factory.items.map((item) => [item.taskId, item]));
    // The line's order, with Done last so a long history is what the limit leaves out.
    const ordered = [
      ...tasks.filter((task) => task.status !== "done"),
      ...tasks.filter((task) => task.status === "done"),
    ];
    const listed = ordered.slice(0, FACTORY_TOOL_LIMITS.specs);
    const { settings } = factory;
    // Building's gate sets the minutes between builds, and Deploying's whether merges wait for a
    // person.
    const gates = this.hosts.factory.line({ databaseEpoch: identity.databaseEpoch }).settings;
    return {
      ...untrusted,
      factory: {
        enabled: factory.enabled,
        baseBranch: settings.baseBranch,
        minutesBetweenBuilds: gates["factory-building"].everyMinutes,
        minutesPerBuild: settings.maxMinutes,
        buildsPerSpec: settings.maxAttempts,
        reviewsPerBuild: settings.maxReviews,
        merges: gates["factory-deploying"].control === "system",
        ...(settings.provider ? { buildWith: settings.provider } : {}),
        ...(factory.providers ? { providers: factory.providers } : {}),
        ...(factory.lastStartedAt ? { lastStartedAt: factory.lastStartedAt } : {}),
        ...(factory.checkedAt ? { checkedAt: factory.checkedAt } : {}),
        ...(factory.pullAsked ? { pullAsked: true as const } : {}),
        canPullNow: canPullNow(factory, tasks),
      },
      specs: listed.map((task) =>
        specEntry(
          task,
          specs.get(task.specId),
          items.get(task.id),
          settings.maxAttempts,
          this.hosts.factory.discussion?.(items.get(task.id)),
        ),
      ),
      more: ordered.length - listed.length,
      next: factory.enabled
        ? "Act on each spec with the steps it lists. When a waiting spec has no answer action, leave its decision with the Work Owner or person."
        : "This project's Factory is off, so nothing queued is built. Only a person turns it on, in the Factory page; tell them if a spec should be built.",
    };
  }

  /** The project's stored ID, which the page methods take, from the folder Relay named. */
  private identity(scope: FactoryToolScope): { projectId: string; databaseEpoch: number } {
    const known = this.hosts.ports.knownProjects().find(({ path }) => path === scope.project);
    if (!known) throw new Error("This project is not one the database knows.");
    return { projectId: known.id, databaseEpoch: scope.epoch };
  }

  /** The task of the spec the call names, refused when the spec changed since it was read. */
  private task(scope: FactoryToolScope, specId: string, revision: number): ProjectTask {
    const identity = this.identity(scope);
    const spec = this.hosts.specs.list(identity).specs.find((entry) => entry.id === specId);
    if (!spec) throw new Error("This spec no longer exists in this project.");
    if (spec.revision !== revision)
      throw new Error(
        `This spec is at revision ${spec.revision} now. Read it again with code60_factory_status.`,
      );
    const task = this.hosts.tasks.list(identity).tasks.find((entry) => entry.specId === specId);
    if (!task) throw new Error("This spec has no task.");
    return task;
  }
}
