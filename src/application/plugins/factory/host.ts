import { randomUUID } from "node:crypto";
import {
  type AdvanceFactoryTask,
  ALL_FACTORIES_LIMIT,
  type AllFactories,
  type AllFactoriesRequest,
  FACTORY_BRANCH_PREFIX,
  FACTORY_LABEL_BACKOFF_MINUTES,
  FACTORY_LABELS_PER_STEP,
  FACTORY_LIMITS,
  FACTORY_PULL_IDLE_MINUTES,
  FACTORY_PULL_READS_PER_STEP,
  FACTORY_STATUS_IDS,
  FACTORY_TOKEN_SPECS_LIMIT,
  FACTORY_WAITING_FOR_SLOT,
  FACTORY_WORKFLOW_HISTORY,
  type Factory,
  type FactoryCheckRun,
  type FactoryHeldStage,
  type FactoryIdentity,
  type FactoryItem,
  type FactoryLine,
  type FactoryLineStage,
  type FactoryModelRequest,
  type FactoryRepositorySettings,
  type FactoryReview,
  type FactoryReviewStream,
  type FactorySpecTokens,
  type FactoryTaskRequest,
  type FactoryTokens,
  factoryProtectedPath,
  factoryRepositorySettings,
  factoryStageLabel,
  factoryStageTokens,
  githubMergeChecks,
  isFactoryStatus,
  lineDueAt,
  lineFull,
  type ModelSettings,
  NEW_PROJECT_TASK_STATUS,
  outcomeRequirements,
  outcomeRevision,
  outcomeTasks,
  PERSON,
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  type ProjectTaskBoard,
  type ProjectTaskStatus,
  projectTaskStatusName,
  QUEUE_FROM_STATUS,
  QUEUE_STATUS,
  type QueueFactoryTask,
  type ResumeFactoryTask,
  renderFactoryBaseUpdate,
  renderFactoryRepair,
  type SavedEscalation,
  type SaveFactoryLine,
  type SaveFactorySettings,
  type SetFactoryEnabled,
  type Spec,
  type SpecRequest,
  specFileMarkdown,
  specFilePath,
  type WorkflowProviderOption,
} from "../../../bridge/index.js";
import { specApproved as approved } from "../pairs.js";
import type { PluginHostPorts } from "../ports.js";
import { approveOutcome } from "../specs/host.js";
import { type SpecStore, specStore } from "../specs/store.js";
import { type ProjectTaskStore, projectTaskStore } from "../tasks/store.js";
import type {
  FactoryBuildState,
  FactoryBuilds,
  FactoryCommitChecks,
  FactoryPullRead,
  FactorySpecFile,
  FactoryStopAnswer,
  FactoryStopOffer,
} from "./builds.js";
import {
  type FactoryLineStore,
  factoryLineStore,
  heldAsks,
  lineCounts,
  lineSpecs,
} from "./line.js";
import { FactoryReviewStreams } from "./review-stream.js";
import { type FactoryMergeEvidence, type FactoryStore, factoryStore } from "./store.js";

/** How the Factory tells the Projects page that it changed its tasks. */
/** A spec the Factory stopped on, for the Inbox, or whose build waits on a question. */
export interface FactoryAttention {
  projectId: string;
  specId: string;
  title: string;
  workflowId?: string;
  pull?: number;
  step?: string;
  unreadableReview?: boolean;
  retries?: number;
}

/** Only stored identifiers and fixed classifications may enter a Relay brief. */
function blockerDetails(item: FactoryItem | undefined) {
  if (!item) return {};
  const stage = item.stoppedAt ?? stoppedAt(item);
  return {
    ...(item.workflowId && { workflowId: item.workflowId }),
    ...(item.pull && { pull: item.pull }),
    ...(stage && { step: STEP_NAMES[stage] }),
    ...(stage === "review" &&
      item.note?.includes("The reviewer's answer could not be read") && { unreadableReview: true }),
  };
}

/** A task the escalation router follows, with the escalation saved on it. */
export interface FactoryAttentionEscalation {
  project: string;
  taskId: string;
  specId: string;
  /**
   * Set while the task is in Needs attention: the stage's name, the note it stopped with and when
   * it entered Needs attention.
   */
  attention?: { stage: string; note: string; since: string };
  escalation?: SavedEscalation;
}

export interface FactoryNotices {
  specs?(): void;
  tasks(): void;
  /**
   * The open projects changed, so the waiting list may have. Wakes the application's readers
   * without a Factory revision, which would make the Factory page read and draw again unseen.
   */
  opened(): void;
  /**
   * The Factory moved a spec on its line: its chat hears of it. `stage` is the
   * stage's name and `note` what the Factory recorded.
   */
  moved?(project: string, specId: string, status: string, stage: string, note: string): void;
}

/** The columns where a build may wait on a question, in queue order. */
const WAITING_COLUMNS = ["factory-building", "factory-review", "factory-deploying"] as const;

const plural = (count: number, word: string) => (count === 1 ? `1 ${word}` : `${count} ${word}s`);

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, FACTORY_LIMITS.note);
/**
 * The failure's own words that a step's error carries beside its fixed message, such as Git's
 * output for a failed push, already redacted and bounded (KB-SUB-002). Saved for the
 * person on the task only; the note, which a workflow's coordinator reads, stays fixed.
 */
const detailOf = (error: unknown): { detail?: string } => {
  const detail = (error as { detail?: unknown } | null)?.detail;
  return typeof detail === "string" && detail !== ""
    ? { detail: detail.slice(0, FACTORY_LIMITS.detail) }
    : {};
};

/** A held stage's name, and what play does to let a spec into it. */
const HELD: Record<FactoryHeldStage, { name: string; play: string }> = {
  "factory-review": { name: "In review", play: "Send to review" },
  "factory-deploying": { name: "Deploying", play: "Merge" },
  done: { name: "Done", play: "Mark done" },
};

/** GitHub's own limit for a pull request body is 65536 characters. */
const PULL_BODY = 60_000;

/** The body of a build's pull request: the intent and the requirements a person approved. */
/**
 * The branch of a task's build, here and on GitHub: its own `code60/factory-<workflow id>`, saved
 * when it starts. A build started before builds had branches of their own uses the task's.
 */
const buildBranch = (item: FactoryItem): string =>
  item.headBranch ?? `${FACTORY_BRANCH_PREFIX}${item.taskId}`;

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

type Sent = NonNullable<FactoryItem["sent"]>[number];

/** Why a build that ended puts its task in Needs attention. */
const STOPPED: Partial<Record<FactoryBuildState, string>> = {
  failed: "The build failed. Open the spec to see why.",
  cancelled: "The build was cancelled.",
  missing: "The record of the build's workflow is missing.",
};

/**
 * Shown on a task whose build or repair is stopped at a question. The task keeps its place and
 * the workflow is kept; the question goes to the spec's Work Owner, which answers it or
 * asks the person, and Relay may answer it too.
 */
const WAITING = {
  build: "The build is waiting on a question. Its Work Owner has it.",
  repair: "The repair is waiting on a question. Its Work Owner has it.",
} as const;
/** A blocked agent stays with the capability Work Owner, even if the provider is unavailable. */
const OWNER_WAIT = {
  owner: "The Work Owner is resolving a build question.",
  owner_question: "The Work Owner needs your input. Reply in the capability chat.",
  unavailable: "The Work Owner is unavailable. Open Delivery to retry.",
};
const PERSON_WAIT = "The build needs your input. Open Delivery to answer.";
const BUDGET_WAIT = "Agent budget spent. Open the spec’s Delivery tab to extend or stop.";
const PAUSED = "Build paused. Resume from the spec’s Delivery tab.";
const SAVED_WAITING = new Set<string>([
  ...Object.values(OWNER_WAIT),
  WAITING.build,
  WAITING.repair,
  "The build is waiting on a question. Open the spec to answer it, or let Relay answer it.",
  "The repair is waiting on a question. Open the spec to answer it, or let Relay answer it.",
  "The build is waiting for your answer. Open Workflows to answer it.",
  "The repair is waiting for your answer. Open Workflows to answer it.",
]);

/** Why a build cannot run with `provider` now; undefined when it can. */
const providerProblem = (
  providers: readonly WorkflowProviderOption[],
  provider: string,
): string | undefined => {
  const known = providers.find((entry) => entry.id === provider);
  if (!known) return `Code60 has no provider named ${provider.slice(0, 100)}.`;
  return known.ready ? undefined : `${known.name} is not connected.`;
};

/** The steps after a build, as the build's workflow names them. */
const STEP_NAMES: Record<NonNullable<FactoryItem["stoppedAt"]>, string> = {
  build: "push and pull request",
  review: "review",
  repair: "repair",
  merge: "merge",
  deploy: "checks after the merge",
};

/** The labels of the choices a stop question offers (REQ-1.2, REQ-1.3); their ids stay stable. */
const STOP_CHOICES = {
  repair: (reviews: number) => `Repair the findings and allow ${plural(reviews, "more review")}`,
  leavePull: "Leave the pull request for me",
  again: "Take the step again",
  leave: "Leave it for me",
  ready: "Move back to Ready",
  accept: "Accept the findings and go on to the merge",
  fix: "Send it to a repair",
  rerun: "Run the failed checks again",
  finish: "Accept the failed checks and finish",
} as const;

/** How long GitHub may still show a check as failed after its run was started again. */
const RERUN_SETTLE_MS = 120_000;

/** How long after a merge was accepted the pull request may still read as open and unqueued. */
const MERGE_SETTLE_MS = 120_000;

const REPAIR_STOPPED: Partial<Record<FactoryBuildState, string>> = {
  failed: "The repair failed. Open the spec to see why.",
  cancelled: "The repair was cancelled.",
  missing: "The record of the repair's workflow is missing.",
};

/** How long one answer about a repository's default branch and merge methods stands. */
const DISCOVERY_MS = 60_000;

/** One read of a repository's defaults for a Factory nobody saved yet. */
interface Discovery {
  /** When GitHub was asked. */
  at: number;
  done: Promise<void>;
  /** Absent until GitHub answers, and when it could not be read. */
  settings: FactoryRepositorySettings | undefined;
}

/**
 * A build or repair that says it is running and cannot be: Code60 lost track of its run, or
 * nothing about it changed for longer than the workflow's own time limit, which would have asked
 * for more time by then. The Factory stops it and moves the spec to Needs attention, where a
 * person or Relay takes it up, instead of showing it as running for ever.
 */
const STALLED = {
  lost: "Code60 lost track of this build, so the Factory stopped it. Continue to build it again.",
  quiet:
    "The build reported nothing for longer than its time limit, so the Factory stopped it. Continue to build it again.",
  /** How long a run Code60 cannot follow is given to come back, in minutes. */
  lostMinutes: 5,
  /** Minutes of silence beyond the Factory's time limit before a build counts as stalled. */
  marginMinutes: 15,
} as const;

/** The failed runs by name, as a sentence; empty for none. */
const failedRuns = (runs: readonly FactoryCheckRun[]): string => {
  const failed = runs.filter((run) => run.state === "failed").map((run) => run.name.slice(0, 60));
  const more = failed.length - 10;
  return failed.length
    ? `Failed: ${failed.slice(0, 10).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`
    : "";
};

/** The pull request a spec still has open on GitHub, as far as the Factory last read it. */
const openPull = (item: Pick<FactoryItem, "pull" | "pullState">): number | undefined =>
  item.pullState === "closed" || item.pullState === "merged" ? undefined : item.pull;

/** Where the Factory's work on a task stands, for a task that is about to stop. */
const stoppedAt = (item: FactoryItem): FactoryItem["stoppedAt"] =>
  item.repairing ? "repair" : (item.stage ?? (item.workflowId ? "build" : undefined));

/**
 * Who takes a step of the Factory page: a person, the built-in Relay's tool, or the
 * line's system gate a person set.
 */
export type FactoryActor = "person" | "relay" | "line";

/**
 * One Factory per project. A person queues a Ready task with `queue`; `tick` builds
 * the first queued task and follows the build through its Factory statuses. Only a person in the
 * page reaches `setEnabled` and `saveSettings`; `queue`, `resume` and `pullNow` are
 * also reached by the built-in Relay's Factory tools (KB-SUB-001). `requeue` is reached
 * only by the Debugger's catalog repair for a spec's case.
 */
export class HostFactory {
  // A tick may still be awaiting an old review even after a person has made a decision.
  private readonly superseded = new Set<string>();
  private readonly sending = new Set<string>();
  private ticking = false;
  /** When the loop last checked the queues, for the page's countdown to the next pull. */
  private checkedAt: string | undefined;
  /** The database epoch the running tick was given; its writes fail when the database changed. */
  private epoch: number | undefined;
  /** The open projects the loop last checked, so Pull now refuses a closed project. */
  private loaded: readonly string[] = [];
  /** Whether the loop has been told which projects are open; until then none counts as closed. */
  private opened = false;
  /** Counts changes to the open projects, so readers of the waiting list know to read again. */
  private openings = 0;
  /** Projects a person asked to pull from now: their next pull skips the wait between builds. */
  private readonly pullNowAsked = new Set<string>();
  /** What GitHub reported for each project whose Factory nobody saved yet. Memory only. */
  private readonly discovered = new Map<string, Discovery>();
  /** The reviewer's text while a review runs, to watch; memory only. */
  private readonly reviewStreams = new FactoryReviewStreams(FACTORY_LIMITS.reviewStream);
  /** When the Factory last read each spec's pull request, by project and task; memory only. */
  private readonly pullReadAt = new Map<string, number>();
  /**
   * The check runs of each task's merge commit as the deploy step last read them, by project and
   * task; memory only, shown on a Factory read and never saved.
   */
  private readonly mergeChecks = new Map<string, { commit: string; runs: FactoryCheckRun[] }>();

  constructor(
    private readonly ports: PluginHostPorts,
    private readonly notices: FactoryNotices,
    /** Absent until the gateway provides the workflow service. */
    private readonly builds: () => FactoryBuilds | undefined = () => undefined,
    /**
     * Asks for the next check now instead of at the loop's next interval, so a person's play acts
     * at once. Does nothing until the gateway starts the loop.
     */
    private readonly wake: () => void = () => {},
  ) {}

  private activeItem(project: string, specId: string) {
    const item = this.factory().itemOfSpec(project, specId);
    if (
      !item?.workflowId ||
      !item.builtRevision ||
      item.approvedRevision !== item.builtRevision ||
      !this.factory().state(project).enabled ||
      !this.builds()?.amend
    )
      throw new Error("There is no active Factory build for this capability.");
    if (
      item.merging ||
      item.mergeAsked ||
      item.submissionStarted ||
      item.mergeCommit ||
      item.pullState === "merged" ||
      item.stage === "deploy"
    )
      throw new Error("Submission has started. Save this change for a later delivery.");
    const status = this.task(project, item.taskId)?.status;
    if (
      !(
        (status === "factory-building" && item.building) ||
        (status === "factory-review" && item.stage)
      ) ||
      item.asked ||
      item.opening ||
      item.commenting ||
      this.sending.has(item.taskId)
    )
      throw new Error(
        "A delivery step is in progress or stopped. Check the build before proposing again.",
      );
    return { ...item, workflowId: item.workflowId, builtRevision: item.builtRevision };
  }

  /** A person may also have submitted the PR outside Code60. Read GitHub outside
   * the application write queue, then check the local submission flag again in it. */
  private async beforeSubmission(project: string, specId: string) {
    const item = this.activeItem(project, specId);
    if (item.pull) {
      const pull = await this.builds()?.pull(project, item.pull);
      if (!pull || pull.state !== "open" || pull.inQueue)
        throw new Error(
          "The pull request is closed or already submitted. Save changes for a later delivery.",
        );
    }
    return item;
  }

  /** The Work Owner can hold its own build, but cannot supply the approval or the outcome. */
  async proposeAmendment(project: string, epoch: number, specId: string, revision: number) {
    this.ports.assertDatabase(epoch);
    const active = await this.beforeSubmission(project, specId);
    if (!active.amendment) {
      const state = await this.builds()?.state(active.workflowId);
      if (
        state !== "running" &&
        state !== "completed" &&
        (state !== "waiting" || this.builds()?.discussion?.(active.workflowId) === "person")
      )
        throw new Error("Resolve the existing stop before amending this build.");
    }
    return this.ports.write(epoch, async () => {
      const item = this.activeItem(project, specId);
      if (
        item.workflowId !== active.workflowId ||
        item.pull !== active.pull ||
        item.builtRevision !== active.builtRevision
      )
        throw new Error("The active build changed.");
      const spec = this.specs().get(project, specId);
      if (
        spec.revision !== revision ||
        !spec.intent.trim() ||
        !spec.requirements.some((r) => r.state !== "retired")
      )
        throw new Error("Read the latest draft and finish intent and requirements first.");
      const base = this.specs().approved(project, specId, item.builtRevision);
      if (
        !base ||
        (base.intent === spec.intent &&
          base.requirementsMarkdown === spec.requirementsMarkdown &&
          JSON.stringify(base.requirements) === JSON.stringify(spec.requirements))
      )
        throw new Error("The draft has no changed intent or requirements.");
      const prior = item.amendment;
      if (prior && prior.phase !== "pending" && prior.phase !== "holding")
        throw new Error("A decision is already being applied.");
      if (prior?.phase === "pending" && prior.revision === revision) return { pending: true };
      const amendment = {
        id: randomUUID(),
        workflowId: item.workflowId,
        base: item.builtRevision,
        revision,
        phase: "holding" as const,
      };
      const saved = { ...item, amendment };
      if (this.ticking) this.superseded.add(item.taskId);
      this.factory().saveItem(project, saved, this.ports.now());
      this.ports.changed();
      await this.applyAmendment(project, saved);
      return { pending: true };
    });
  }

  /** This path is only exposed on the person's Specs bridge. The proposal binds both documents. */
  async decideAmendment(
    request: SpecRequest & { proposal: string; revision: number; choice: "approved" | "declined" },
  ) {
    this.ports.assertDatabase(request.databaseEpoch);
    if (request.choice === "approved")
      await this.beforeSubmission(this.ports.project(request), request.id);
    return this.soon(
      this.ports.write(request.databaseEpoch, async () => {
        const project = this.ports.project(request);
        const item = this.activeItem(project, request.id);
        const a = item.amendment;
        if (
          !a ||
          a.id !== request.proposal ||
          a.workflowId !== item.workflowId ||
          a.base !== item.builtRevision ||
          a.revision !== request.revision ||
          a.phase !== "pending"
        )
          throw new Error("This proposal is no longer pending.");
        const at = this.ports.now();
        const saved: FactoryItem = { ...item, amendment: { ...a, phase: request.choice } };
        const draft =
          request.choice === "approved" ? this.specs().get(project, request.id) : undefined;
        if (draft && draft.revision !== a.revision)
          throw new Error("The draft changed. Ask the Work Owner to present the latest wording.");
        this.ports.storage().transaction(() => {
          if (draft) {
            // Both files are presented together. Writing intent last marks the
            // requirements outdated for drafting, but the person just reviewed both.
            const next = approveOutcome(
              {
                ...draft,
                steps: {
                  ...draft.steps,
                  intent: { status: "draft" },
                  requirements: { status: "draft" },
                },
              },
              PERSON,
              at,
            );
            outcomeTasks(next);
            this.specs().save(project, next);
            // Keep the previous delivery frozen until the same engine has acknowledged the decision.
          }
          this.factory().saveItem(project, saved, at);
        });
        this.ports.changed();
        await this.applyAmendment(project, saved);
        return true;
      }),
    );
  }

  /** The durable choice is replayed after a restart until the workflow acknowledges its ID. */
  private async applyAmendment(project: string, item: FactoryItem) {
    const a = item.amendment;
    const builds = this.builds();
    if (
      !a ||
      a.phase === "pending" ||
      !builds?.amend ||
      item.workflowId !== a.workflowId ||
      item.builtRevision !== a.base
    )
      return;
    const revision = a.phase === "approved" ? a.revision + 1 : a.base;
    const settings = this.factory().state(project).settings;
    const outcome =
      a.phase === "approved" ? this.specs().approved(project, item.specId, revision) : undefined;
    if (a.phase === "approved" && !outcome)
      throw new Error("The approved amendment cannot be read.");
    await builds.amend({
      workflowId: a.workflowId,
      specId: item.specId,
      repository: project,
      proposal: a.id,
      base: a.base,
      revision,
      choice: a.phase === "holding" ? "pending" : a.phase,
      concurrent: settings.buildsAtOnce,
      holding: this.holdingWorkflows(project),
      ...(outcome
        ? { tasks: outcomeTasks(this.specs().withCurrentContext(project, outcome)) }
        : {}),
    });
    const next = { ...item };
    if (a.phase === "holding") {
      next.amendment = { ...a, phase: "pending" };
    } else {
      delete next.amendment;
      if (outcome) {
        next.approvedRevision = revision;
        next.builtRevision = revision;
        delete next.approvedCommit;
        delete next.findings;
        delete next.guidance;
        delete next.heldFor;
        delete next.releasedFor;
        delete next.passed;
        if (item.pull) {
          next.stage = "repair";
          next.repairing = true;
          next.amendedReview = true;
        } else {
          delete next.commit;
          delete next.specFileCommit;
        }
        next.note = "Amendment approved. Verifying the updated requirements.";
      }
    }
    this.factory().saveItem(project, next, this.ports.now());
    this.notices.specs?.();
    this.ports.changed();
  }

  /** Wakes the loop once `done` settles, for what a person just asked of it. */
  private soon<T>(done: Promise<T>): Promise<T> {
    return done.then((value) => {
      this.wake();
      return value;
    });
  }

  get(request: FactoryIdentity): Factory {
    this.ports.assertDatabase(request.databaseEpoch);
    return this.read(this.ports.project(request));
  }

  /**
   * The Factory for its page. For a Factory nobody saved yet it first asks GitHub what the
   * project's repository uses, so the form shows that base branch and merge method (KB-SUB-002).
   */
  async show(request: FactoryIdentity): Promise<Factory> {
    this.ports.assertDatabase(request.databaseEpoch);
    await this.discover(this.ports.project(request));
    return this.get(request);
  }

  /**
   * Reads the repository's default branch and allowed merge methods from GitHub for a Factory
   * nobody saved yet, at most once every `DISCOVERY_MS`. The backend reads the project's own
   * `origin` repository; nothing here comes from the browser or an agent. Memory
   * only: the values are saved when a person saves the form or turns the Factory on. While
   * GitHub cannot be read the built-in defaults stand. Never throws.
   */
  private async discover(project: string): Promise<void> {
    if (this.factory().state(project).revision !== 0) {
      this.discovered.delete(project);
      return;
    }
    const read = this.builds()?.repository;
    if (!read) return;
    const now = Date.parse(this.ports.now());
    const last = this.discovered.get(project);
    if (last && now - last.at < DISCOVERY_MS) return last.done;
    // The last answer stands while GitHub is asked again, and goes when GitHub cannot be read.
    const entry: Discovery = { at: now, done: Promise.resolve(), settings: last?.settings };
    entry.done = read(project).then(
      (repository) => {
        entry.settings = factoryRepositorySettings(repository);
      },
      () => {
        entry.settings = undefined;
      },
    );
    this.discovered.set(project, entry);
    return entry.done;
  }

  /**
   * The saved state, or for a Factory nobody saved yet the built-in settings with the base branch
   * and merge method GitHub last reported for the repository. A saved value always wins.
   */
  private shown(project: string): ReturnType<FactoryStore["state"]> {
    const state = this.factory().state(project);
    const found = state.revision === 0 ? this.discovered.get(project)?.settings : undefined;
    return found ? { ...state, settings: { ...state.settings, ...found } } : state;
  }

  /**
   * Every known project's saved Factory, by stored ID. A Factory that is on also counts the tasks
   * in each of its columns; one that is off holds no columns of its own.
   */
  listAll(request: AllFactoriesRequest): AllFactories {
    this.ports.assertDatabase(request.databaseEpoch);
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    const tasks = this.tasks();
    const factories = this.factory()
      .saved()
      .flatMap(({ project, enabled, lastStartedAt }) => {
        const projectId = known.get(project);
        if (!projectId) return [];
        const statuses = enabled ? tasks.projectTasks(project).map((task) => task.status) : [];
        return [
          {
            projectId,
            enabled,
            ...(lastStartedAt ? { lastStartedAt } : {}),
            ...(enabled
              ? {
                  counts: FACTORY_STATUS_IDS.map(
                    (column) => statuses.filter((status) => status === column).length,
                  ),
                }
              : {}),
          },
        ];
      });
    return { factories: factories.slice(0, ALL_FACTORIES_LIMIT) };
  }

  /**
   * Every spec in Needs attention, in each known project by stored ID, in queue order. Its note
   * stays on the spec page: an error there may name a path, which alerts never store.
   * Throws when no database is open.
   */
  needingAttention(): FactoryAttention[] {
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    return this.tasks()
      .tasksWithStatus("factory-attention")
      .flatMap(({ project, task }) => {
        const projectId = known.get(project);
        return projectId
          ? [
              {
                projectId,
                specId: task.specId,
                title: task.name,
                ...blockerDetails(this.factory().itemOfTask(project, task.id)),
              },
            ]
          : [];
      });
  }

  /**
   * Every task the escalation router follows (REQ-3.1): each in Needs attention, with the note it
   * stopped with, and each that still saves an escalation after it left Needs attention, so that
   * escalation is removed (REQ-4.5). Throws when no database is open.
   */
  attentionEscalations(): FactoryAttentionEscalation[] {
    const factory = this.factory();
    const tasks = this.tasks();
    // When each task last entered Needs attention: every stop is its own item.
    const waiting = new Map<string, string>();
    const projects = new Set(factory.saved().map((entry) => entry.project));
    for (const { project, task } of tasks.tasksWithStatus("factory-attention")) {
      const entered = tasks
        .stageMoves(project, task.id)
        .filter((move) => move.status === "factory-attention")
        .at(-1)?.at;
      waiting.set(`${project}\n${task.id}`, entered ?? task.updatedAt);
      projects.add(project);
    }
    const stage = projectTaskStatusName("factory-attention");
    return [...projects].flatMap((project) =>
      factory.items(project).flatMap((item): FactoryAttentionEscalation[] => {
        const since = this.discussion(item) ? undefined : waiting.get(`${project}\n${item.taskId}`);
        if (since === undefined && !item.escalation) return [];
        return [
          {
            project,
            taskId: item.taskId,
            specId: item.specId,
            ...(since === undefined ? {} : { attention: { stage, note: item.note ?? "", since } }),
            ...(item.escalation ? { escalation: item.escalation } : {}),
          },
        ];
      }),
    );
  }

  /**
   * Saves the router's escalation on a task, or removes it when `escalation` is undefined. Only
   * that field changes: the task keeps its column, note and build.
   */
  saveEscalation(
    project: string,
    taskId: string,
    escalation: SavedEscalation | undefined,
  ): Promise<void> {
    return this.ports.write(this.epoch, async () => {
      const factory = this.factory();
      const item = factory.itemOfTask(project, taskId);
      if (!item) return;
      factory.saveItem(project, { ...item, escalation }, this.ports.now());
      this.ports.changed();
    });
  }

  discussion(item: FactoryItem | undefined) {
    return item?.workflowId ? this.builds()?.discussion?.(item.workflowId) : undefined;
  }

  /**
   * Every spec whose build waits on a question, whether its workflow asked it while it built or
   * repaired (a task out of tries, a failed check, a limit) or the Factory put it to the workflow
   * about a step after the build, in each open
   * known project by stored ID whose Factory is on, in queue order: Building, then In review,
   * then Deploying. A task moved out of those columns, a Factory turned off or a project closed
   * no longer waits, even before the next check clears its item. Throws when no database is open.
   */
  waitingOnQuestion(): FactoryAttention[] {
    const known = new Map(this.ports.knownProjects().map(({ id, path }) => [path, id]));
    const factory = this.factory();
    const enabled = new Set(factory.enabledProjects());
    const tasks = this.tasks();
    return WAITING_COLUMNS.flatMap((column) => tasks.tasksWithStatus(column)).flatMap(
      ({ project, task }) => {
        const projectId = known.get(project);
        if (!projectId || !enabled.has(project)) return [];
        if (this.opened && !this.loaded.includes(project)) return [];
        const item = factory.itemOfTask(project, task.id);
        if (this.discussion(item)) return [];
        const waits = item?.asked || (item?.note !== undefined && SAVED_WAITING.has(item.note));
        return waits
          ? [{ projectId, specId: task.specId, title: task.name, ...blockerDetails(item) }]
          : [];
      },
    );
  }

  setEnabled(request: SetFactoryEnabled): Promise<Factory> {
    return this.ports.write(request.databaseEpoch, async () => {
      const project = this.ports.project(request);
      const factory = this.factory();
      // A first turn-on saves the settings the page showed, with what GitHub reported.
      const saved = this.shown(project);
      if (saved.revision !== request.revision)
        throw new Error("The Factory changed. Reload and try again.");
      const at = this.ports.now();
      factory.save(
        project,
        { enabled: request.enabled, settings: saved.settings },
        request.revision,
        at,
      );
      // A Pull now does not outlast the Factory being turned off.
      if (!request.enabled) this.pullNowAsked.delete(project);
      // A stopped review's text is dropped with its verdict.
      if (!request.enabled) this.reviewStreams.dropProject(project);
      // Turning the Factory off stops what it is building, reviewing or repairing.
      if (!request.enabled)
        for (const item of factory
          .items(project)
          .filter((entry) => entry.building || entry.stage)) {
          const {
            stage: _stage,
            repairing,
            updating: _updating,
            commenting: _commenting,
            merging: _merging,
            detail: _detail,
            ...rest
          } = item;
          factory.saveItem(
            project,
            // The cancelled workflow's question goes with it.
            {
              ...rest,
              building: false,
              asked: false,
              stoppedAt: undefined,
              guidance: undefined,
              note: "Stopped: the Factory was turned off.",
            },
            at,
          );
          if (item.building || repairing || item.asked) await this.cancel(item);
        }
      this.ports.changed();
      // Tell the task list, so it shows the work that was stopped.
      this.notices.tasks();
      return this.read(project);
    });
  }

  async saveSettings(request: SaveFactorySettings): Promise<Factory> {
    const { provider, modelSettings, verification } = request.settings;
    const verifier = verification.skipIndependentVerification ? undefined : verification.verifier;
    const saved = this.factory().state(this.ports.project(request)).settings;
    if (modelSettings) {
      if (!provider) throw new Error("Choose a provider for model settings.");
      // Validate new choices outside the write lock. Unrelated edits still work offline.
      if (
        provider !== saved.provider ||
        JSON.stringify(modelSettings) !== JSON.stringify(saved.modelSettings)
      )
        await this.modelOptions({ ...request, provider, modelSettings });
    }
    if (
      verifier?.modelSettings &&
      (saved.verification.skipIndependentVerification ||
        JSON.stringify(verifier) !== JSON.stringify(saved.verification.verifier))
    )
      await this.modelOptions({ ...request, ...verifier });
    return this.ports.write(request.databaseEpoch, async () => {
      const project = this.ports.project(request);
      const factory = this.factory();
      const providers = this.builds()?.providers();
      for (const id of [provider, verifier?.provider]) {
        if (id && providers && !providers.some((entry) => entry.id === id))
          throw new Error(`Code60 has no provider named ${id.slice(0, 100)}.`);
      }
      // Refused now rather than at a build's first push, when Git would leave the file out.
      if (
        request.settings.specStorage === "repository" &&
        (await this.builds()?.ignored(project, specFilePath("spec")))
      )
        throw new Error(
          "Git ignores files in .code60/specs in this repository, so specs cannot go in pull requests. Stop ignoring that folder first.",
        );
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
   * that is off and a task a person moved out of Building all stop here.
   */
  async tick(loadedPaths: readonly string[], epoch?: number): Promise<void> {
    this.open(loadedPaths);
    const builds = this.builds();
    if (!builds) return;
    this.checkedAt = this.ports.now();
    if (this.ticking) return;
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
      for (const project of projects.filter((path) => loadedPaths.includes(path)))
        try {
          await this.step(project, builds);
        } catch {
          // The next tick reads the saved state again.
        }
    } finally {
      this.superseded.clear();
      this.ticking = false;
    }
  }

  /**
   * Keeps the open projects the loop was given. A project opened or closed is a change, so the
   * waiting list is read again and a closed project's waiting specs settle their cases.
   */
  private open(loadedPaths: readonly string[]): void {
    const before = this.loaded;
    const first = !this.opened;
    this.loaded = loadedPaths;
    this.opened = true;
    if (
      first ||
      before.length !== loadedPaths.length ||
      loadedPaths.some((path) => !before.includes(path))
    ) {
      this.openings++;
      this.notices.opened();
    }
  }

  /** How many times the open projects changed; part of the waiting list's revision. */
  openedRevision(): number {
    return this.openings;
  }

  private async step(project: string, builds: FactoryBuilds): Promise<void> {
    await this.work(project, builds);
    // Labels come last and on their own: a label that fails never holds up a build or a stage.
    await this.labelStep(project, builds);
  }

  private async work(project: string, builds: FactoryBuilds): Promise<void> {
    for (const item of this.factory().items(project)) {
      if (!item.amendment || item.amendment.phase === "pending") continue;
      await this.ports
        .write(this.epoch, async () => {
          const current = this.factory().itemOfTask(project, item.taskId);
          if (current?.amendment?.id === item.amendment?.id && current)
            await this.applyAmendment(project, current);
        })
        .catch(() => {}); // Keep delivery held. Retry the durable operation on the next tick.
    }
    await this.stampDone(project);
    // Every spec's pull request is read first, so no step acts on one that was merged or closed.
    await this.trackPulls(project, builds);
    const reviewing = this.factory()
      .items(project)
      .filter((entry) => entry.stage && !entry.building && !entry.amendment);
    for (const item of this.factory()
      .items(project)
      .filter((entry) => entry.building && !entry.amendment))
      if (!this.superseded.has(item.taskId)) await this.follow(project, item, builds);
    // Read before this step's changes: a pull request opened now is reviewed at the next step.
    for (const item of reviewing)
      if (!this.superseded.has(item.taskId)) await this.reviewStep(project, item, builds);
    const state = this.factory().state(project);
    if (!state.enabled) return;
    // Up to Builds at once, each until its review ends. A merge and its build need no worktree
    // work.
    if (this.liveBuilds(project) >= state.settings.buildsAtOnce) return;
    await this.startNext(project, builds);
  }

  /**
   * Stamps the time a spec reached Done (REQ-8.1) on every spec in Done that started a build, so
   * the line's summary shows its total time also when a person moved it there: the task's latest
   * move into Done, as the tasks store saved it, or now when none was saved. A later move into
   * Done, after the spec left it, stamps again. The stamp is never taken from the browser.
   */
  private async stampDone(project: string): Promise<void> {
    const at = (time: string | undefined) => Date.parse(time ?? "");
    // A task changes `updatedAt` on every move, so one that has not changed since its stamp needs
    // no look at its moves. The Factory's own Done stamps and moves within the same second.
    const stale = (item: FactoryItem, task: ProjectTask | undefined) =>
      task?.status === "done" &&
      !!item.firstStartedAt &&
      (!item.doneAt || at(task.updatedAt) > at(item.doneAt) + 1000);
    const tasks = new Map(
      this.tasks()
        .projectTasks(project)
        .map((task) => [task.id, task]),
    );
    const now = this.ports.now();
    const stamps = this.factory()
      .items(project)
      .flatMap((item) => {
        if (!stale(item, tasks.get(item.taskId)) || !item.firstStartedAt) return [];
        const entered = this.tasks()
          .stageMoves(project, item.taskId)
          .filter((move) => move.status === "done")
          .at(-1)?.at;
        // A move time that cannot be read, or one before the first build, falls back to now.
        const reached = at(entered) >= at(item.firstStartedAt) ? entered : undefined;
        if (item.doneAt && (!reached || at(reached) <= at(item.doneAt) + 1000)) return [];
        return [{ taskId: item.taskId, seen: item.doneAt, doneAt: reached ?? now }];
      });
    if (!stamps.length) return;
    await this.ports.write(this.epoch, async () => {
      const factory = this.factory();
      for (const { taskId, seen, doneAt } of stamps) {
        const item = factory.itemOfTask(project, taskId);
        // Only while the spec is still in Done and nothing stamped it in between.
        if (!item || item.doneAt !== seen || this.task(project, taskId)?.status !== "done")
          continue;
        factory.saveItem(project, { ...item, doneAt }, this.ports.now());
      }
      this.ports.changed();
    });
  }

  /**
   * The project's specs that take one of its Builds at once: those it builds, reviews or repairs,
   * each with a worktree in use. A spec past them, at its merge or deploy, takes none, also while
   * its workflow waits on a question. The workflow service counts the same ones.
   */
  private holding(project: string): FactoryItem[] {
    return this.factory()
      .items(project)
      .filter((entry) => entry.building || entry.stage === "review" || entry.stage === "repair");
  }

  private liveBuilds(project: string): number {
    return this.holding(project).length;
  }

  /** The workflows of the project's specs that take a place, for the workflow service. */
  private holdingWorkflows(project: string): string[] {
    return this.holding(project).flatMap((entry) => (entry.workflowId ? [entry.workflowId] : []));
  }

  /**
   * Reads the pull request of each spec on GitHub, whatever the spec's stage, until it is merged:
   * at every step while the Factory works on the spec, otherwise every few minutes, and a few per
   * step, longest unread first. The merge step is left out, because it reads its pull request
   * itself right before it asks for anything. Reading sends nothing.
   */
  private async trackPulls(project: string, builds: FactoryBuilds): Promise<void> {
    const tasks = new Map(
      this.tasks()
        .projectTasks(project)
        .map((task) => [task.id, task]),
    );
    const now = Date.parse(this.ports.now());
    const key = (taskId: string) => `${project}\n${taskId}`;
    const readAt = (taskId: string) => this.pullReadAt.get(key(taskId));
    const due = this.factory()
      .items(project)
      .filter((item) => {
        const task = tasks.get(item.taskId);
        if (!task || item.amendment || !item.pull || item.pullState === "merged") return false;
        if (item.stage === "merge" || item.stage === "deploy") return false;
        const working = item.building || item.stage !== undefined || item.asked;
        // A closed pull request is read again only while the Factory still holds its spec.
        if (!working && item.pullState === "closed" && !isFactoryStatus(task.status)) return false;
        const last = readAt(item.taskId);
        return working || last === undefined || now - last >= FACTORY_PULL_IDLE_MINUTES * 60_000;
      })
      .sort((a, b) => (readAt(a.taskId) ?? 0) - (readAt(b.taskId) ?? 0))
      .slice(0, FACTORY_PULL_READS_PER_STEP);
    for (const { taskId, pull } of due) {
      if (!pull) continue;
      this.pullReadAt.set(key(taskId), now);
      let read: FactoryPullRead;
      try {
        read = await builds.pull(project, pull);
      } catch {
        // GitHub could not be read: a later step reads it again.
        continue;
      }
      await this.pullRead(project, taskId, pull, read);
    }
  }

  /**
   * Acts on what GitHub says about a spec's pull request. A merge, by anyone and in any stage of a
   * spec the Factory holds, ends its work on the spec except for the checks of the merge commit:
   * a build or repair in progress is stopped and the spec goes to Deploying. A close
   * ends a review or a repair in Needs attention. A spec a person took out of the Factory's
   * statuses only has the state recorded.
   */
  private async pullRead(
    project: string,
    taskId: string,
    pull: number,
    read: FactoryPullRead,
  ): Promise<void> {
    const item = this.factory().itemOfTask(project, taskId);
    const task = this.task(project, taskId);
    // The spec moved on while GitHub was read: a later step reads it again.
    if (
      !item ||
      !task ||
      item.amendment ||
      this.superseded.has(taskId) ||
      item.pull !== pull ||
      item.stage === "merge" ||
      item.stage === "deploy"
    )
      return;
    const held = isFactoryStatus(task.status) && task.status !== "factory-deploying";
    const at = this.ports.now();
    // Code60 stopped between posting findings and the answer: the comment's outcome is unknown.
    const dropped: Partial<FactoryItem> = item.commenting
      ? {
          sent: [
            ...(item.sent ?? []),
            {
              kind: "comment" as const,
              ...(item.commit ? { commit: item.commit } : {}),
              outcome: "unknown" as const,
              at,
            },
          ].slice(-FACTORY_LIMITS.sent),
        }
      : {};
    const ended: Partial<FactoryItem> = {
      stage: undefined,
      asked: false,
      stoppedAt: undefined,
      guidance: undefined,
      repairing: false,
      commenting: false,
      updating: false,
      merging: false,
      opening: false,
    };
    if (read.state === "merged") {
      // GitHub has not named the merge commit yet: the next read does.
      if (!read.mergeCommit) return;
      if (!held) {
        await this.change(project, taskId, null, {
          building: item.building,
          pullState: "merged",
          mergedAt: at,
        });
        return;
      }
      if (item.building || item.repairing || item.asked) await this.cancel(item);
      await this.change(project, taskId, "factory-deploying", {
        ...ended,
        ...dropped,
        stage: "deploy",
        startedAt: at,
        mergedAt: at,
        mergeCommit: read.mergeCommit,
        pullState: "merged",
        note: `Pull request ${pull} was merged on GitHub. Waiting for the checks of commit ${read.mergeCommit.slice(0, 7)}.`,
      });
      return;
    }
    if (read.state === item.pullState) return;
    const closed = `Pull request ${pull} was closed without a merge.`;
    if (read.state === "closed" && held && item.stage !== undefined) {
      // A review or a repair has nothing left to work on.
      if (item.repairing || item.asked) await this.cancel(item);
      await this.change(project, taskId, "factory-attention", {
        ...ended,
        ...dropped,
        pullState: "closed",
        note: closed,
      });
      return;
    }
    // A build in progress opens a new pull request when its own was closed; a person sees the
    // change on a spec that waits.
    const said = held && !item.building && item.pullState !== undefined;
    await this.change(project, taskId, null, {
      building: item.building,
      pullState: read.state,
      ...(said
        ? { note: read.state === "closed" ? closed : `Pull request ${pull} was reopened.` }
        : {}),
    });
  }

  /**
   * Makes the stage label on each spec's linked issue and on its Factory pull request match the
   * spec's stage (KB-SUB-002): one label from the fixed set, and none of the others; none at all
   * once the spec leaves the Factory's stages. A spec the Factory never staged is left alone. A
   * failure waits longer after each try and gives up on that stage after the last; it never
   * moves the spec or stops its build, and it is recorded with what the Factory sent.
   */
  private async labelStep(project: string, builds: FactoryBuilds): Promise<void> {
    if (!this.factory().state(project).enabled) return;
    const tasks = new Map(
      this.tasks()
        .projectTasks(project)
        .map((task) => [task.id, task]),
    );
    const now = this.ports.now();
    let changed = 0;
    for (const item of this.factory().items(project)) {
      if (changed >= FACTORY_LABELS_PER_STEP) return;
      const task = tasks.get(item.taskId);
      if (!task || (!item.labels && !isFactoryStatus(task.status))) continue;
      const label = factoryStageLabel(task.status);
      const targets = [...new Set([task.issue?.number, item.pull])].filter(
        (number): number is number => number !== undefined,
      );
      const key = [label ?? "none", task.issue?.number ?? "", item.pull ?? ""].join(" ");
      if (item.labels?.applied === key) continue;
      const failed = item.labels?.failed?.key === key ? item.labels.failed : undefined;
      if (
        failed &&
        (failed.tries > FACTORY_LABEL_BACKOFF_MINUTES.length ||
          Date.parse(now) < Date.parse(failed.after))
      )
        continue;
      // A spec with neither an issue nor a pull request only has its stage noted.
      if (targets.length) changed++;
      let problem: { number: number; outcome: "failed" | "unknown" } | undefined;
      for (const number of targets)
        try {
          await builds.label(project, number, label);
        } catch (error) {
          const uncertain = (error as { uncertain?: unknown } | null)?.uncertain === true;
          problem = { number, outcome: uncertain ? "unknown" : "failed" };
          break;
        }
      await this.ports.write(this.epoch, async () => {
        const factory = this.factory();
        const fresh = factory.itemOfTask(project, item.taskId);
        if (!fresh) return;
        const record = (entry: Omit<Sent, "at" | "kind">): Sent[] =>
          [...(fresh.sent ?? []), { kind: "label" as const, ...entry, at: now }].slice(
            -FACTORY_LIMITS.sent,
          );
        const named = label ? { label } : {};
        const tries = (failed?.tries ?? 0) + 1;
        const wait = FACTORY_LABEL_BACKOFF_MINUTES[tries - 1] ?? 0;
        const next: Partial<FactoryItem> = problem
          ? {
              labels: {
                ...(fresh.labels?.applied ? { applied: fresh.labels.applied } : {}),
                failed: {
                  key,
                  tries,
                  after: new Date(Date.parse(now) + wait * 60_000).toISOString(),
                },
              },
              // The first failure of a stage is recorded; the tries after it only when one works.
              ...(failed ? {} : { sent: record({ ...problem, ...named }) }),
            }
          : {
              labels: { applied: key },
              ...(failed ? { sent: record({ outcome: "done", ...named }) } : {}),
            };
        factory.saveItem(project, { ...fresh, ...next }, this.ports.now());
        if (next.sent) this.ports.changed();
      });
    }
  }

  /** Moves a building task on when its workflow ended, and stops a build that may not go on. */
  private async follow(project: string, item: FactoryItem, builds: FactoryBuilds): Promise<void> {
    const task = this.task(project, item.taskId);
    if (task?.status !== "factory-building") {
      // A person moved or deleted the task: that is Stop.
      await this.cancel(item);
      await this.change(project, item.taskId, null, {
        asked: false,
        stoppedAt: undefined,
        guidance: undefined,
        note: "Stopped: the task was moved out of Building.",
      });
      return;
    }
    if (!item.workflowId) return;
    if (await this.asking(project, item, builds)) return;
    const state = await builds.state(item.workflowId);
    if (state === "completed") {
      if (this.superseded.has(item.taskId)) return;
      this.sending.add(item.taskId);
      try {
        await this.deliver(project, item, builds);
      } finally {
        this.sending.delete(item.taskId);
      }
      return;
    }
    // The workflow itself measures its running time against the saved limit and asks for more
    // when it is reached, so time spent waiting for a person counts toward nothing.
    if (await this.waits(project, item, state, WAITING.build)) return;
    const note = STOPPED[state];
    if (note) await this.change(project, item.taskId, "factory-attention", { note });
  }

  /**
   * Keeps a build or repair that is stopped at a question, and says so on its task; the note goes
   * when the workflow runs again. True while the workflow has not ended.
   */
  private async waits(
    project: string,
    item: FactoryItem,
    state: FactoryBuildState,
    waiting: string,
  ): Promise<boolean> {
    if (state === "budget" || state === "paused") {
      const note = state === "budget" ? BUDGET_WAIT : PAUSED;
      if (item.note !== note)
        await this.change(project, item.taskId, null, { building: item.building, note });
      return true;
    }
    if (state !== "waiting" && state !== "running") return false;
    if (state === "running" && (await this.stalled(project, item))) return true;
    const saved =
      item.note !== undefined &&
      (item.note === PERSON_WAIT ||
        item.note === PAUSED ||
        item.note === BUDGET_WAIT ||
        SAVED_WAITING.has(item.note));
    const discussion = this.discussion(item);
    const note =
      state === "waiting"
        ? discussion
          ? discussion === "person" || discussion === "active"
            ? PERSON_WAIT
            : OWNER_WAIT[discussion]
          : waiting
        : saved
          ? undefined
          : item.note;
    // The task keeps its column and the item its build: only the note changes.
    if (note !== item.note)
      await this.change(project, item.taskId, null, { building: item.building, note });
    return true;
  }

  /**
   * Stops a build or repair that says it is running and cannot be (`STALLED`), and moves its spec
   * to Needs attention. True when it did. A build that waits on a question is not one of these:
   * its question is shown and Relay is told of it.
   */
  private async stalled(project: string, item: FactoryItem): Promise<boolean> {
    const builds = this.builds();
    if (!item.workflowId || !builds?.health) return false;
    const health = await builds.health(item.workflowId).catch(() => undefined);
    if (!health) return false;
    const quietMinutes = (Date.parse(this.ports.now()) - Date.parse(health.quietSince)) / 60_000;
    const limit = health.outOfSync
      ? STALLED.lostMinutes
      : this.factory().state(project).settings.maxMinutes + STALLED.marginMinutes;
    if (!(quietMinutes >= limit)) return false;
    await this.cancel(item);
    await this.attention(project, item.taskId, health.outOfSync ? STALLED.lost : STALLED.quiet);
    return true;
  }

  /**
   * Sends a finished build out, one change per step: first the push, then the pull request. The
   * step before it checked that the Factory is on and the task is still in Building, so a person
   * can stop between the two. Each change is recorded on the task, and the
   * branch, the base and the commit come from saved state alone.
   */
  private async deliver(project: string, item: FactoryItem, builds: FactoryBuilds): Promise<void> {
    const branch = buildBranch(item);
    const at = this.ports.now();
    const sent = (entry: Omit<Sent, "at">): Sent[] =>
      [...(item.sent ?? []), { ...entry, at }].slice(-FACTORY_LIMITS.sent);
    if (!item.commit) {
      // Nothing leaves Code60 until In review's gate lets the spec in.
      if (!(await this.gate(project, item, "factory-review", "Built."))) return;
      const specFile = await this.specFileFor(project, item, builds);
      let commit: string;
      try {
        commit = await builds.push({
          repository: project,
          workflowId: item.workflowId ?? "",
          branch,
          target: branch,
          message: (this.specOf(project, item.specId)?.title || branch).slice(0, 200),
          ...(specFile ? { specFile } : {}),
        });
      } catch (error) {
        await this.attention(
          project,
          item.taskId,
          `Built on ${branch}, but not pushed. ${message(error)}`,
          { sent: sent({ kind: "push", outcome: "failed" }), ...detailOf(error) },
        );
        return;
      }
      await this.change(project, item.taskId, "factory-building", {
        commit,
        specFileCommit: specFile ? commit : undefined,
        sent: sent({ kind: "push", commit, outcome: "done" }),
        note: `Pushed ${branch}.`,
      });
      return;
    }
    const commit = item.commit;
    if (item.opening) {
      // Code60 stopped between asking and the answer. It never asks twice.
      await this.attention(
        project,
        item.taskId,
        `Code60 stopped while it opened the pull request for ${branch}, so there may or may not be one. Look on GitHub.`,
        { opening: false, sent: sent({ kind: "pull-request", commit, outcome: "unknown" }) },
      );
      return;
    }
    const spec = this.specOf(project, item.specId, item.builtRevision);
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
        stage: "review",
        buildWorkflowId: item.workflowId,
        headBranch: branch,
        pull: answer.number,
        repository: answer.repository.slice(0, 150),
        pullState: "open",
        sent: sent({ kind: "pull-request", commit, outcome: "done", number: answer.number }),
        note: `Pull request ${answer.number} is open in ${answer.repository}.`.slice(
          0,
          FACTORY_LIMITS.note,
        ),
      });
      return;
    }
    await this.attention(
      project,
      item.taskId,
      answer.outcome === "unknown"
        ? `GitHub did not answer when Code60 opened the pull request for ${branch}, so there may or may not be one. Look on GitHub.`
        : `Pushed ${branch}, but the pull request was not opened. ${answer.reason}`,
      { opening: false, sent: sent({ kind: "pull-request", commit, outcome: answer.outcome }) },
    );
  }

  /**
   * A step of the Factory's work on a task stopped. The task's workflow decides first: its
   * coordinator, or its own rule, has the step taken again, or the workflow waits with a question
   * for a person and the task keeps its column until they answer. Only when the workflow cannot
   * decide, or nothing is held to go on with, does the task go to Needs attention with the reason.
   */
  private async attention(
    project: string,
    taskId: string,
    note: string,
    patch: Partial<FactoryItem> = {},
    offer?: FactoryStopOffer,
  ): Promise<void> {
    const ended: Partial<FactoryItem> = {
      stage: undefined,
      repairing: false,
      commenting: false,
      merging: false,
      // A person's guidance goes only with the repair they chose.
      guidance: undefined,
      ...patch,
      note: note.slice(0, FACTORY_LIMITS.note),
    };
    const item = this.factory().itemOfTask(project, taskId);
    const stage = item && stoppedAt(item);
    const builds = this.builds();
    const held: FactoryItem | undefined = item && stage && { ...item, ...ended, stoppedAt: stage };
    const next = held?.workflowId && builds ? await this.continuation(project, held) : undefined;
    const decided =
      next && held?.workflowId && builds
        ? await builds.stopped(
            held.workflowId,
            STEP_NAMES[held.stoppedAt ?? "build"],
            note,
            offer ?? this.offer(project, held),
          )
        : "unavailable";
    if (!next || !held || decided === "unavailable") {
      await this.change(project, taskId, "factory-attention", ended);
      return;
    }
    if (decided === "asked") {
      // The step is set up to be taken again, but nothing takes it while the workflow waits. It
      // keeps where it stopped and its reviews allowed until the person's choice (`asking`).
      const { extraReviews: _more, ...prepared } = next.patch;
      await this.change(project, taskId, next.status, {
        ...ended,
        ...prepared,
        stoppedAt: held.stoppedAt,
        asked: true,
        note: `Waiting for an answer on the workflow. ${note}`.slice(0, FACTORY_LIMITS.note),
      });
      return;
    }
    await this.change(project, taskId, next.status, {
      ...ended,
      ...next.patch,
      note: `${next.note} Before: ${note}`.slice(0, FACTORY_LIMITS.note),
    });
  }

  /**
   * What the question about a step `item` stopped at offers the person: at the review limit with
   * findings held, repair them with as many reviews again, leave the pull request or go back to
   * Ready (REQ-1.2); at any other step, take it again, leave it or go back to Ready (REQ-1.3).
   */
  private offer(project: string, item: FactoryItem): FactoryStopOffer {
    const limit = this.factory().state(project).settings.maxReviews;
    const { findings } = item;
    if (
      limit !== null &&
      item.stoppedAt === "review" &&
      findings !== undefined &&
      (item.reviews ?? 0) >= limit + (item.extraReviews ?? 0)
    )
      return {
        choices: [
          { id: "repair", label: STOP_CHOICES.repair(limit) },
          { id: "leave", label: STOP_CHOICES.leavePull },
          { id: "ready", label: STOP_CHOICES.ready },
        ],
        findings,
      };
    return {
      choices: [
        { id: "again", label: STOP_CHOICES.again },
        { id: "leave", label: STOP_CHOICES.leave },
        { id: "ready", label: STOP_CHOICES.ready },
      ],
    };
  }

  /**
   * What the Work Owner may do with a commit whose checks failed: run them again, repair the change
   * (or, once it is merged, end the spec because the failure is not its own), or as at any stop.
   */
  private checkOffer(merged: boolean): FactoryStopOffer {
    const other = merged ? "finish" : "fix";
    return {
      choices: [
        { id: "rerun", label: STOP_CHOICES.rerun },
        { id: other, label: STOP_CHOICES[other] },
        { id: "again", label: STOP_CHOICES.again },
        { id: "leave", label: STOP_CHOICES.leave },
        { id: "ready", label: STOP_CHOICES.ready },
      ],
    };
  }

  /** The names of the failed checks of `commit`, as a sentence; empty when GitHub names none. */
  private async failedChecks(
    project: string,
    commit: string,
    builds: FactoryBuilds,
  ): Promise<string> {
    const read = await builds.checks(project, commit).catch(() => undefined);
    return failedRuns(read?.runs ?? []);
  }

  /**
   * Lets the build's Work Owner rule on what a review asked for: accept the findings and go on to
   * the merge of exactly the reviewed commit, or have them repaired. Without its decision they are
   * repaired, so a review never waits for an owner that cannot be reached.
   */
  private async rule(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
    record: Partial<FactoryItem>,
  ): Promise<void> {
    const { taskId, workflowId, commit, findings } = item;
    const note = `Review ${item.reviews ?? 1} of commit ${commit?.slice(0, 7) ?? ""} asked for changes.`;
    const decided =
      workflowId && findings
        ? await builds.stopped(workflowId, STEP_NAMES.review, note, {
            choices: [
              { id: "fix", label: STOP_CHOICES.fix },
              { id: "accept", label: STOP_CHOICES.accept },
              { id: "leave", label: STOP_CHOICES.leavePull },
              { id: "ready", label: STOP_CHOICES.ready },
            ],
            findings,
            fallback: "fix",
          })
        : "unavailable";
    await this.change(
      project,
      taskId,
      "factory-review",
      decided === "asked"
        ? {
            ...record,
            stage: "review",
            asked: true,
            stoppedAt: "review",
            note: `${note} The Work Owner decides whether they are repaired.`,
          }
        : { ...record, stage: "repair" },
    );
  }

  /**
   * Does one of the choices that name their own next step: accept, fix, rerun or finish. False for
   * any other answer, or when the spec no longer holds what the choice needs.
   */
  private async chosen(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
    stopped: NonNullable<FactoryItem["stoppedAt"]>,
    answer: FactoryStopAnswer | undefined,
  ): Promise<boolean> {
    const at = this.ports.now();
    const pull = openPull(item);
    const reason = answer?.note?.trim().slice(0, FACTORY_LIMITS.note) || undefined;
    const why = reason ? ` ${reason}` : "";
    const go = async (status: ProjectTaskStatus, patch: Partial<FactoryItem>, note: string) => {
      await this.change(
        project,
        item.taskId,
        status,
        {
          asked: false,
          stoppedAt: undefined,
          startedAt: at,
          ...patch,
          note: note.slice(0, FACTORY_LIMITS.note),
        },
        (fresh) => fresh.asked === true,
      );
      return true;
    };
    const accepted = (commit: string) => ({ commit, ...(reason ? { reason } : {}) });
    const { commit, approvedCommit, mergeCommit } = item;
    switch (answer?.choice) {
      case "accept":
        if (stopped !== "review" || !pull || !commit) return false;
        return go(
          "factory-review",
          {
            stage: "merge",
            approvedCommit: commit,
            accepted: accepted(commit),
            findings: undefined,
          },
          `Chosen: accept the findings on commit ${commit.slice(0, 7)}.${why}`,
        );
      case "fix":
        if (stopped === "review" && pull && item.findings)
          return go(
            "factory-review",
            { stage: "repair", guidance: reason },
            `Chosen: repair the findings.${why}`,
          );
        if (stopped !== "merge" || !pull || !approvedCommit) return false;
        return go(
          "factory-review",
          {
            stage: "repair",
            findings:
              `Checks failed on GitHub for commit ${approvedCommit}. ${await this.failedChecks(project, approvedCommit, builds)}`.trim(),
            guidance: reason,
            approvedCommit: undefined,
            accepted: undefined,
            // The reviewer reads the repaired commit, on top of the reviews a person allowed.
            extraReviews: (item.extraReviews ?? 0) + 1,
          },
          `Chosen: repair the failed checks.${why}`,
        );
      case "rerun": {
        const head = stopped === "deploy" ? mergeCommit : approvedCommit;
        if ((stopped !== "deploy" && stopped !== "merge") || !head || !item.pull) return false;
        const outcome = await builds.rerun(project, { number: item.pull, head });
        const times = item.rerun?.commit === head ? item.rerun.times : 0;
        const failed = outcome.outcome === "failed" ? outcome.reason : undefined;
        return go(
          stopped === "deploy" ? "factory-deploying" : "factory-review",
          {
            stage: stopped,
            rerun: {
              commit: head,
              at,
              times: failed ? times : times + 1,
              ...(failed ? { failed: failed.slice(0, FACTORY_LIMITS.note) } : {}),
            },
          },
          failed
            ? `The checks of commit ${head.slice(0, 7)} were not run again. ${failed}`
            : `Chosen: run the failed checks of commit ${head.slice(0, 7)} again.${why}`,
        );
      }
      case "finish":
        if (stopped !== "deploy" || !mergeCommit) return false;
        return go(
          "factory-deploying",
          { stage: "deploy", accepted: accepted(mergeCommit) },
          `Chosen: accept the failed checks of commit ${mergeCommit.slice(0, 7)}.${why}`,
        );
      default:
        return false;
    }
  }

  /**
   * For a task whose workflow was asked about a stopped step: true while nothing may be done yet.
   * Once the person answered, the step is taken at the next check; a workflow that was stopped
   * instead sends the task to Needs attention.
   */
  private async asking(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
  ): Promise<boolean> {
    if (!item.asked) return false;
    const state = item.workflowId ? await builds.state(item.workflowId) : "missing";
    if (state === "waiting") return true;
    if (state === "completed") await this.answered(project, item, builds);
    else
      await this.change(project, item.taskId, "factory-attention", {
        asked: false,
        stage: undefined,
        repairing: false,
        note: "The workflow was stopped while it waited for your answer.",
      });
    return true;
  }

  /**
   * Does what the person chose for the step their build's workflow asked about (REQ-1.4): take
   * it again (the repair first where findings are held, with their note as its guidance), leave
   * it in Needs attention with the pull request open, or move the spec back to Ready. An answer
   * without a choice takes the step again. The note says which choice was taken (REQ-3.3).
   */
  private async answered(project: string, item: FactoryItem, builds: FactoryBuilds): Promise<void> {
    const read = item.workflowId ? await builds.answer?.(item.workflowId) : undefined;
    // An answer that cannot be read now is read again at the next check, never guessed.
    if (read === "unreadable") return;
    const answer = read;
    // A person may have moved the spec while the answer was read: only one still waiting moves.
    const waiting = (fresh: FactoryItem) => fresh.asked === true;
    const stopped = item.stoppedAt ?? stoppedAt(item) ?? "build";
    const step = STEP_NAMES[stopped];
    const atReview = stopped === "review";
    if (answer?.choice === "ready") {
      await this.ports.write(this.epoch, async () => {
        // Only a spec the Factory still waits on for this answer moves; a person may have moved it.
        const task = this.task(project, item.taskId);
        const fresh = this.factory().itemOfTask(project, item.taskId);
        if (!task || !isFactoryStatus(task.status) || !fresh?.asked) return;
        await this.release(
          project,
          task.id,
          "You chose: Move back to Ready. The Factory stopped its work on this spec.",
        );
        const spec = this.specOf(project, item.specId, item.builtRevision);
        this.tasks().placeProjectTask(
          project,
          {
            id: task.id,
            revision: task.revision,
            status: spec && approved(spec) ? "ready" : "spec",
            index: 0,
          },
          this.ports.now(),
        );
        this.notices.tasks();
      });
      return;
    }
    if (answer?.choice === "leave") {
      await this.change(
        project,
        item.taskId,
        "factory-attention",
        {
          stage: undefined,
          repairing: false,
          commenting: false,
          merging: false,
          asked: false,
          stoppedAt: stopped,
          note: atReview
            ? "You chose to handle the pull request yourself. It stays open; Continue lets the Factory go on."
            : `You chose to handle the ${step} yourself. Continue lets the Factory take it again.`,
        },
        waiting,
      );
      return;
    }
    if (await this.chosen(project, item, builds, stopped, answer)) return;
    const next = await this.continuation(project, { ...item, stoppedAt: stopped });
    if (!next) {
      await this.change(
        project,
        item.taskId,
        "factory-attention",
        {
          stage: undefined,
          repairing: false,
          asked: false,
          stoppedAt: stopped,
          note: "You answered, but there is nothing left to go on with. Move the spec back to Ready and queue it again.",
        },
        waiting,
      );
      return;
    }
    const repairs = next.patch.stage === "repair" && !item.updating;
    const guidance = repairs ? answer?.note?.trim().slice(0, FACTORY_LIMITS.note) : undefined;
    const more = (next.patch.extraReviews ?? 0) - (item.extraReviews ?? 0);
    const note =
      answer?.choice === "repair"
        ? `You chose: repair the findings${more > 0 ? ` and allow ${plural(more, "more review")}` : ""}. The repair starts now.`
        : answer?.choice === "again"
          ? repairs
            ? `You chose: take the ${step} again. The repair of the findings starts first.`
            : `You chose: take the ${step} again. It is taken now.`
          : "You answered: the step is taken again.";
    await this.change(
      project,
      item.taskId,
      next.status,
      {
        ...next.patch,
        asked: false,
        stoppedAt: undefined,
        guidance: guidance || undefined,
        note,
      },
      waiting,
    );
  }

  /**
   * One step for a task whose pull request is open: a review, the start of a repair, or the
   * push of a finished repair. Moving the task out of In review is Stop.
   */
  private async reviewStep(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
  ): Promise<void> {
    const column = item.stage === "deploy" ? "factory-deploying" : "factory-review";
    if (this.task(project, item.taskId)?.status !== column) {
      if (item.repairing || item.asked) await this.cancel(item);
      await this.change(project, item.taskId, null, {
        stage: undefined,
        asked: false,
        stoppedAt: undefined,
        guidance: undefined,
        repairing: false,
        updating: false,
        commenting: false,
        merging: false,
        note: `Stopped: the task was moved out of ${item.stage === "deploy" ? "Deploying" : "In review"}.`,
      });
      return;
    }
    if (!this.factory().state(project).enabled) return;
    if (await this.asking(project, item, builds)) return;
    if (item.stage === "merge") await this.merge(project, item, builds);
    else if (item.stage === "deploy") await this.followBuild(project, item, builds);
    else if (item.stage === "review") await this.review(project, item, builds);
    else {
      if (this.superseded.has(item.taskId)) return;
      this.sending.add(item.taskId);
      try {
        if (item.repairing) await this.followRepair(project, item, builds);
        else await this.startRepair(project, item, builds);
      } finally {
        this.sending.delete(item.taskId);
      }
    }
  }

  /**
   * Has the reviewer read the pushed commit against the build's starting point. Only that
   * reviewer's answer for exactly that commit counts: a change Code60 could not read
   * whole, a changed branch and an unreadable answer all end in Needs attention, never approval.
   */
  private async review(project: string, item: FactoryItem, builds: FactoryBuilds): Promise<void> {
    const { taskId, commit } = item;
    const at = this.ports.now();
    const settings = this.factory().state(project).settings;
    const done = item.reviews ?? 0;
    const sent = (entry: Omit<Sent, "at">): Sent[] =>
      [...(item.sent ?? []), { ...entry, at }].slice(-FACTORY_LIMITS.sent);
    if (item.commenting) {
      // Code60 stopped between posting the findings and the answer. It never posts twice.
      await this.rule(project, item, builds, {
        commenting: false,
        sent: sent({ kind: "comment", ...(commit ? { commit } : {}), outcome: "unknown" }),
      });
      return;
    }
    if (settings.maxReviews !== null && done >= settings.maxReviews + (item.extraReviews ?? 0)) {
      await this.attention(
        project,
        taskId,
        `The reviewer still asked for changes after ${plural(done, "review")}, which is the limit.`,
      );
      return;
    }
    const spec = this.specOf(project, item.specId, item.builtRevision);
    if (!spec || !commit || !item.workflowId) {
      await this.attention(project, taskId, "The spec or the build of this task is gone.");
      return;
    }
    const status = await builds.state(item.workflowId);
    if (status === "budget" || status === "paused") {
      await this.waits(project, item, status, WAITING.repair);
      return;
    }
    if (status === "cancelled") {
      await this.change(project, taskId, "factory-attention", {
        note: "Review stopped by request.",
      });
      return;
    }
    let review: FactoryReview;
    const stream = this.reviewStreams.open(project, taskId, this.epoch);
    try {
      // The spec's file is left out only at a commit where the Factory wrote it itself: the
      // reviewer already has the spec, and the file is Code60's text, not the build's (KB-SUB-002).
      const own = item.specFileCommit !== undefined && item.specFileCommit === commit;
      const diff = await builds.diff(
        item.workflowId,
        item.buildWorkflowId ?? item.workflowId,
        // After a base update: against the base branch as merged, not where the build started.
        ...(item.baseCommit || own ? [item.baseCommit] : []),
        ...(own ? [[specFilePath(item.specId)]] : []),
      );
      if (diff.head !== commit)
        throw new Error("The branch changed after it was pushed, so it was not reviewed.");
      review = await builds.review(
        {
          title: spec.title,
          intent: spec.intent,
          requirements: [outcomeRequirements(spec)],
          notes: settings.reviewNotes,
          diff: diff.text,
        },
        stream.append,
        item.workflowId,
        commit,
      );
    } catch (error) {
      if ((await builds.state(item.workflowId)) === "budget") {
        await this.waits(project, item, "budget", WAITING.repair);
        return;
      }
      await this.attention(project, taskId, `The review did not finish. ${message(error)}`);
      return;
    } finally {
      stream.close();
    }
    // A person may have stopped the Factory while the reviewer read.
    const now = this.factory().itemOfTask(project, taskId);
    if (
      !this.factory().state(project).enabled ||
      !this.loaded.includes(project) ||
      this.task(project, taskId)?.status !== "factory-review" ||
      now?.stage !== "review" ||
      now.amendment ||
      now.builtRevision !== item.builtRevision ||
      this.superseded.has(taskId) ||
      now.commit !== commit
    )
      return;
    const reviews = done + 1;
    const short = commit.slice(0, 7);
    if (review.decision === "blocked") {
      await this.attention(
        project,
        taskId,
        `The review did not finish. ${review.summary}`.slice(0, FACTORY_LIMITS.note),
      );
      return;
    }
    if (review.decision === "approve") {
      await this.change(project, taskId, "factory-review", {
        stage: "merge",
        startedAt: this.ports.now(),
        reviews,
        approvedCommit: commit,
        accepted: undefined,
        findings: undefined,
        note: `The reviewer approved commit ${short}. ${review.summary}`.slice(
          0,
          FACTORY_LIMITS.note,
        ),
      });
      return;
    }
    const findings = [
      review.summary,
      review.findings
        .map((finding) => `- ${finding.file ? `${finding.file}: ` : ""}${finding.problem}`)
        .join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, FACTORY_LIMITS.findingsText);
    // Saved before GitHub is asked, so a restart in between does not post again.
    await this.change(project, taskId, "factory-review", {
      reviews,
      findings,
      commenting: true,
      approvedCommit: undefined,
      note: `Review ${reviews} of commit ${short} asked for changes.`,
    });
    const outcome = item.pull
      ? await builds.comment(
          project,
          item.pull,
          `Code60's Factory reviewer read commit ${short} and asked for changes (review ${reviews}).\n\n${findings}`,
        )
      : "failed";
    const record = { commenting: false, sent: sent({ kind: "comment", commit, outcome }) };
    // The comment is for people; the work goes on whether or not it arrived.
    if (settings.maxReviews !== null && reviews >= settings.maxReviews + (item.extraReviews ?? 0))
      await this.attention(
        project,
        taskId,
        `The reviewer still asked for changes after ${plural(reviews, "review")}, which is the limit.`,
        record,
        // Only here, where these findings are about the commit the pull request holds now.
        {
          choices: [
            { id: "repair", label: STOP_CHOICES.repair(settings.maxReviews) },
            { id: "accept", label: STOP_CHOICES.accept },
            { id: "leave", label: STOP_CHOICES.leavePull },
            { id: "ready", label: STOP_CHOICES.ready },
          ],
          findings,
        },
      );
    else await this.rule(project, { ...item, reviews, findings }, builds, record);
  }

  /** Starts one workflow that fixes what the last review found, on a branch from the last commit. */
  private async startRepair(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
  ): Promise<void> {
    const { taskId } = item;
    const settings = this.factory().state(project).settings;
    const spec = this.specOf(project, item.specId, item.builtRevision);
    if (!spec || !item.findings || !item.headBranch || !item.builtRevision) {
      await this.attention(project, taskId, "The spec or the review of this task is gone.");
      return;
    }
    // After a base update the repair resolves what that merge left, not a review's findings.
    const round = item.updating ? (item.updates ?? 1) : (item.reviews ?? 1);
    const { workflowId } = item;
    if (!workflowId) {
      await this.attention(project, taskId, "The record of this task's build is missing.");
      return;
    }
    const repair = item.updating
      ? renderFactoryBaseUpdate(settings.baseBranch, item.findings.split("\n"))
      : renderFactoryRepair(item.findings, item.guidance);
    // Saved before the repair starts, so a restart in between finds the claim.
    await this.change(project, taskId, "factory-review", {
      repairing: true,
      startedAt: this.ports.now(),
    });
    try {
      // The repair is more work for the run that built the task: same checkout, same coordinator.
      const outcome = await builds.repair({
        workflowId,
        tasks: [
          {
            ...repair,
            name: `${repair.name} ${round}`.slice(0, 200),
            checks: settings.checkCommand ? [settings.checkCommand] : [],
          },
        ],
        concurrent: settings.buildsAtOnce,
        holding: this.holdingWorkflows(project),
      });
      // A person's guidance goes with this repair only, so it is kept until the repair started.
      if (outcome !== "started")
        await this.change(project, taskId, "factory-review", {
          repairing: false,
          note:
            outcome === "capacity"
              ? FACTORY_WAITING_FOR_SLOT
              : "Repair queued. Code60 will retry when it can confirm the worktree is free.",
        });
      else await this.change(project, taskId, null, { guidance: undefined, note: undefined });
    } catch (error) {
      // A repair that runs despite the error is followed, not flagged; an unreadable state
      // counts as not running.
      const running = await builds.state(workflowId).then(
        (state) => state === "running",
        () => false,
      );
      if (running)
        await this.change(project, taskId, "factory-review", {
          repairing: true,
          guidance: undefined,
          note: `Repair running; its record could not be saved: ${message(error)}`.slice(
            0,
            FACTORY_LIMITS.note,
          ),
        });
      else await this.attention(project, taskId, `The repair could not start. ${message(error)}`);
    }
  }

  /** Pushes a finished repair to the task's branch and sends it back to the reviewer. */
  private async followRepair(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
  ): Promise<void> {
    const { taskId, workflowId } = item;
    if (!workflowId) return;
    const settings = this.factory().state(project).settings;
    const state = await builds.state(workflowId);
    const at = this.ports.now();
    if (state !== "completed") {
      if (await this.waits(project, item, state, WAITING.repair)) return;
      const note = REPAIR_STOPPED[state];
      if (note) await this.attention(project, taskId, note);
      return;
    }
    const sent = (entry: Omit<Sent, "at">): Sent[] =>
      [...(item.sent ?? []), { ...entry, at }].slice(-FACTORY_LIMITS.sent);
    // A repair is part of the build's own run and branch. One started before that was so is a
    // workflow of its own, on a branch named after it.
    const own = item.buildWorkflowId !== undefined && item.buildWorkflowId !== workflowId;
    const branch = own ? `${FACTORY_BRANCH_PREFIX}${workflowId}` : buildBranch(item);
    const specFile = await this.specFileFor(project, item, builds);
    let commit: string;
    try {
      commit = await builds.push({
        repository: project,
        workflowId,
        branch,
        target: buildBranch(item),
        message: item.updating
          ? "Merge the base branch"
          : `Repair after review ${item.reviews ?? 1}`,
        ...(specFile ? { specFile } : {}),
      });
    } catch (error) {
      await this.attention(
        project,
        taskId,
        `${item.updating ? "The merge with the base branch" : "The repair"} was not pushed. ${message(error)}`,
        { sent: sent({ kind: "push", outcome: "failed" }), ...detailOf(error) },
      );
      return;
    }
    if (commit === item.commit && !item.amendedReview) {
      await this.attention(project, taskId, "The repair changed nothing.");
      return;
    }
    await this.change(project, taskId, "factory-review", {
      repairing: false,
      amendedReview: undefined,
      stage: "review",
      commit,
      specFileCommit: specFile ? commit : undefined,
      headBranch: branch,
      sent: sent({ kind: "push", commit, outcome: "done" }),
      ...(item.updating
        ? {
            updating: false,
            findings: undefined,
            note: `Pushed the merge with ${settings.baseBranch.slice(0, 100)}. Waiting for the reviewer.`,
          }
        : { note: `Pushed repair ${item.reviews ?? 1}. Waiting for the reviewer.` }),
    });
  }

  /**
   * Brings the branch of an approved pull request up to its base branch, when GitHub says the two
   * no longer merge (KB-SUB-002). The base branch is read from GitHub and merged into the build's
   * branch on this computer. A clean merge is pushed at the next step; files Git could not
   * combine become a repair in the build's own workflow first. Either way the reviewer reads the
   * new commit before anything is merged.
   */
  private async updateBase(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
    read: Awaited<ReturnType<FactoryBuilds["pull"]>>,
  ): Promise<void> {
    const { taskId, pull, workflowId } = item;
    const base = this.factory().state(project).settings.baseBranch;
    const name = base.slice(0, 100);
    const done = item.updates ?? 0;
    const clean = item.cleanUpdates ?? 0;
    const why = read.mergeable === "conflict" ? "conflicts with" : "is behind";

    if (!workflowId) {
      await this.attention(project, taskId, "The record of this task's build is missing.");
      return;
    }
    if (read.base !== base) {
      await this.attention(
        project,
        taskId,
        `Pull request ${pull} merges into ${read.base.slice(0, 100)}, but the Factory's base branch is ${name}. Change one of them.`,
      );
      return;
    }
    // Saved first, so a restart in between finds the claim and takes the step again.
    await this.change(project, taskId, "factory-review", {
      updating: true,
      merging: false,
      mergeAsked: false,
      note: `Pull request ${pull} ${why} ${name}. Merging ${name} into its branch.`,
    });
    let updated: Awaited<ReturnType<FactoryBuilds["update"]>>;
    try {
      if (this.superseded.has(taskId)) return;
      this.sending.add(taskId);
      const specFile = await this.specFileFor(project, item, builds);
      updated = await builds.update({
        repository: project,
        workflowId,
        base,
        ...(specFile ? { specFile } : {}),
      });
    } catch (error) {
      await this.attention(
        project,
        taskId,
        `The branch of pull request ${pull} was not brought up to ${name}. ${message(error)}`,
        { updating: false, ...detailOf(error) },
      );
      return;
    } finally {
      this.sending.delete(taskId);
    }
    // A person may have stopped the Factory while Git worked.
    const now = this.factory().itemOfTask(project, taskId);
    if (
      !this.factory().state(project).enabled ||
      !this.loaded.includes(project) ||
      this.task(project, taskId)?.status !== "factory-review" ||
      now?.stage !== "merge" ||
      !now.updating
    )
      return;
    const files = updated.conflicts.slice(0, FACTORY_LIMITS.conflictFiles);
    const findings = files.join("\n").slice(0, FACTORY_LIMITS.findingsText);
    await this.change(project, taskId, "factory-review", {
      stage: "repair",
      // A clean merge has nothing to repair: the next step pushes it.
      repairing: findings === "",
      findings: findings || undefined,
      baseCommit: updated.base,
      ...(findings === "" ? { cleanUpdates: clean + 1 } : { updates: done + 1 }),
      // The reviewer reads the new commit, on top of the reviews a person allowed.
      extraReviews: (item.extraReviews ?? 0) + 1,
      approvedCommit: undefined,
      startedAt: this.ports.now(),
      note:
        findings === ""
          ? `Merged ${name} into the branch of pull request ${pull}. Pushing it for another review.`
          : `Merging ${name} into the branch of pull request ${pull} left conflicts in ${plural(updated.conflicts.length, "file")}. A repair resolves them.`,
    });
  }

  /** Whether checks of `commit` were just started again, so GitHub may still show the old result. */
  private settling({ rerun }: FactoryItem, commit: string): boolean {
    return (
      rerun?.commit === commit &&
      !rerun.failed &&
      Date.parse(this.ports.now()) - Date.parse(rerun.at) < RERUN_SETTLE_MS
    );
  }

  /** Which checks of `commit` failed and what running them again did, to decide on. */
  private async checkDetail(
    project: string,
    { rerun }: FactoryItem,
    commit: string,
    builds: FactoryBuilds,
    runs?: readonly FactoryCheckRun[],
  ): Promise<string> {
    const names = runs ? failedRuns(runs) : await this.failedChecks(project, commit, builds);
    const again = rerun?.commit === commit ? rerun : undefined;
    return [
      names,
      again?.times ? `Run again ${plural(again.times, "time")} already.` : "",
      again?.failed ? `The last request to run them again failed: ${again.failed}` : "",
    ]
      .filter(Boolean)
      .map((part) => ` ${part}`)
      .join("");
  }

  /**
   * Someone pushed to the pull request after its commit was approved: the build's branch takes that
   * commit, and the reviewer reads it before anything is merged.
   */
  private async takeHead(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
    base: string,
  ): Promise<void> {
    const { taskId, pull, workflowId, approvedCommit } = item;
    if (!workflowId) {
      await this.attention(project, taskId, "The record of this task's build is missing.");
      return;
    }
    if (this.superseded.has(taskId)) return;
    this.sending.add(taskId);
    let taken: Awaited<ReturnType<FactoryBuilds["takeHead"]>>;
    try {
      taken = await builds.takeHead({
        repository: project,
        workflowId,
        base,
        branch: buildBranch(item),
      });
    } catch (error) {
      await this.attention(
        project,
        taskId,
        `Pull request ${pull} changed after commit ${approvedCommit?.slice(0, 7)} was approved, and the new commit could not be read for a review. ${message(error)}`,
        detailOf(error),
      );
      return;
    } finally {
      this.sending.delete(taskId);
    }
    // GitHub's answer was behind its own branch: the approved commit is still the newest.
    if (taken.commit === approvedCommit) return;
    // A person may have stopped the Factory while Git worked.
    const now = this.factory().itemOfTask(project, taskId);
    if (
      !this.factory().state(project).enabled ||
      !this.loaded.includes(project) ||
      this.task(project, taskId)?.status !== "factory-review" ||
      now?.stage !== "merge" ||
      now.approvedCommit !== approvedCommit
    )
      return;
    await this.change(project, taskId, "factory-review", {
      stage: "review",
      commit: taken.commit,
      baseCommit: taken.base,
      specFileCommit: undefined,
      approvedCommit: undefined,
      accepted: undefined,
      // The reviewer reads the new commit, on top of the reviews a person allowed.
      extraReviews: (item.extraReviews ?? 0) + 1,
      startedAt: this.ports.now(),
      note: `Pull request ${pull} changed after it was approved. The reviewer reads commit ${taken.commit.slice(0, 7)} next.`,
    });
  }

  /**
   * One step toward the merge of an approved pull request. The Factory merges only
   * when its setting says so, the pull request is still at the commit the reviewer approved, no
   * protected path changed (KB-SUB-002) and every check the base branch requires on that commit
   * passed; a failed check that is not required is named in the note. It asks GitHub at
   * most once, and whatever it cannot tell ends in Needs attention. A merge a person makes is
   * followed in the same way.
   */
  private async merge(project: string, item: FactoryItem, builds: FactoryBuilds): Promise<void> {
    const { taskId, pull, approvedCommit } = item;
    const at = this.ports.now();
    const settings = this.factory().state(project).settings;
    const sent = (entry: Omit<Sent, "at">): Sent[] =>
      [...(item.sent ?? []), { ...entry, at }].slice(-FACTORY_LIMITS.sent);
    if (!pull || !approvedCommit) {
      await this.attention(project, taskId, "The pull request or its review is gone.");
      return;
    }
    const record = { kind: "merge", commit: approvedCommit, number: pull } as const;
    if (item.merging) {
      // Code60 stopped between asking and the answer. It never asks twice.
      await this.attention(
        project,
        taskId,
        `Code60 stopped while it merged pull request ${pull}, so it may or may not be merged. Look on GitHub.`,
        { sent: sent({ ...record, outcome: "unknown" }) },
      );
      return;
    }
    const wait = (note: string) =>
      note === item.note
        ? Promise.resolve()
        : this.change(project, taskId, "factory-review", { note });
    let state: Awaited<ReturnType<FactoryBuilds["pull"]>>;
    try {
      state = await builds.pull(project, pull);
    } catch (error) {
      await wait(
        `Waiting: GitHub could not be read. ${message(error)}`.slice(0, FACTORY_LIMITS.note),
      );
      return;
    }
    // Checks the base branch does not require never block; the ones that failed are named.
    const optional = state.required?.optionalFailed ?? [];
    const noted = (note: string) =>
      (optional.length
        ? `${note} Not required, failed and did not block: ${optional.map((name) => name.slice(0, 60)).join(", ")}.`
        : note
      ).slice(0, FACTORY_LIMITS.note);
    if (state.state === "merged") {
      if (!state.mergeCommit) return;
      await this.change(project, taskId, "factory-deploying", {
        stage: "deploy",
        startedAt: at,
        mergedAt: at,
        mergeCommit: state.mergeCommit,
        pullState: "merged",
        note: noted(
          `Pull request ${pull} is merged. Waiting for the checks of commit ${state.mergeCommit.slice(0, 7)}.`,
        ),
      });
      return;
    }
    if (state.state === "closed") {
      await this.attention(project, taskId, `Pull request ${pull} was closed without a merge.`, {
        pullState: "closed",
      });
      return;
    }
    if (state.inQueue) {
      const note = `Pull request ${pull} is in the merge queue.`;
      if (!item.submissionStarted)
        await this.change(project, taskId, "factory-review", { submissionStarted: true, note });
      else await wait(note);
      return;
    }
    const stale = state.mergeable === "conflict" || state.mergeable === "behind";
    if (item.mergeAsked) {
      // GitHub may take a moment to show a merge or a queue entry it just accepted.
      if (Date.parse(at) - Date.parse(item.startedAt ?? at) < MERGE_SETTLE_MS) return;
      // A queue puts a pull request back when the base branch moved under it and they conflict.
      if (state.mergeable === "conflict" && state.head === approvedCommit) {
        await this.updateBase(project, item, builds, state);
        return;
      }
      await this.attention(
        project,
        taskId,
        `Pull request ${pull} left the merge queue without a merge. Look on GitHub.`,
      );
      return;
    }
    if (state.head !== approvedCommit) {
      await this.takeHead(project, item, builds, state.base);
      return;
    }
    // Deploying's gate stands for merging without a person: a person's gate waits for
    // play, or for a person to merge on GitHub, which the Factory then follows.
    if (
      !(await this.gate(
        project,
        item,
        "factory-deploying",
        item.accepted?.commit === approvedCommit
          ? `The findings on commit ${approvedCommit.slice(0, 7)} of pull request ${pull} were accepted.`
          : `The reviewer approved commit ${approvedCommit.slice(0, 7)} of pull request ${pull}.`,
      ))
    )
      return;
    // Past the gate each pull request goes on by its own conditions: the Factory keeps no merge
    // order between the specs of a project. It is brought up to its base only when GitHub says it
    // has to be (a conflict, or a branch that must be up to date before it merges). Whether two
    // changes that each passed alone also work together is for the repository's own rules to
    // check: required up-to-date branches or a merge queue (KB-SUB-002).
    if (stale) {
      await this.updateBase(project, item, builds, state);
      return;
    }
    let held: string | undefined;
    // Only where a person asked to merge changes to protected paths themself (KB-SUB-002).
    if (settings.holdProtectedPaths)
      try {
        const paths = await builds.paths(
          item.workflowId ?? "",
          item.buildWorkflowId ?? item.workflowId ?? "",
          approvedCommit,
          ...(item.baseCommit ? [item.baseCommit] : []),
        );
        held = paths.find((path) => factoryProtectedPath(path, settings.protectedPaths));
      } catch (error) {
        await this.attention(
          project,
          taskId,
          `Code60 could not list what pull request ${pull} changes, so it was not merged. ${message(error)}`,
        );
        return;
      }
    if (held !== undefined) {
      await wait(
        `Pull request ${pull} changes a protected path (${held.slice(0, 200)}). Only a person may merge it.`,
      );
      return;
    }
    const limit = settings.maxMinutes;
    const late = Date.parse(at) - Date.parse(item.startedAt ?? at) > limit * 60_000;
    // Only the checks the base branch requires decide; every check does where GitHub did not say.
    const checks = githubMergeChecks(state.checks, state.required, settings.requireChecks);
    if (checks === "failure") {
      if (this.settling(item, approvedCommit)) return;
      await this.attention(
        project,
        taskId,
        `A check failed on the approved commit of pull request ${pull}, so it was not merged.${await this.checkDetail(project, item, approvedCommit, builds)}`,
        {},
        this.checkOffer(false),
      );
      return;
    }
    if (checks === "pending" || (checks === "none" && settings.requireChecks)) {
      if (late)
        await this.attention(
          project,
          taskId,
          noted(
            `The checks of pull request ${pull} did not pass within ${limit} minutes, so it was not merged.`,
          ),
        );
      else await wait(noted(`Approved. Waiting for the checks of pull request ${pull}.`));
      return;
    }
    if (state.mergeable === "unknown" && !late) {
      await wait(`Approved. Waiting for GitHub to say whether pull request ${pull} can be merged.`);
      return;
    }
    // Saved before GitHub is asked, so a restart in between does not ask again.
    await this.change(project, taskId, "factory-review", {
      merging: true,
      submissionStarted: true,
    });
    const answer = await builds.merge(project, {
      number: pull,
      head: approvedCommit,
      method: settings.mergeMethod,
      requireChecks: settings.requireChecks,
    });
    if (answer.outcome === "refused") {
      // Nothing was sent: the next step reads the pull request again.
      await this.change(project, taskId, "factory-review", {
        merging: false,
        submissionStarted: undefined,
        note: `Not merged yet. ${answer.reason}`.slice(0, FACTORY_LIMITS.note),
      });
      return;
    }
    if (!("reason" in answer)) {
      await this.change(project, taskId, "factory-review", {
        merging: false,
        mergeAsked: true,
        startedAt: at,
        sent: sent({ ...record, outcome: "done" }),
        note: noted(
          answer.outcome === "queued"
            ? `Pull request ${pull} was added to the merge queue.`
            : `Pull request ${pull} was merged.`,
        ),
      });
      return;
    }
    await this.attention(
      project,
      taskId,
      answer.outcome === "unknown"
        ? `GitHub did not answer when Code60 merged pull request ${pull}, so it may or may not be merged. Look on GitHub.`
        : `Pull request ${pull} was not merged. ${answer.reason} Branch protection may need a person.`,
      { sent: sent({ ...record, outcome: answer.outcome }) },
    );
  }

  /**
   * Reads the checks of the merge commit until they end, or until none has reported for the quiet
   * minutes. Nothing is reverted or pushed here. A failed check goes to the build's Work Owner,
   * which has it run again, or finishes the spec when the failure is not its own.
   */
  private async followBuild(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
  ): Promise<void> {
    const { taskId, mergeCommit } = item;
    if (!mergeCommit) {
      await this.attention(project, taskId, "The merge commit of this task is gone.");
      return;
    }
    const short = mergeCommit.slice(0, 7);
    const settings = this.factory().state(project).settings;
    const elapsed = Date.parse(this.ports.now()) - Date.parse(item.startedAt ?? "");
    let checks: FactoryCommitChecks["state"];
    let seen: readonly FactoryCheckRun[] = [];
    try {
      const read = await builds.checks(project, mergeCommit);
      checks = read.state;
      seen = read.runs;
      const key = `${project}\n${taskId}`;
      const runs = read.runs.slice(0, FACTORY_LIMITS.checkRuns);
      const before = this.mergeChecks.get(key);
      // Newest last, so the oldest look goes first once the memory is full.
      this.mergeChecks.delete(key);
      this.mergeChecks.set(key, { commit: mergeCommit, runs });
      // A run that moved on is news to an open Factory even while the checks are still pending.
      if (before?.commit !== mergeCommit || JSON.stringify(before.runs) !== JSON.stringify(runs))
        this.ports.changed();
      for (const old of this.mergeChecks.keys()) {
        if (this.mergeChecks.size <= FACTORY_LIMITS.checkedCommits) break;
        this.mergeChecks.delete(old);
      }
    } catch {
      // A read is safe to repeat at the next step, within the limit below; the last runs stay shown.
      checks = "pending";
    }
    // Checks required is about the approved commit before the merge. Many repositories run their
    // checks on pull requests only, so a merge commit on which nothing reported is built once the
    // quiet minutes have passed; checks can take a moment to appear after a merge.
    const quiet = checks === "none" && elapsed > FACTORY_LIMITS.quietMinutes * 60_000;
    const accepted = checks === "failure" && item.accepted?.commit === mergeCommit;
    if (checks === "success" || quiet || accepted) {
      const merged = (
        checks === "success"
          ? `Merged as ${short}, and its checks passed.`
          : accepted
            ? `Merged as ${short}. Its failed checks were accepted. ${item.accepted?.reason ?? ""}`.trim()
            : `Merged as ${short}. No checks ran on the merge commit.`
      ).slice(0, FACTORY_LIMITS.note);
      if (!(await this.gate(project, item, "done", merged))) return;
      // The Factory's own Done ends the line's total time; a person's move to Done is stamped at
      // the next step, by stampDone.
      await this.change(project, taskId, "done", {
        stage: undefined,
        doneAt: this.ports.now(),
        note: merged,
        mergeEvidence: checks === "success" ? "passed" : accepted ? "accepted" : "none",
      });
      // The work is on the base branch now, so the builds' worktrees have nothing left to keep.
      await builds.tidy(taskId);
      return;
    }
    if (checks === "failure") {
      if (this.settling(item, mergeCommit)) return;
      await this.attention(
        project,
        taskId,
        `A check failed on the merge commit ${short}. The Factory reverted nothing.${await this.checkDetail(project, item, mergeCommit, builds, seen)}`,
        {},
        this.checkOffer(true),
      );
      return;
    }
    if (elapsed > settings.maxMinutes * 60_000)
      await this.attention(
        project,
        taskId,
        `The checks of the merge commit ${short} did not finish within ${settings.maxMinutes} minutes.`,
      );
  }

  /**
   * Starts a build for the first task in Queued whose spec is still approved as it was, once the
   * minutes between builds have passed, or at once when a person asked to pull now.
   */
  private async startNext(project: string, builds: FactoryBuilds): Promise<void> {
    const { settings } = this.factory().state(project);
    const now = this.ports.now();
    // A request to pull now counts for this one pull, whether or not it starts a build.
    const asked = this.pullNowAsked.delete(project);
    // Without a person's Pull now, Building's gate decides: only a system gate pulls, once its
    // minutes have passed and while Building is under its backpressure limit.
    const line = this.lineStore().read();
    const gate = line.settings["factory-building"];
    if (
      !asked &&
      (gate.control === "human" ||
        lineDueAt(gate, line.pulledAt["factory-building"]) > Date.parse(now) ||
        lineFull(gate, this.lineCount("factory-building")))
    )
      return;
    const queued = this.tasks()
      .projectTasks(project)
      .filter((task) => task.status === "factory-queued");
    for (const task of queued) {
      const item = this.factory().itemOfTask(project, task.id);
      // A card a person left in Queued while the Factory was off has no spec to build.
      if (!item) continue;
      const spec = this.specOf(project, item.specId, item.approvedRevision);
      if (!spec || !approved(spec) || outcomeRevision(spec) !== item.approvedRevision) {
        // The spec changed while nothing was watching: it needs a person again (KB-SUB-001).
        await this.change(project, task.id, NEW_PROJECT_TASK_STATUS, {
          approvedRevision: undefined,
          note: "The spec changed after it was queued. Approve it and queue it again.",
        });
        continue;
      }
      const attempts = item.builtRevision === outcomeRevision(spec) ? (item.attempts ?? 0) : 0;
      if (settings.maxAttempts !== null && attempts >= settings.maxAttempts) {
        await this.change(project, task.id, "factory-attention", {
          note: `The Factory built this task ${plural(attempts, "time")}, which is the limit. Change the spec or raise the limit.`,
        });
        continue;
      }
      // A spec's provider, else the Factory's; none means Code60's default. A provider that is not
      // connected keeps the spec waiting in Queued, uncounted, and the next spec may go first.
      const provider = item.provider ?? settings.provider;
      // Choosing a provider at queue time replaces the whole default, even for the same provider.
      const modelSettings = item.provider ? item.modelSettings : settings.modelSettings;
      const { verifier: defaultVerifier, ...policy } = settings.verification;
      const verifier = policy.skipIndependentVerification
        ? undefined
        : (item.verifier ?? defaultVerifier);
      const workerProblem = provider && providerProblem(builds.providers(), provider);
      const problem =
        workerProblem || (verifier && providerProblem(builds.providers(), verifier.provider));
      if (problem) {
        const how = (workerProblem ? item.provider : item.verifier)
          ? "or take the spec Back to Ready and queue it with another provider."
          : workerProblem
            ? "or change Build with in the Factory's settings."
            : "or change Verify with in the Factory's settings.";
        const note = `Waiting: ${problem} Connect it on the Providers page, ${how}`.slice(
          0,
          FACTORY_LIMITS.note,
        );
        if (note !== item.note) await this.change(project, task.id, null, { note });
        continue;
      }
      // Every build starts from the base branch as GitHub has it now, never from a local branch
      // that nothing keeps current (KB-SUB-002). Until GitHub can be read the task waits in
      // Queued, and no build is counted.
      let baseCommit: string;
      try {
        baseCommit = await builds.base(project, settings.baseBranch);
      } catch (error) {
        const note =
          `Waiting: the base branch ${settings.baseBranch.slice(0, 100)} could not be read from GitHub. ${message(error)}`.slice(
            0,
            FACTORY_LIMITS.note,
          );
        // Git's own words go beside the fixed note, for the person only (KB-SUB-002).
        const detail = detailOf(error);
        if (note !== item.note || detail.detail !== item.detail)
          await this.change(project, task.id, null, { note, ...detail });
        return;
      }
      // A person may have stopped the Factory or taken the task back while GitHub was read.
      const current = this.factory().itemOfTask(project, task.id);
      const latest = this.factory().state(project);
      if (
        !latest.enabled ||
        this.task(project, task.id)?.status !== "factory-queued" ||
        current?.approvedRevision !== outcomeRevision(spec) ||
        current.provider !== item.provider ||
        JSON.stringify(current.verifier) !== JSON.stringify(item.verifier) ||
        JSON.stringify(current.modelSettings) !== JSON.stringify(item.modelSettings) ||
        JSON.stringify(latest.settings.verification) !== JSON.stringify(settings.verification) ||
        latest.settings.baseBranch !== settings.baseBranch ||
        latest.settings.provider !== settings.provider ||
        JSON.stringify(latest.settings.modelSettings) !== JSON.stringify(settings.modelSettings)
      )
        return;
      const workflowId = randomUUID();
      // Each build has a branch of its own, here and on GitHub. A spec built again after Back to
      // Ready or a stop would otherwise meet its earlier build's branch: Git will not make a
      // worktree for a branch that is already there, and a push never replaces one.
      const branch = `${FACTORY_BRANCH_PREFIX}${workflowId}`;
      // The provider this build runs with, saved so the page can say which one it is.
      const runWith = provider ?? builds.defaultProvider?.() ?? undefined;
      // Saved before the workflow starts, so a restart in between finds the claim.
      await this.change(project, task.id, "factory-building", {
        workflowId,
        workflowIds: [...(item.workflowIds ?? []), workflowId].slice(-FACTORY_WORKFLOW_HISTORY),
        amendment: undefined,
        amendedReview: undefined,
        submissionStarted: undefined,
        builtWith: runWith,
        modelSettings,
        builtRevision: outcomeRevision(spec),
        attempts: attempts + 1,
        startedAt: now,
        // The first build of this revision starts the spec's total time, which Done shows.
        firstStartedAt: attempts === 0 ? now : item.firstStartedAt,
        doneAt: undefined,
        building: true,
        note: undefined,
        commit: undefined,
        specFileCommit: undefined,
        opening: undefined,
        pull: undefined,
        repository: undefined,
        pullState: undefined,
        stage: undefined,
        buildWorkflowId: undefined,
        headBranch: branch,
        reviews: undefined,
        approvedCommit: undefined,
        accepted: undefined,
        rerun: undefined,
        findings: undefined,
        commenting: undefined,
        repairing: undefined,
        updating: undefined,
        updates: undefined,
        cleanUpdates: undefined,
        mergedAt: undefined,
        baseCommit: undefined,
        merging: undefined,
        mergeAsked: undefined,
        mergeCommit: undefined,
        heldFor: undefined,
        releasedFor: undefined,
        passed: undefined,
      });
      try {
        // The queue claim can wait behind other writes. Read the current files only
        // once it completes, keeping the approved outcome fixed through dispatch.
        const tasks = outcomeTasks(this.specs().withCurrentContext(project, spec)).map((entry) => ({
          ...entry,
          checks:
            settings.checkCommand && !entry.checks.includes(settings.checkCommand)
              ? [...entry.checks.slice(0, 29), settings.checkCommand]
              : entry.checks,
        }));
        const outcome = await builds.start({
          workflowId,
          taskId: task.id,
          specId: spec.id,
          specRevision: outcomeRevision(spec),
          name: spec.title,
          repository: project,
          baseBranch: settings.baseBranch,
          baseCommit,
          branch,
          tasks,
          concurrent: settings.buildsAtOnce,
          // Read after the claim above: this build's own workflow is not live yet, so it is left out.
          holding: this.holdingWorkflows(project).filter((id) => id !== workflowId),
          autoApprove: settings.autoApprove,
          maxMinutes: settings.maxMinutes,
          ...(verifier ||
          policy.skipIndependentVerification ||
          policy.enforceMaxRounds ||
          policy.untilResolved ||
          policy.monotonicScope ||
          !policy.newVerifierPerRound
            ? { verification: { ...policy, ...(verifier ? { verifier } : {}) } }
            : {}),
          ...(settings.checkCommand ? { checkCommand: settings.checkCommand } : {}),
          ...(settings.prepareCommand ? { prepareCommand: settings.prepareCommand } : {}),
          ...(runWith ? { provider: runWith } : {}),
          ...(modelSettings ? { modelSettings } : {}),
        });
        if (outcome !== "started") {
          await this.change(project, task.id, "factory-queued", {
            workflowId: undefined,
            // A build that never started built nothing.
            workflowIds: item.workflowIds,
            modelSettings: item.modelSettings,
            headBranch: undefined,
            attempts,
            startedAt: undefined,
            // A build that never started is no first build.
            firstStartedAt: attempts === 0 ? undefined : item.firstStartedAt,
            building: false,
            note:
              outcome === "capacity"
                ? FACTORY_WAITING_FOR_SLOT
                : "Build queued. It will start when the other workflow finishes.",
          });
          return;
        }
        await this.ports.write(this.epoch, async () => {
          this.factory().started(project, now);
          if (!asked) this.lineStore().pulled("factory-building", now);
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

  /**
   * Whether the line's gate of `stage` lets the Factory move the spec on now. A person
   * let it through with play, or the gate is the system's, its minutes since its last pull have
   * passed and the stage is under its backpressure limit. Otherwise the spec waits where it is,
   * with `done` and why it waits as its note, and is held for that stage.
   */
  private async gate(
    project: string,
    item: FactoryItem,
    stage: FactoryHeldStage,
    done: string,
  ): Promise<boolean> {
    // A step taken again after this gate let the spec in is not held again.
    if (item.passed === stage) return true;
    const now = this.ports.now();
    const { settings, pulledAt } = this.lineStore().read();
    const gate = settings[stage];
    const released = item.releasedFor === stage;
    const { name, play } = HELD[stage];
    const why = released
      ? undefined
      : gate.control === "human"
        ? `Waiting for a person: ${play} moves it to ${name}.`
        : lineFull(gate, this.lineCount(stage))
          ? `Waiting: ${name} is at its backpressure limit of ${gate.limit}.`
          : lineDueAt(gate, pulledAt[stage]) > Date.parse(now)
            ? `Waiting its turn: the line moves a spec to ${name} every ${plural(gate.everyMinutes, "minute")}.`
            : undefined;
    if (why) {
      const note = `${done} ${why}`.slice(0, FACTORY_LIMITS.note);
      if (item.heldFor !== stage || item.note !== note)
        await this.change(project, item.taskId, null, {
          building: item.building,
          heldFor: stage,
          note,
        });
      return false;
    }
    await this.ports.write(this.epoch, async () => {
      // A person's play is theirs: only the system's own pull sets the gate's clock.
      if (!released) this.lineStore().pulled(stage, now);
    });
    await this.change(project, item.taskId, null, {
      building: item.building,
      heldFor: undefined,
      releasedFor: undefined,
      passed: stage,
    });
    return true;
  }

  private lineStore(): FactoryLineStore {
    return factoryLineStore(this.ports.storage());
  }

  /** How many specs of every known project `stage` holds now. */
  private lineCount(stage: FactoryLineStage): number {
    return lineCounts(this.lineSpecs())[stage] ?? 0;
  }

  private lineSpecs() {
    return lineSpecs(
      this.ports.storage(),
      this.ports.knownProjects().map(({ path }) => path),
    );
  }

  /**
   * The line's gates, how many specs each stage holds, when each system gate last pulled, and the
   * specs a gate holds until they change.
   */
  line(request: AllFactoriesRequest): FactoryLine {
    this.ports.assertDatabase(request.databaseEpoch);
    const { settings, revision, pulledAt, asked } = this.lineStore().read();
    const held = heldAsks(this.ports.storage(), asked).map(({ project: _project, ...ask }) => ask);
    return { settings, revision, pulledAt, counts: lineCounts(this.lineSpecs()), asked: held };
  }

  /** A person saves the line's gates in the Factory page; no agent tool reaches this. */
  saveLine(request: SaveFactoryLine): Promise<FactoryLine> {
    return this.ports.write(request.databaseEpoch, async () => {
      this.lineStore().save(request.settings, request.revision, this.ports.now());
      this.ports.changed();
      return this.line(request);
    });
  }

  /**
   * A person lets a spec that a gate holds go on with play: the Factory takes the
   * held step at its next check, which this asks for at once, with every check it makes on its own, past the gate's minutes
   * and backpressure limit.
   */
  advance(request: AdvanceFactoryTask): Promise<ProjectTaskBoard> {
    return this.soon(
      this.ports.write(request.databaseEpoch, async () => {
        const project = this.ports.project(request);
        const task = this.task(project, request.taskId);
        if (!task) throw new Error("This spec no longer exists");
        if (task.revision !== request.revision)
          throw new Error("This spec changed. Reload and try again.");
        const factory = this.factory();
        const item = factory.itemOfTask(project, task.id);
        if (!item?.heldFor) throw new Error("No gate holds this spec.");
        factory.saveItem(project, { ...item, releasedFor: item.heldFor }, this.ports.now());
        this.ports.changed();
        return { tasks: this.tasks().projectTasks(project) };
      }),
    );
  }

  /**
   * Saves what changed about a task's build and moves the task; `null` leaves it where it is.
   * With `only`, nothing changes unless the item, read inside the write, still passes it.
   */
  private change(
    project: string,
    taskId: string,
    status: ProjectTaskStatus | null,
    patch: Partial<FactoryItem> & { mergeEvidence?: FactoryMergeEvidence },
    only?: (item: FactoryItem) => boolean,
  ): Promise<void> {
    return this.ports.write(this.epoch, async () => {
      const factory = this.factory();
      const item = factory.itemOfTask(project, taskId);
      if (item?.amendment || this.superseded.has(taskId))
        throw new Error("The build changed during this step.");
      if (!item || (only && !only(item))) return;
      const at = this.ports.now();
      const building = status === "factory-building";
      // A task that goes to Needs attention keeps where it stopped, for `resume`; a task that
      // moves anywhere else has nothing to go on with.
      // A task that leaves Needs attention leaves that stop's escalation behind (REQ-4.5).
      const stopped =
        status === "factory-attention"
          ? { stoppedAt: item.stoppedAt ?? stoppedAt(item) }
          : status
            ? { stoppedAt: undefined, escalation: undefined }
            : {};
      const { mergeEvidence, ...changes } = patch;
      const saved: FactoryItem = { ...item, building, ...stopped, ...changes };
      // The words behind a note belong to that note alone.
      if ("note" in patch && !("detail" in patch)) delete saved.detail;
      // A person's guidance belongs to the findings it was given for.
      if ("findings" in patch && !("guidance" in patch)) delete saved.guidance;
      factory.saveItem(project, saved, at, mergeEvidence);
      // What is done with a finished build is recorded on its workflow, which is its one record.
      const delivering = saved.commit !== undefined || saved.stage !== undefined;
      if (
        saved.workflowId &&
        saved.note &&
        saved.note !== item.note &&
        (delivering || stopped.stoppedAt)
      )
        void this.builds()
          ?.report(saved.workflowId, STEP_NAMES[stoppedAt(saved) ?? "build"], saved.note)
          .catch(() => {});
      const task = this.task(project, taskId);
      if (!task) factory.deleteItem(project, taskId);
      else if (status && task.status !== status) {
        this.tasks().placeProjectTask(
          project,
          { id: task.id, revision: task.revision, status, index: PROJECT_TASK_LIMIT },
          at,
        );
        this.notices.tasks();
        this.notices.moved?.(
          project,
          saved.specId,
          status,
          projectTaskStatusName(status),
          saved.note ?? "",
        );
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

  /**
   * A person adds a Ready task to the end of Queued (KB-SUB-001). The spec revision they approved
   * is saved with it: a later change takes the task out of the queue. A project whose Factory is
   * off keeps its queue until it is turned on.
   */
  /**
   * A person lets the project's Factory pull from its queue at its next check, which this asks
   * for at once, skipping the minutes between builds. Nothing is moved here: the loop starts the first queued task with the
   * checks of any pull (KB-SUB-001). Refused while the Factory is off, its project is closed, a
   * build or its review runs, or nothing is queued.
   */
  pullNow(request: FactoryIdentity): Factory {
    this.ports.assertDatabase(request.databaseEpoch);
    const project = this.ports.project(request);
    if (!this.factory().state(project).enabled)
      throw new Error("Turn this project's Factory on before it pulls from its queue.");
    if (!this.loaded.includes(project))
      throw new Error("Open this project for its Factory to pull from its queue.");
    const limit = this.factory().state(project).settings.buildsAtOnce;
    if (this.liveBuilds(project) >= limit)
      throw new Error(
        limit === 1
          ? "This project's Factory is already building a spec."
          : `This project's Factory is already building ${limit} specs, its limit of Builds at once.`,
      );
    if (
      !this.tasks()
        .projectTasks(project)
        .some((task) => task.status === "factory-queued")
    )
      throw new Error("This project's queue is empty.");
    this.pullNowAsked.add(project);
    this.wake();
    return this.read(project);
  }

  /**
   * What the reviewer has written so far in the running review of one task, for a person to
   * watch. Null unless the project is open, its Factory is on and the task is in In review with
   * its review running; a stream whose task was stopped or moved is dropped here, like its verdict.
   */
  reviewStream(request: FactoryTaskRequest): FactoryReviewStream {
    this.ports.assertDatabase(request.databaseEpoch);
    const project = this.ports.project(request);
    const { taskId } = request;
    if (
      !this.factory().state(project).enabled ||
      !this.loaded.includes(project) ||
      this.task(project, taskId)?.status !== "factory-review" ||
      this.factory().itemOfTask(project, taskId)?.stage !== "review"
    ) {
      this.reviewStreams.drop(project, taskId);
      return null;
    }
    return this.reviewStreams.read(project, taskId, request.databaseEpoch);
  }

  /** A live read, independent of saved task states and historical token totals. */
  workingAgents(request: AllFactoriesRequest): { specId: string; count: number }[] {
    this.ports.assertDatabase(request.databaseEpoch);
    const counts = this.builds()?.workingAgents?.((id) => this.specs().ofRun(id)?.specId);
    return Array.from(counts ?? [], ([specId, count]) => ({ specId, count }));
  }

  /**
   * Estimated tokens spent building each spec the Factory built, for the line. None until the
   * gateway provides the workflow service.
   */
  async tokens(request: AllFactoriesRequest): Promise<FactoryTokens> {
    this.ports.assertDatabase(request.databaseEpoch);
    const totals = (await this.builds()?.tokens()) ?? new Map<string, number>();
    return {
      specs: [...totals]
        .slice(0, FACTORY_TOKEN_SPECS_LIMIT)
        .map(([specId, totalTokens]) => ({ specId, totalTokens })),
    };
  }

  /** One spec's estimated tokens by the stage of the line it was in when they were spent. */
  async specTokens(request: FactoryTaskRequest): Promise<FactorySpecTokens> {
    this.ports.assertDatabase(request.databaseEpoch);
    const project = this.ports.project(request);
    const task = this.task(project, request.taskId);
    if (!task) throw new Error("This spec no longer exists");
    const turns = (await this.builds()?.tokenTurns(task.specId)) ?? [];
    return factoryStageTokens(turns, this.tasks().stageMoves(project, task.id));
  }

  async modelOptions(request: FactoryModelRequest) {
    const project = this.ports.project(request);
    const builds = this.builds();
    if (!builds?.modelOptions) throw new Error("Model settings are unavailable.");
    const problem = providerProblem(builds.providers(), request.provider);
    if (problem) throw new Error(problem);
    return builds.modelOptions(project, request.provider, request.modelSettings);
  }

  /** `by` is who queued it: a person in the page, or the built-in Relay's tool. */
  queue(request: QueueFactoryTask, by: FactoryActor = "person"): Promise<ProjectTaskBoard> {
    return this.soon(this.queueTask(request, by));
  }

  private async queueTask(request: QueueFactoryTask, by: FactoryActor): Promise<ProjectTaskBoard> {
    // Probe outside the write lock. Recheck the captured task and providers inside it.
    if (request.verifier) {
      if (by !== "person") throw new Error("Only a person can choose the verifier.");
      if (request.verifier.modelSettings)
        await this.modelOptions({ ...request, ...request.verifier });
    }
    if (request.modelSettings) {
      if (!request.provider || by !== "person") throw new Error("Choose a provider first.");
      await this.modelOptions({ ...request, provider: request.provider });
    }
    return this.ports.write(request.databaseEpoch, async () => {
      const project = this.ports.project(request);
      const task = this.task(project, request.taskId);
      if (!task) throw new Error("This spec no longer exists");
      if (task.revision !== request.revision)
        throw new Error("This spec changed. Reload and try again.");
      if (task.status !== QUEUE_FROM_STATUS)
        throw new Error("Only a Ready spec can be added to the Factory queue.");
      const spec = this.specOf(project, task.specId);
      if (!spec || !approved(spec)) throw new Error("Approve the spec before you queue it.");
      if (
        request.approvedRevision !== undefined &&
        outcomeRevision(spec) !== request.approvedRevision
      )
        throw new Error("The approved target changed. Review it before queueing.");
      const { provider, verifier } = request;
      if (
        verifier &&
        this.factory().state(project).settings.verification.skipIndependentVerification
      )
        throw new Error("Independent verification is off. Reopen the queue dialog.");
      for (const choice of [provider, verifier?.provider]) {
        if (!choice) continue;
        const providers = this.builds()?.providers();
        if (!providers)
          throw new Error("Code60 cannot check its providers yet. Try again shortly.");
        const problem = providerProblem(providers, choice);
        if (problem)
          throw new Error(
            `${problem} Connect it on the Providers page, or queue the spec with another provider.`,
          );
      }
      const note =
        by === "relay"
          ? "Queued by Relay."
          : by === "line"
            ? "Queued by the line: Queued's gate is the system's."
            : undefined;
      this.enqueue(project, task, spec, note, provider, request.modelSettings, verifier);
      return { tasks: this.tasks().projectTasks(project) };
    });
  }

  /**
   * The Debugger's one Factory repair, which Relay or a person starts for a spec's case: queue a
   * spec in Needs attention again, as Back to Ready and Add to Factory queue do, at the revision a
   * person approved and with no new approval (KB-SUB-001). The spec comes only from the case, and
   * the build counts toward its limit. Resolves with the reason when the spec may not
   * be queued again, and changes nothing then.
   */
  requeue(specId: string, epoch: number | undefined): Promise<string | undefined> {
    return this.ports.write(epoch, async () => {
      const known = new Set(this.ports.knownProjects().map(({ path }) => path));
      const stopped = this.tasks()
        .tasksWithStatus("factory-attention")
        .find(({ project, task }) => task.specId === specId && known.has(project));
      if (!stopped) return "This spec is no longer in Needs attention.";
      const { project, task } = stopped;
      const item = this.factory().itemOfTask(project, task.id);
      const spec = this.specOf(project, specId);
      if (
        !item?.approvedRevision ||
        !spec ||
        !approved(spec) ||
        outcomeRevision(spec) !== item.approvedRevision
      )
        return "The spec changed after it was approved, so a person approves it and queues it again.";
      const attempts = item.builtRevision === outcomeRevision(spec) ? (item.attempts ?? 0) : 0;
      const limit = this.factory().state(project).settings.maxAttempts;
      if (limit !== null && attempts >= limit)
        return `The Factory built this spec ${plural(attempts, "time")}, which is the limit. A person changes the spec or raises the limit.`;
      // Queued again as it was: with the provider it was queued with.
      this.enqueue(
        project,
        task,
        spec,
        undefined,
        item.provider,
        item.provider ? item.modelSettings : undefined,
        item.verifier,
      );
      return undefined;
    });
  }

  /**
   * Puts a task last in Queued at its spec's current revision, to be built with `provider` or the
   * Factory's. Runs inside the caller's write.
   */
  private enqueue(
    project: string,
    task: ProjectTask,
    spec: Spec,
    note?: string,
    provider?: string,
    modelSettings?: ModelSettings,
    verifier?: FactoryItem["verifier"],
  ): void {
    const at = this.ports.now();
    const factory = this.factory();
    const linked = factory.itemOfTask(project, task.id);
    factory.saveItem(
      project,
      {
        taskId: task.id,
        specId: spec.id,
        approvedRevision: outcomeRevision(spec),
        // Builds of this revision still count toward the limit.
        ...(linked?.builtRevision === outcomeRevision(spec)
          ? {
              builtRevision: linked.builtRevision,
              attempts: linked.attempts,
              ...(linked.firstStartedAt ? { firstStartedAt: linked.firstStartedAt } : {}),
            }
          : {}),
        // What was sent for the task stays on record, and so do its earlier builds.
        ...(linked?.sent ? { sent: linked.sent } : {}),
        ...(linked?.workflowIds ? { workflowIds: linked.workflowIds } : {}),
        ...(note ? { note } : {}),
        ...(provider ? { provider } : {}),
        ...(modelSettings ? { modelSettings } : {}),
        ...(verifier ? { verifier } : {}),
      },
      at,
    );
    this.tasks().placeProjectTask(
      project,
      { id: task.id, revision: task.revision, status: QUEUE_STATUS, index: PROJECT_TASK_LIMIT },
      at,
    );
    this.notices.tasks();
    this.ports.changed();
  }

  /**
   * A person lets the Factory go on with a task in Needs attention from where it stopped, so
   * the work it holds is not built again. The loop takes the step itself at its next check, with
   * every check that step always makes: a pull request is read again before it is merged, and a
   * review reads the pushed commit again. A task that stopped at its limit of reviews is allowed
   * as many again.
   */
  resume(request: ResumeFactoryTask, by: FactoryActor = "person"): Promise<ProjectTaskBoard> {
    return this.soon(this.resumeTask(request, by));
  }

  private resumeTask(request: ResumeFactoryTask, by: FactoryActor): Promise<ProjectTaskBoard> {
    return this.ports.write(request.databaseEpoch, async () => {
      const project = this.ports.project(request);
      const task = this.task(project, request.taskId);
      if (!task) throw new Error("This spec no longer exists");
      if (task.revision !== request.revision)
        throw new Error("This spec changed. Reload and try again.");
      if (task.status !== "factory-attention")
        throw new Error("Only a spec in Needs attention can be continued.");
      const factory = this.factory();
      const item = factory.itemOfTask(project, task.id);
      const next = item && (await this.continuation(project, item));
      if (!item || !next)
        throw new Error(
          "There is nothing to continue for this spec. Move it back to Ready and queue it again.",
        );
      const at = this.ports.now();
      factory.saveItem(
        project,
        {
          ...item,
          ...next.patch,
          building: next.status === "factory-building",
          stoppedAt: undefined,
          note:
            by === "relay" ? next.note.replace(/^Continued:/, "Continued by Relay:") : next.note,
          detail: undefined,
        },
        at,
      );
      const tasks = this.tasks();
      tasks.placeProjectTask(
        project,
        { id: task.id, revision: task.revision, status: next.status, index: PROJECT_TASK_LIMIT },
        at,
      );
      this.notices.tasks();
      this.ports.changed();
      return { tasks: tasks.projectTasks(project) };
    });
  }

  /** Where a task in Needs attention goes on, from what it still holds; undefined for nowhere. */
  private async continuation(
    project: string,
    item: FactoryItem,
  ): Promise<{ status: ProjectTaskStatus; patch: Partial<FactoryItem>; note: string } | undefined> {
    const startedAt = this.ports.now();
    const { commit } = item;
    // A closed pull request has no review, repair or merge left to go on with.
    const pull = openPull(item);
    switch (item.stoppedAt) {
      case "deploy":
        return item.mergeCommit
          ? {
              status: "factory-deploying",
              patch: { stage: "deploy", startedAt },
              note: `Continued: waiting for the checks of commit ${item.mergeCommit.slice(0, 7)}.`,
            }
          : undefined;
      case "merge":
        // The loop reads the pull request again before it asks GitHub for anything.
        return pull && item.approvedCommit
          ? {
              status: "factory-review",
              // Going on allows as many base updates again as the limit.
              patch: {
                stage: "merge",
                merging: false,
                mergeAsked: false,
                updating: false,
                updates: undefined,
                cleanUpdates: undefined,
                startedAt,
              },
              note: `Continued: pull request ${pull} is read again before it is merged.`,
            }
          : undefined;
      case "repair":
        // A base update that stopped goes on where it was: its repair, or the push of its merge.
        if (pull && commit && item.updating)
          return {
            status: "factory-review",
            patch: { stage: "repair", repairing: !item.findings, commenting: false },
            note: "Continued: the merge with the base branch goes on.",
          };
        return pull && commit && item.findings
          ? {
              status: "factory-review",
              patch: { stage: "repair", repairing: false, commenting: false },
              note: "Continued: the repair starts again.",
            }
          : undefined;
      case "review": {
        if (!pull || !commit) return undefined;
        const limit = this.factory().state(project).settings.maxReviews;
        const extra = item.extraReviews ?? 0;
        const more = limit !== null && (item.reviews ?? 0) >= limit + extra ? limit : 0;
        return {
          status: "factory-review",
          // After a reviewer asked for changes the next step is the repair of what it found.
          patch: {
            stage: more > 0 && item.findings ? "repair" : "review",
            commenting: false,
            extraReviews: extra + more,
          },
          note:
            more > 0
              ? `Continued: ${plural(more, "more review")} allowed.`
              : `Continued: commit ${commit.slice(0, 7)} is reviewed again.`,
        };
      }
      case "build": {
        if (!item.workflowId) return undefined;
        // A pushed build goes on with its pull request; a finished one with its push.
        const state = commit ? "completed" : await this.builds()?.state(item.workflowId);
        return state === "completed" || state === "running" || state === "waiting"
          ? {
              status: "factory-building",
              patch: { opening: false },
              note: commit
                ? "Continued: the pull request is opened again."
                : "Continued: the build goes on.",
            }
          : undefined;
      }
      default:
        return undefined;
    }
  }

  /**
   * A person took a task back (Back to Ready): stop what the Factory runs for it and take it out
   * of the queue. Its record of attempts and of what was sent stays. Runs inside the caller's
   * write.
   */
  async release(project: string, taskId: string, note: string): Promise<void> {
    const factory = this.factory();
    const item = factory.itemOfTask(project, taskId);
    if (!item) return;
    const {
      stage: _stage,
      repairing,
      commenting: _commenting,
      merging: _merging,
      approvedRevision: _approved,
      amendment: _amendment,
      stoppedAt: _stopped,
      detail: _detail,
      guidance: _guidance,
      ...rest
    } = item;
    factory.saveItem(project, { ...rest, building: false, asked: false, note }, this.ports.now());
    this.reviewStreams.drop(project, taskId);
    if (item.building || repairing || item.asked) await this.cancel(item);
    this.ports.changed();
  }

  /** Cancels the workflow the Factory runs for a task that is being deleted. */
  async stopWork(item: FactoryItem): Promise<void> {
    if (item.building || item.repairing || item.asked) await this.cancel(item);
  }

  private read(project: string): Factory {
    const factory = this.factory();
    const builds = this.builds();
    const providers = builds?.providers();
    const defaultProvider = builds?.defaultProvider?.();
    const names = new Map(
      this.tasks()
        .projectTasks(project)
        .map((task) => [task.id, task.name]),
    );
    const items = factory.items(project);
    this.forgetMergeChecks(project, items);
    return {
      ...this.shown(project),
      ...(this.checkedAt ? { checkedAt: this.checkedAt } : {}),
      ...(this.pullNowAsked.has(project) ? { pullAsked: true as const } : {}),
      items: items.map((item) => {
        const taskName = names.get(item.taskId);
        const seen = this.mergeChecks.get(`${project}\n${item.taskId}`);
        // Only runs of the commit the task holds now: a later merge commit has not been read yet.
        const checks =
          seen && item.mergeCommit === seen.commit ? { runs: [...seen.runs] } : undefined;
        return {
          ...item,
          ...(taskName === undefined ? {} : { taskName }),
          ...(checks ? { checks } : {}),
        };
      }),
      ...(providers
        ? { providers: providers.map(({ id, name, ready }) => ({ id, name, ready })) }
        : {}),
      ...(defaultProvider ? { defaultProvider } : {}),
    };
  }

  /** Drops the remembered check runs of a project's tasks that left the Factory. */
  private forgetMergeChecks(project: string, items: readonly FactoryItem[]): void {
    const kept = new Set(items.map((item) => `${project}\n${item.taskId}`));
    for (const key of this.mergeChecks.keys())
      if (key.startsWith(`${project}\n`) && !kept.has(key)) this.mergeChecks.delete(key);
  }

  /**
   * The spec as a file for the build's pull request, when the project keeps specs in its
   * repository (KB-SUB-002). Only the revision the build was made from is written: when the spec
   * changed since, the branch keeps the file it has and the build's page says so.
   */
  private async specFileFor(
    project: string,
    item: FactoryItem,
    builds: FactoryBuilds,
  ): Promise<FactorySpecFile | undefined> {
    if (this.factory().state(project).settings.specStorage !== "repository") return undefined;
    const spec = this.specOf(project, item.specId, item.builtRevision);
    if (spec && approved(spec) && outcomeRevision(spec) === item.builtRevision)
      return { path: specFilePath(spec.id), text: specFileMarkdown(spec) };
    if (item.workflowId)
      await builds.report(
        item.workflowId,
        "spec-file",
        "The spec changed after this build began, so its file in the pull request was not written again.",
      );
    return undefined;
  }

  private specOf(project: string, id: string, target?: number): Spec | undefined {
    try {
      const specs = this.specs();
      if (target !== undefined) return specs.approved(project, id, target);
      return specs.get(project, id);
    } catch {
      // The spec is gone or unreadable.
      return undefined;
    }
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
