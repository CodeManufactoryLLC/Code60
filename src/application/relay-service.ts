import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Action,
  ActionResult,
  ChatQueueActionType,
  ChatQueueEditResult,
  ChatUndoResult,
  ConfirmationId,
  DesktopRun,
  DetailScope,
  MailAddress,
  MailState,
  OrchestrationChat,
  OrchestrationChatAction,
  OrchestrationChatResult,
  OwnerAddress,
  Plan,
  PlanAction,
  PlanRead,
  RelayHistoryPage,
  RelayHistoryRead,
  RelayMessageRead,
  RelayMessageSource,
  RelayReviewRequest,
  RelayReviewResponse,
  Review,
  SequencedEvent,
} from "../bridge/index.js";
import {
  assembleOperatingContract,
  DEFAULT_PROMPT_TEMPLATES,
  type FactoryStatusResult,
  formatOwner,
  type IncidentTool,
  incidentBriefWaitingSpecs,
  isActivityTool,
  isChatQueueAction,
  isChatStateTool,
  isCodebaseSearchTool,
  isFactoryTool,
  isIncidentBriefPrompt,
  isIncidentTool,
  isKnowledgeTool,
  isMcpControlTool,
  isMemoryTool,
  isProjectTool,
  isRelaySpecChatTool,
  isScheduleTool,
  isSignInRequired,
  logErrorCodeSchema,
  MAILBOX_LIMITS,
  parseActivityContextArgs,
  planMarkdown,
  RELAY_HISTORY_PAGE_SIZE,
  RELAY_OPERATING_ADDENDUM,
  renderCustomAssistantInstructions,
  renderPageContext,
  renderRelayAcceptedPlanPrompt,
  renderRelayFeedbackPrefix,
  renderSpecChatBuildQuestion,
  type SpecChatBuildQuestion,
  splitProjectArgument,
  type WatchedLine,
} from "../bridge/index.js";
import type { SessionResourceFactory } from "../core/index.js";
import {
  ACTIVE_STATUSES,
  type Actor,
  agentActor,
  buildHandoffPrompt,
  type Config,
  type CoreDeps,
  catalogPart,
  type DescribedText,
  defaultableSelections,
  measuredPart,
  type Orchestrator,
  PERSON,
  type PromptSender,
  prepareOrchestrationChat,
  type Reachability,
  type RunEvent,
  type RunRecord,
  type RunView,
  readOrchestrationChat,
  SYSTEM,
  watchedLine,
} from "../core/index.js";
import { code60Paths } from "../platform/index.js";
import { ActivityDisplay } from "./activity-display.js";
import { BrowserAutomation } from "./browser-automation.js";
import { ChatCheckpoints, undoDetail, undoDraft } from "./chat-checkpoints.js";
import { validateImages } from "./chat-images.js";
import { attachedChatFiles, displayedChatText, savedChatReferences } from "./chat-reference.js";
import { ChatStateLog } from "./chat-state-store.js";
import { type CodebaseIndexService, composeSessionResources } from "./codebase-service.js";
import { ConversationReplies } from "./conversation-replies.js";
import type { ConversationSchedules, ScheduleHub } from "./conversation-schedules.js";
import { EventWindow } from "./event-window.js";
import { ExecutionHost, type ExecutionOwner, type ExecutionWorker } from "./execution-host.js";
import { migrateSavedGoals } from "./goal-migration.js";
import { withWorkingState } from "./host-messages.js";
import type { DesktopKnowledge, KnowledgeCaller } from "./knowledge.js";
import { postAutomatic } from "./mail/post.js";
import {
  AGENT_ROUTES,
  OWN_ROUTES,
  pickRelayMail,
  type RelayMail,
  type RelayRoute,
  type RelayTurn,
  relayKeys,
  relayMail,
  relayTurn,
  SYSTEM_ROUTES,
  WORKER_ROUTES,
} from "./mail/relay-mail.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import type { McpConnectorRole } from "./mcp-configuration.js";
import {
  formatWorkerUpdate,
  parseControlArgs,
  parseRelayDispatch,
  workerTranscript,
} from "./mcp-control.js";
import { createMcpGateway, type McpGateway, recordGatewayCall } from "./mcp-gateway.js";
import type { MemoryService } from "./memory-service.js";
import { MemoryToolHost } from "./memory-tool-host.js";
import {
  beginInterrupt,
  busy,
  claimQueued,
  clearQueue,
  completeChatAction,
  contentOf,
  emptyQueue,
  enqueue,
  failQueued,
  holdQueue,
  type ImageDelivery,
  MAX_QUEUE_FILE_BYTES,
  type MessageQueueState,
  type QueuedContent,
  QueueFile,
  queueView,
  requireDelivery,
  requireQueued,
  restoreQueue,
  resumeAfterSend,
  resumeQueue,
  takeQueued,
  trackImage,
  turnSettled,
} from "./message-queue.js";
import type { ModelDefaults } from "./model-defaults.js";
import { formatProviderHandoffNote, formatProviderHandoffSummary } from "./provider-handoff.js";
import type { RelayFileRoot } from "./relay-files.js";
import { freshSessionNote, needsFreshSession } from "./relay-fresh-session.js";
import { relayHistoryWindow } from "./relay-history.js";
import { RelayPlans } from "./relay-plans.js";
import { RelayReviewStore } from "./relay-review-store.js";
import { RelayReviews } from "./relay-reviews.js";
import { readRelayState, writeRelayState } from "./relay-storage.js";
import { type RelaySourceCursor, RelayStore } from "./relay-store.js";
import { RelayWriter } from "./relay-writer.js";
import { summarizeRun } from "./run-summary.js";
import { WorkerEventWindows } from "./worker-event-windows.js";
import { type MailTurn, type WorkerMailHooks, WorkerMessages } from "./worker-messages.js";
import { type WorkerStall, WorkerStallWatch } from "./worker-stall.js";

const LIVE_EVENT_CHARACTER_LIMIT = 1_000_000;

/**
 * The gate on turns Code60 starts in Relay or a Custom Assistant for a workflow's question: the
 * Supervisor's workflow question switch and its count of system-started turns in the last day.
 */
export interface SystemTurns {
  /** False when workflow questions are off or no system turns are left today for `owner`. */
  open(owner: OwnerAddress): boolean;
  /** Counts one delivered turn against today's allowance. */
  spend(owner: OwnerAddress): void | Promise<void>;
}

/** The project tools Relay and Custom Assistants call, in the project folder each call names. */
export interface RelayProjectTools {
  /** The known projects' folders, which a project tool call names. */
  list(): readonly string[];
  /** The stored id of the known project at a folder, which incident briefs name. */
  projectId?(folder: string): Promise<string | undefined>;
  call(
    name: string,
    args: Record<string, unknown>,
    context: {
      project: string;
      chat: Orchestrator | undefined;
      /** The calling conversation's owner address (REQ-1.3). */
      owner: OwnerAddress;
      signal?: AbortSignal;
    },
  ): Promise<unknown>;
}

/**
 * What a turn an incident brief started may call besides the incident tools: reads
 * of Relay's own context, and nothing that dispatches, controls a worker, changes a plan or sets
 * a timer. Project tools are refused too, except the reads and the one answer a factory_waiting
 * case allows (`INCIDENT_FACTORY_TOOLS`).
 */
const INCIDENT_TURN_CONTROL_READS: ReadonlySet<string> = new Set([
  "code60_get_context",
  "code60_list_agents",
  "code60_read_agent",
  "code60_read_plan",
  "code60_list_schedules",
]);

/** Memory changes an incident turn may not make: its brief and the builds it reads are data. */
const INCIDENT_MEMORY_WRITES: ReadonlySet<string> = new Set([
  "code60_remember",
  "code60_update_memory",
  "code60_promote_memory",
  "code60_forget_memory",
]);

/** The project tools a factory_waiting case allows, all scoped to the spec's build. */
const INCIDENT_FACTORY_TOOLS: ReadonlySet<string> = new Set([
  "code60_factory_status",
  "code60_read_spec",
  "code60_read_workflow",
  "code60_read_workflow_events",
  "code60_answer_workflow",
]);

const INCIDENT_REFUSAL =
  "This turn was started by an incident brief, which authorizes only incident work: no workers, plans, other workflows or project changes. Call code60_incident_ask if a person must act.";

/** The part of the lasting mailbox (KB-ARCH-009) a Relay or Custom Assistant conversation uses. */
export interface RelayMailbox {
  post(post: MailPost): MailRecord;
  list(address: MailAddress, states?: readonly MailState[]): MailRecord[];
  settle(target: string | { from: string; key: string }): MailRecord[];
}

/** What the mailbox wiring is told about one Relay or Custom Assistant conversation. */
export interface RelayMailHooks {
  /** A turn of the conversation ended and it is idle: its mailbox is looked at again. */
  turnEnded?(): void;
  /** The same for the workers it dispatched. */
  worker?: WorkerMailHooks;
  /**
   * The lasting mailbox its automatic mail is posted to. Until it is attached (the mailbox
   * starts after the conversations), worker results are kept and posted then; a brief or a
   * workflow question is refused and asked again by its sender.
   */
  readonly mailbox?: RelayMailbox | undefined;
}

/** The Debugger's side of a brief: whether its cases are still open, and counting it. */
export interface RelayBriefPort {
  open(caseIds: readonly string[]): boolean;
  counted(caseIds: readonly string[]): void | Promise<void>;
}

/** The Debugger's brief re-check and count, shared by every Relay conversation of a backend. */
export class RelayBriefs {
  port: RelayBriefPort | undefined;
  attach(port: RelayBriefPort): void {
    this.port = port;
  }
}

/** A turn of mail from the conversation's mailbox: Relay's own route, or other conversations'. */
export type RelayMailTurn = MailTurn & { automatic: boolean; held?: boolean };

/** One batch of mail, from the moment it is taken until the turn that carries it is over. */
interface RelayBatch {
  text: string;
  sender: PromptSender | undefined;
  /** Relay's own route the batch carries; undefined for mail other conversations sent. */
  turn: RelayTurn | undefined;
  /** Waiting for its lane, being sent, or carried by a running turn. */
  phase: "waiting" | "sending" | "running";
  /** The turn's end, when it came before the send returned. */
  outcome?: Awaited<MailTurn["ended"]> | undefined;
  accept(accepted: boolean, held?: boolean): void;
  end(outcome: Awaited<MailTurn["ended"]>): void;
}

/** A workflow's question waiting in this conversation's mailbox, and who waits for its outcome. */
interface WaitingQuestion {
  current: (() => boolean) | undefined;
  waiters: ((delivered: boolean) => void)[];
}

/** Worker results kept while the mailbox refuses them, at most. */
const UNPOSTED_LIMIT = 256;

const MAIL_STOPPED = "The person stopped it; it takes mail again once they write to it";
const MAIL_NOT_CONNECTED = "The conversation is not connected";
const MAIL_NOT_STARTED = "The conversation did not start the turn";
const MAIL_NOT_FREE = "The conversation is not free";
const MAIL_TURN_CANCELLED = "The turn was cancelled";

const operatingContract = assembleOperatingContract(DEFAULT_PROMPT_TEMPLATES["contract.operating"]);
const instructions = [operatingContract, RELAY_OPERATING_ADDENDUM].join("\n\n");

/** One application-owned conversation. Database/project navigation is not an input. */
export class RelayService {
  private readonly replySummary = new ConversationReplies();
  readonly execution: ExecutionHost;
  private store: RelayStore | undefined;
  private checkpoints: ChatCheckpoints | undefined;
  private rewinding = false;
  private continuityKey = "";
  private storeOpening: Promise<RelayStore> | undefined;
  private plans: RelayPlans | undefined;
  /** The working state Relay records with `code60_record_state`, beside its plans. */
  private workingState: ChatStateLog | undefined;
  private reviews: RelayReviews | undefined;
  private reviewRevision = 0;
  private detailRevision = 0;
  private readonly targetDetailRevisions = new Map<string, number>();
  private readonly feedback: { reviewId: string; batchId: string; taskId: string; text: string }[] =
    [];
  private readonly deliveries = new Set<Promise<unknown>>();
  private connectionEpoch = 0;
  private readonly connections = new Set<Promise<void>>();
  private readonly orphans = new Set<{
    chat: Orchestrator | undefined;
    gateway: McpGateway | undefined;
    browser: BrowserAutomation | undefined;
  }>();
  private chat: Orchestrator | undefined;
  private gateway: McpGateway | undefined;
  private browser: BrowserAutomation | undefined;
  private browserTurn: number | undefined;
  /**
   * The turn an incident brief started, with the specs of its factory_waiting cases. Set before
   * the brief is sent and by its own prompt, and cleared only by another prompt, so neither an
   * early nor a late call escapes it.
   */
  private incidentTurn: { specs: { id: string; projectId: string }[] } | undefined;
  private config: Config | undefined;
  private provider: string | undefined;
  private key = "";
  private generation = 0;
  private scope = randomUUID();
  private task: ExecutionOwner | undefined;
  private readonly tasks = new Map<
    string,
    { owner: ExecutionOwner; config: Config; origin?: { chatId: string; turn: number } }
  >();
  /**
   * Every task this process began, released or not. Worker results for a task outside it were
   * posted by an earlier process: they are delivered after a restart without their task (REQ-3.4).
   */
  private readonly knownTasks = new Set<string>();
  /** Set once a connection started in this process; then a Stop or reconnect ends every result. */
  private connectedOnce = false;
  /** The task a delivery or send restores as current if it fails, so it is not released. */
  private previousTask: string | undefined;
  /** Tasks this connection released, so checkpoints still count every task it began. */
  private releasedTasks = 0;
  private history: Awaited<ReturnType<RelayStore["history"]>> | undefined;
  private historyCursor: string | null = null;
  private readonly historyCursors = new Map<string, number>();
  private historySourceTokens: (string | undefined)[] = [];
  private readonly messageSources = new Map<
    string,
    {
      id: string;
      store: RelayStore;
      initial: RelaySourceCursor;
      cursors: Map<string, RelaySourceCursor>;
      expires: number;
    }
  >();
  private sourceReads = 0;
  /**
   * Journal boundary where the on-screen live events begin. Scroll-back pages end here, so a
   * saved message is never shown twice. Undefined when no live events are kept.
   */
  private liveStart: number | undefined;
  private readonly pageCursors = new Map<string, { store: RelayStore; position: number }>();
  private historyReads = 0;
  private initialHistory = "";
  private historyPending = false;
  /** The connection whose fresh session failed to start; Relay does not try again on it. */
  private freshSessionFailed: number | undefined;
  private error: string | null = null;
  private readonly events = new EventWindow({ characters: LIVE_EVENT_CHARACTER_LIMIT });
  private readonly workerEvents = new WorkerEventWindows();
  private readonly workerReplies = new Map<string, ConversationReplies>();
  private revision = 0;
  private disposers: (() => void)[] = [];
  private writer: RelayWriter | undefined;
  private readonly activity: ActivityDisplay;
  private assistant: { id: string; at: string; start: boolean } | undefined;
  private readonly replies = new Map<string, string>();
  private readonly reported = new Map<string, number>();
  /** Ended workers whose final update is still queued, so their entries wait for delivery. */
  private readonly retiring = new Set<string>();
  /** Tasks with a Relay tool call still running, by number of calls. */
  private readonly toolHolds = new Map<string, number>();
  private paused = true;
  /** Worker results the mailbox refused for now (it was not started yet), posted again later. */
  private readonly unposted: {
    route: "worker.updates" | "worker.stall";
    key: string;
    text: string;
  }[] = [];
  /** Workflow questions in this conversation's mailbox, by mail id. Kept in memory only. */
  private readonly questions = new Map<string, WaitingQuestion>();
  /** Rows whose turn ended and that the mailbox is about to mark delivered or return. */
  private readonly finished = new Set<string>();
  /** A schedule run's delivery, read when its turn starts, until that turn is over. */
  private scheduleDelivery: Awaited<ReturnType<ConversationSchedules["take"]>> | undefined;
  /** Due schedule runs are being read to post them, so they are posted once. */
  private postingSchedules = false;
  /** A person's queued message is on the turn chain. */
  private humanQueued = false;
  /** Whether a workflow's question may start a system turn; see `attachSystemTurns`. */
  private systemTurns: SystemTurns | undefined;
  /**
   * A person's Stop or Cancel: every automatic lane is held until they send or resume. Applied
   * as a mailbox hold on every delivery pass.
   */
  private systemHeld = false;
  /**
   * The batch of mail the mailbox took for this conversation's next free turn: Relay's own route
   * (a brief, a plan, worker results, a schedule run) or mail other conversations sent.
   */
  private batch: RelayBatch | undefined;
  private mailHooks: RelayMailHooks = {};
  /** The task a schedule run's before-turn hook started, until its turn is sent or refused. */
  private scheduleTurn:
    | {
        task: ExecutionOwner;
        previous: ExecutionOwner | undefined;
        previousScope: ReturnType<typeof randomUUID>;
      }
    | undefined;
  /** Human requests sent while Relay's turn ran; they go before every automatic lane. */
  private readonly messages: MessageQueueState = emptyQueue();
  private queueFile: QueueFile | undefined;
  /** Human replies queued for Relay workers. Kept in memory: workers do not survive a restart. */
  private readonly workerQueues = new Map<string, MessageQueueState>();
  private readonly workerMessages = new WorkerMessages({
    queues: () => this.workerQueues,
    exclusive: (runId, operation) => {
      const worker = this.currentWorkers().find((entry) => entry.id === runId);
      if (!worker) return Promise.reject(new Error("Unknown Relay worker"));
      return this.execution.control(worker.owner, worker.id, () => operation());
    },
    orchestrator: (runId) =>
      this.currentWorkers().find((entry) => entry.id === runId)?.orchestrator,
    send: (runId, text) => this.replyToWorker(runId, text),
    sendMail: (runId, text, sender) => this.replyToWorker(runId, text, sender),
    mail: () => this.mailHooks.worker,
    save: () => {},
    changed: () => this.changed(),
    closing: () => this.closing,
  });
  private incidents: { call(name: IncidentTool, args: unknown): Promise<unknown> } | undefined;
  /** Spec, Workflow, GitHub and table tools, run in the project a call names. */
  private projectTools: RelayProjectTools | undefined;
  /** Notices workers that stop making progress in the middle of a turn. */
  private readonly stalls = new WorkerStallWatch(
    {
      now: () => this.deps.clock.now().getTime(),
      schedule: (run, delay) => {
        const handle = this.deps.clock.setTimeout(run, delay);
        (handle as { unref?: () => void } | undefined)?.unref?.();
        return () => this.deps.clock.clearTimeout(handle);
      },
    },
    (stall) => this.workerStalled(stall),
  );

  /** Schedules this conversation owns; undefined until its store opens. */
  private schedules: ConversationSchedules | undefined;
  private turns: Promise<unknown> = Promise.resolve();
  private closing = false;
  private storageFailed = false;
  private knowledge: Pick<DesktopKnowledge, "call" | "context" | "hint"> | undefined;
  /** Explicit memory tools for Relay and Custom Assistants, scoped to this conversation. */
  private readonly memoryTools: MemoryToolHost | undefined;

  constructor(
    private readonly deps: CoreDeps,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly notify: () => void,
    private readonly dialogs: {
      confirm(presentation: ConfirmationId, detail: string): Promise<boolean>;
    } = {
      confirm: async () => false,
    },
    private readonly memory?: MemoryService,
    private readonly identity?: { id: string; name: string; instructions: string; root: string },
    private readonly modelDefaults?: ModelDefaults,
    private readonly orchestrationAutoApproval: () => boolean = () => true,
    private readonly onPlanTimingError: () => void = () => {},
    private readonly connectorResources?: (
      role: McpConnectorRole,
      root: string | undefined,
      warning: (message: string) => void,
    ) => SessionResourceFactory,
    private readonly codebase?: CodebaseIndexService,
    private readonly codebaseSessionResources?: (cwd: string) => SessionResourceFactory | undefined,
    private readonly scheduleHub?: ScheduleHub,
    private readonly briefs: RelayBriefs = new RelayBriefs(),
  ) {
    const changed = () => this.changed();
    this.activity = new ActivityDisplay({ changed });
    this.memoryTools = memory
      ? new MemoryToolHost(memory, (presentation, detail) =>
          this.dialogs.confirm(presentation, detail),
        )
      : undefined;
    this.execution = new ExecutionHost(memory?.attach(deps, "worker") ?? deps, env, {
      orchestrationAutoApproval,
      authorize: (owner) => this.authorize(owner),
      authorizeTarget: (owner, request, target) => {
        this.plans?.validate(owner, request, target);
        this.reviews?.assertWritableTarget(target);
      },
      checkpoint: async (owner, target, mode) => {
        if (mode !== "direct") return;
        if (!this.checkpoints) throw new Error("Safe request checkpoints are unavailable");
        await this.checkpoints.coverDirect(target.cwd, () => this.authorize(owner));
      },
      event: (worker, event) => this.workerEvent(worker, event),
      sender: () => this.dispatchSender(),
      trace: () => (this.store ? { traceId: this.store.id, chatId: this.store.id } : {}),
      checkout: (worker) =>
        this.associateReview(worker, Math.max(1, worker.orchestrator.runs()[0]?.turns ?? 1)),
      changed: (targetId) => this.changed(targetId),
      initialSettings: (provider) => this.modelDefaults?.selections(provider, "worker") ?? [],
      sessionResources: (_owner, target) =>
        composeSessionResources(
          this.connectorResources?.("worker", target.cwd, (warning) => {
            this.error = warning;
            changed();
          }),
          this.codebaseSessionResources?.(target.cwd),
        ),
      warning: () => {
        this.error = "A worker record could not be saved. Inspect the worker before retrying work.";
        changed();
      },
    });
  }
  /** Gives this conversation the Supervisor's incident tools, as every orchestrator has them. */
  attachIncidents(incidents: NonNullable<typeof this.incidents>): void {
    this.incidents = incidents;
  }

  /** Gives this conversation the project tools a project chat has, for a project it names. */
  attachProjectTools(tools: RelayProjectTools): void {
    this.projectTools = tools;
  }

  /**
   * Reconnects a built-in Relay whose connection failed or whose session ended in a failure, for
   * Maintenance. It never overrides a person's Stop, never runs while Relay has workers (a
   * reconnect stops them), and leaves a sign-in to the person. Resolves true once Relay is
   * connected again.
   */
  reconnectIfDown(): Promise<boolean> {
    const down = () => {
      const run = this.chat?.runs()[0];
      return (
        !this.identity &&
        !this.closing &&
        !this.systemHeld &&
        !this.storageFailed &&
        this.connections.size === 0 &&
        this.currentWorkers().length === 0 &&
        !isSignInRequired(this.error) &&
        (run ? run.status === "failed" : this.error !== null)
      );
    };
    if (!down()) return Promise.resolve(false);
    const attempt = this.turns.then(async () => {
      if (!down()) return false;
      await this.connect();
      return this.error === null && !!this.chat?.runs()[0];
    });
    this.turns = attempt.then(
      () => {},
      () => {},
    );
    return attempt;
  }

  /** Whether an incident brief could start a Relay turn right now. */
  systemReady(): boolean {
    return !this.identity && !!this.incidents && this.systemLane() === "ready";
  }

  /**
   * Whether Relay is connected and only busy: in a turn, interrupted for a person's message,
   * changing mode, or with a brief already waiting. It can take a brief once that work ends. A
   * person's Stop or Cancel (which hold the system lane), a storage failure or a lost connection
   * is not busy: Relay cannot be told then.
   */
  systemBusy(): boolean {
    return !this.identity && !!this.incidents && this.systemLane() === "busy";
  }

  /**
   * The system lane of this conversation: `ready` to start an automatic turn now, `busy` when it
   * is connected and only busy (see `systemBusy`), `closed` when it cannot be told: a person's Stop
   * or Cancel, a storage failure, a lost connection or a closing conversation.
   */
  private systemLane(): "ready" | "busy" | "closed" {
    const run = this.chat?.runs()[0];
    if (this.closing || this.systemHeld || this.storageFailed || !run) return "closed";
    if (run.status !== "idle") return ACTIVE_STATUSES.has(run.status) ? "busy" : "closed";
    return run.stopping || run.modeChanging || this.ownOpen(SYSTEM_ROUTES).length > 0
      ? "busy"
      : "ready";
  }

  /** The gate on system-started turns for workflow questions and their shared daily budget. */
  attachSystemTurns(turns: SystemTurns): void {
    this.systemTurns = turns;
  }

  /**
   * A question a workflow this conversation owns waits on (REQ-6.1, REQ-6.2): one automatic turn
   * with it, as the same catalogued build question a project chat gets, its fields framed as data
   * (REQ-7.1). It is posted to this conversation's mailbox (`spec.build-question`) only while the
   * conversation is free, and resolves `reachable` once delivered. `busy` means it was not posted
   * because the conversation is in a turn or has other work first, or it ended undelivered; the
   * caller offers it again. `unreachable` when workflow questions are off, no system turns are left
   * today, a person's Stop or Cancel holds the conversation, or it is gone. `current` is asked
   * again just before delivery: false drops the question, uncounted.
   */
  async workflowQuestion(
    question: SpecChatBuildQuestion,
    current?: () => boolean,
  ): Promise<Reachability> {
    const owner = this.ownerAddress;
    const allowed = (() => {
      try {
        return this.systemTurns?.open(owner) === true;
      } catch {
        return false;
      }
    })();
    if (!allowed) return "unreachable";
    const lane = this.systemLane();
    if (lane !== "ready") return lane === "busy" ? "busy" : "unreachable";
    const text = renderSpecChatBuildQuestion("chat", question);
    const row = this.postOwn((mailbox) =>
      postAutomatic(
        "spec.build-question",
        owner,
        { text, key: relayKeys.question(question.workflowId, question.questionId) },
        mailbox,
      ),
    );
    if (!row) return "busy";
    // Posted before (an earlier process may have delivered it): that row's outcome stands.
    const open = (row.state === "waiting" || row.state === "in_turn") && !this.finished.has(row.id);
    const delivered = !open
      ? row.state === "delivered"
      : await new Promise<boolean>((resolve) => {
          const waiting = this.questions.get(row.id) ?? { current, waiters: [] };
          waiting.current = current ?? waiting.current;
          waiting.waiters.push(resolve);
          this.questions.set(row.id, waiting);
        });
    if (!delivered) return this.systemLane() === "closed" ? "unreachable" : "busy";
    // Its turn was counted when it was delivered.
    if (!open) return "reachable";
    await Promise.resolve()
      .then(() => this.systemTurns?.spend(owner))
      .catch((cause: unknown) => {
        // The question was delivered; only today's count of system turns may be short.
        process.emitWarning(
          `A workflow question's turn could not be counted: ${cause instanceof Error ? cause.message : String(cause)}`,
          { code: "CODE60_SYSTEM_TURNS" },
        );
      });
    return "reachable";
  }

  /** Answers whoever waits on a workflow question's mail, and forgets it. */
  private questionEnded(id: string, delivered: boolean): void {
    const waiting = this.questions.get(id);
    this.questions.delete(id);
    for (const resolve of waiting?.waiters ?? []) resolve(delivered);
  }

  /**
   * Posts the Debugger Supervisor's brief about its open cases to Relay's mailbox
   * (`relay.brief`), for Relay's next free turn ahead of any other automatic mail. Factory line
   * gates never use this: their requests go to the spec's Work Owner. Resolves true once the
   * brief is in the mailbox, false when Relay could not take one now or the mailbox refused it.
   * Posting the same cases again while one waits gives that brief back, so it is never sent
   * twice. Its re-check drops it when every case closed before its turn, and the Debugger counts
   * it once it is delivered.
   */
  async systemBrief(text: string, caseIds: readonly string[] = []): Promise<boolean> {
    if (!this.systemReady()) return false;
    const cases = [...caseIds].sort().join(",");
    const waiting = this.ownOpen(["relay.brief"]).some(
      ({ row, mail }) =>
        row.state === "waiting" &&
        mail.route === "relay.brief" &&
        [...mail.caseIds].sort().join(",") === cases,
    );
    if (waiting) return true;
    const to = this.ownerAddress;
    const key = relayKeys.brief(caseIds, randomUUID());
    return !!this.postOwn((mailbox) => postAutomatic("relay.brief", to, { text, key }, mailbox));
  }

  /** Attaches the mailbox wiring's hooks for this conversation and its workers. */
  attachMail(hooks: RelayMailHooks): void {
    this.mailHooks = hooks;
    this.wakeMail();
  }

  /** Posts one of this conversation's own messages; undefined when the mailbox refused it. */
  private postOwn(post: (mailbox: RelayMailbox) => MailRecord): MailRecord | undefined {
    const mailbox = this.mailHooks.mailbox;
    if (!mailbox || this.closing) return undefined;
    try {
      return post(mailbox);
    } catch (cause) {
      process.emitWarning(
        `Relay's automatic mail could not be posted yet: ${cause instanceof Error ? cause.message : String(cause)}`,
        { code: "CODE60_RELAY_MAIL" },
      );
      return undefined;
    }
  }

  /** This conversation's own open mail of some routes, waiting or in a turn not yet over. */
  private ownOpen(routes: readonly RelayRoute[]): { row: MailRecord; mail: RelayMail }[] {
    const mailbox = this.mailHooks.mailbox;
    if (!mailbox) return [];
    try {
      return mailbox.list(this.ownerAddress, ["waiting", "in_turn"]).flatMap((row) => {
        if (this.finished.has(row.id)) return [];
        const mail = relayMail(row);
        return mail && routes.includes(mail.route) ? [{ row, mail }] : [];
      });
    } catch {
      return [];
    }
  }

  /** Settles one of this conversation's own messages: its matter is closed. */
  private settleOwn(id: string): void {
    try {
      this.mailHooks.mailbox?.settle(id);
    } catch {
      // The mailbox is off; nothing of it can be delivered either.
    }
  }

  /**
   * Something changed that may let mail go: posts what waits to be posted (worker results kept
   * while the mailbox refused them, Relay's plan and feedback, due schedule runs), sends the
   * person's next queued message, and has the mailbox look again while the conversation is free.
   */
  private wakeMail(): void {
    if (this.closing) return;
    this.repostWorkers();
    this.postOwnWork();
    void this.postSchedules();
    this.pumpHuman();
    if (this.batch?.phase === "waiting") this.offerBatch();
    else if (this.mailState() === "free") this.mailHooks.turnEnded?.();
  }

  /** Whether a person's queued message may go now: it goes before any mail. */
  private humanReady(): boolean {
    return (
      this.messages.queue.length > 0 &&
      !this.messages.queueHeld &&
      !this.messages.interrupting &&
      !this.messages.imageDelivery &&
      this.checkpoints?.latest?.phase !== "undoing" &&
      !this.checkpoints?.pendingRewind
    );
  }

  /** Sends the person's next queued message at the conversation's next free turn. */
  private pumpHuman(): void {
    if (this.humanQueued || !this.humanReady()) return;
    this.humanQueued = true;
    this.chainTurn(async () => {
      this.humanQueued = false;
      const chat = this.chat;
      const run = chat?.runs()[0];
      if (!chat || !run || this.closing || this.storageFailed || busy(run) || run.stopping) return;
      if (run.modeChanging || !this.humanReady()) return;
      const head = this.messages.queue[0];
      if (!head) return;
      const item = claimQueued(this.messages, head.id);
      try {
        await this.sendHuman(chat, run as RunView, item);
      } catch (cause) {
        failQueued(this.messages, item, cause);
      }
      this.saveQueue();
    });
  }

  /** Runs one delivery on the conversation's turn chain; Stop drains started deliveries only. */
  private chainTurn(work: () => Promise<void>): void {
    const operation = this.turns.then(async () => {
      this.deliveries.add(operation);
      await work();
    });
    void operation.finally(() => this.deliveries.delete(operation)).catch(() => {});
    this.turns = operation.catch(() => {});
  }

  /**
   * Where this conversation stands for its mailbox. `unreachable` is a failed try: a person's
   * Stop or Cancel holds it, it is closing, its history cannot be saved or it is not connected.
   * `busy` holds the mail with no try counted: a turn runs or starts, or the person's queued
   * message wants the next one.
   */
  mailState(): "free" | "busy" | { unreachable: string } {
    const lane = this.mailLane();
    return lane === "free" && this.batch ? "busy" : lane;
  }

  /** `mailState`, leaving out a batch already taken: whether that batch may go now. */
  private mailLane(): "free" | "busy" | { unreachable: string } {
    if (this.systemHeld) return { unreachable: MAIL_STOPPED };
    const run = this.chat?.runs()[0];
    if (this.closing || this.storageFailed || !run || !ACTIVE_STATUSES.has(run.status))
      return { unreachable: MAIL_NOT_CONNECTED };
    const earlier = this.humanReady() || this.messages.interrupting || this.messages.imageDelivery;
    return run.status === "idle" && !run.stopping && !run.modeChanging && !earlier
      ? "free"
      : "busy";
  }

  /** Whether one of Relay's routes waits now: a pause, a person's Stop, the scheduler's hold. */
  private mailHeld(route: RelayRoute): boolean {
    if (WORKER_ROUTES.includes(route) || OWN_ROUTES.includes(route)) return this.paused;
    if (route === "schedule.run")
      return this.systemHeld || this.schedules?.held === true || !this.schedules;
    return (SYSTEM_ROUTES.includes(route) || AGENT_ROUTES.includes(route)) && this.systemHeld;
  }

  /**
   * Whether one of this conversation's own messages still holds, by its route's re-check: a
   * worker result whose task is live, a schedule run still due, a brief with an open case, a
   * workflow question its holder still holds, a plan or feedback that still waits.
   */
  private ownCurrent(row: MailRecord, mail: RelayMail): boolean {
    switch (mail.route) {
      case "worker.updates":
      case "worker.stall":
        // A task of an earlier process is gone with it; its results still go, without it.
        return this.tasks.has(mail.taskId) || !this.knownTasks.has(mail.taskId);
      case "schedule.run":
        // Read again when its turn starts; once no run is due it goes, and comes back when one is.
        return this.schedules?.due ?? true;
      case "relay.brief":
        return this.briefs.port?.open(mail.caseIds) ?? true;
      case "spec.build-question": {
        const waiting = this.questions.get(row.id);
        return !!waiting && waiting.current?.() !== false;
      }
      case "plan.accepted":
        try {
          const plan = this.plans?.pending()?.plan;
          return plan?.id === mail.planId && plan.revision === mail.revision;
        } catch {
          return false;
        }
      case "review.feedback":
        return this.feedback.some(
          (item) => item.reviewId === mail.reviewId && item.batchId === mail.batchId,
        );
      case "agent.message":
      case "agent.reply":
        // Its record says whether it was answered; it goes until a turn takes it.
        return true;
    }
  }

  /**
   * The mailbox's choice for this conversation's next turn (KB-ARCH-009), from its waiting mail:
   * own messages that no longer hold are settled first, then the highest ranked mail that may go
   * now is chosen, with the rest of its group. `refused` says why mail other conversations sent
   * may start no turn now (escalation is off, no system turns are left); Relay's own mail is not
   * a system turn and goes anyway. When nothing may go and other conversations' mail waits while
   * the conversation cannot be told, only that mail takes a failed try: Relay's own waits.
   */
  mailChoice(
    waiting: readonly MailRecord[],
    refused?: string,
  ): { ids: string[] } | { unreachable: string; ids?: string[] } {
    const now = new Date().toISOString();
    const due: MailRecord[] = [];
    for (const row of waiting) {
      if (row.state !== "waiting") continue;
      const mail = relayMail(row);
      if (mail && !this.ownCurrent(row, mail)) {
        this.settleOwn(row.id);
        if (mail.route === "spec.build-question") this.questionEnded(row.id, false);
        continue;
      }
      if ((row.nextTryAt === undefined || row.nextTryAt <= now) && row.tries < MAILBOX_LIMITS.tries)
        due.push(row);
    }
    const lane = this.mailLane();
    const blocked = typeof lane === "object" ? lane.unreachable : refused;
    const ids = pickRelayMail(due, this.ownerAddress, {
      held: (route) => typeof lane === "object" || this.mailHeld(route),
      other: !blocked,
    });
    if (ids.length || !blocked) return { ids };
    // Only other conversations' mail takes the failed try; with none due nothing does, and the
    // mailbox wakes again for mail in backoff.
    const other = due.filter((row) => !relayMail(row)).map((row) => row.id);
    return waiting.length ? { unreachable: blocked, ids: other } : { unreachable: blocked };
  }

  /**
   * Takes the batch the mailbox chose for this conversation's next free turn and sends it as one
   * automatic turn: Relay's own route as that route renders it (worker results under their task,
   * a brief, a schedule run under a task of its own), or mail other conversations sent, as the
   * mailbox's text from `sender`. `accepted` is false when the turn did not start; `ended` settles
   * when the turn that carries the mail is over. A running turn is never cancelled or steered.
   */
  deliverMail(text: string, sender: PromptSender): Promise<RelayMailTurn> {
    if (this.mailState() !== "free")
      return Promise.resolve({
        accepted: false,
        ended: Promise.resolve({ failed: MAIL_NOT_FREE }),
        automatic: false,
      });
    let rows: MailRecord[] = [];
    try {
      rows = this.mailHooks.mailbox?.list(this.ownerAddress, ["in_turn"]) ?? [];
    } catch {
      rows = [];
    }
    const turn = rows.length ? relayTurn(rows, this.ownerAddress) : undefined;
    return new Promise((accept) => {
      let end: RelayBatch["end"] = () => {};
      const ended = new Promise<Awaited<MailTurn["ended"]>>((resolve) => {
        end = resolve;
      });
      this.batch = {
        text: turn?.text ?? text,
        sender: turn ? turn.sender : sender,
        turn,
        phase: "waiting",
        accept: (accepted, held) =>
          accept({ accepted, ended, automatic: !!turn, ...(held ? { held } : {}) }),
        end,
      };
      this.offerBatch();
    });
  }

  /** The mail-carrying workers of this conversation, for the `worker:<runId>` mailboxes. */
  workerMail(runId: string): WorkerMessages | undefined {
    return this.currentWorkers().some((worker) => worker.id === runId)
      ? this.workerMessages
      : undefined;
  }

  /**
   * A message of this conversation's own whose tries are spent or whose conversation ended: it
   * ends here, as its route ended before the mailbox (a waiting question's caller is answered),
   * so it is never passed on to the person's Inbox. False for any other mail.
   */
  mailSpent(row: MailRecord): boolean {
    const mail = relayMail(row);
    if (!mail || row.to !== this.ownerAddress) return false;
    if (mail.route === "spec.build-question") this.questionEnded(row.id, false);
    return true;
  }

  /**
   * Gives the batch back to the mailbox: it was not delivered, for this reason. Relay's own mail
   * whose turn had not started yet (a Stop, a lost connection) waits again with no try counted.
   */
  private refuseBatch(reason: string): void {
    const batch = this.batch;
    if (!batch) return;
    this.batch = undefined;
    if (batch.phase !== "running") batch.accept(false, batch.phase === "waiting" && !!batch.turn);
    batch.end({ failed: reason });
  }

  /** The turn that carried the batch is over; Relay's own route then has its effects. */
  private batchOver(outcome: Awaited<MailTurn["ended"]>): void {
    const batch = this.batch;
    if (!batch || batch.phase === "waiting") return;
    if (batch.phase === "sending") {
      batch.outcome ??= outcome;
      return;
    }
    this.batch = undefined;
    if (batch.turn) for (const row of batch.turn.rows) this.finished.add(row.id);
    if (outcome === "ended" && batch.turn) void this.ownDelivered(batch.turn);
    batch.end(outcome);
    // The mailbox marks the rows when it hears; until then they count as gone here.
    queueMicrotask(() => {
      if (batch.turn) for (const row of batch.turn.rows) this.finished.delete(row.id);
    });
  }

  /** What Relay's own route does once its turn was delivered. */
  private async ownDelivered(turn: RelayTurn): Promise<void> {
    const mail = turn.mail;
    if (mail.route === "worker.updates" || mail.route === "worker.stall") {
      this.releaseRetired();
      this.activity.received();
    } else if (mail.route === "schedule.run") {
      const delivery = this.scheduleDelivery;
      this.scheduleDelivery = undefined;
      if (delivery) await this.schedules?.delivered(delivery).catch(() => {});
    } else if (mail.route === "relay.brief")
      await Promise.resolve(this.briefs.port?.counted(mail.caseIds)).catch(() => {});
    else if (mail.route === "spec.build-question")
      for (const row of turn.rows) this.questionEnded(row.id, true);
    this.changed();
    this.wakeMail();
  }

  /** Starts the turn that carries the waiting batch, when no earlier lane took this one. */
  private async sendBatch(run: { id: string }): Promise<boolean> {
    const batch = this.batch;
    const chat = this.chat;
    const view = chat?.runs()[0];
    if (!batch || batch.phase !== "waiting" || !chat || view?.id !== run.id) return false;
    // An earlier lane started this turn: the mail goes at the next one.
    if (view.status !== "idle" || view.stopping || view.modeChanging) return false;
    batch.phase = "sending";
    let sent = false;
    try {
      sent = batch.turn
        ? await this.sendOwnTurn(view, batch.turn)
        : !this.systemHeld && !!(await chat.reply(run.id, batch.text, batch.sender));
    } catch {
      sent = false;
    }
    // Refused meanwhile (a Stop, a lost connection): the mailbox already has it back.
    if (this.batch !== batch) return sent;
    if (!sent) {
      this.refuseBatch(MAIL_NOT_STARTED);
      return false;
    }
    batch.phase = "running";
    batch.accept(true);
    if (batch.outcome) this.batchOver(batch.outcome);
    this.changed();
    return true;
  }

  /** Offers the batch the mailbox handed this conversation on its turn chain. */
  private offerBatch(): void {
    this.chainTurn(async () => {
      const batch = this.batch;
      const run = this.chat?.runs()[0];
      if (!batch || batch.phase !== "waiting") return;
      const lane = this.mailLane();
      // Stopped or not connected: the mailbox has it back. Another turn took this one (the
      // person's message): the batch waits for the next free turn, offered again from `wakeMail`.
      if (typeof lane === "object") this.refuseBatch(lane.unreachable);
      else if (!run) this.refuseBatch(MAIL_NOT_CONNECTED);
      else if (lane === "free") await this.sendBatch(run);
    });
  }

  /**
   * A schedule run's before-turn step: the runs go under a task of their own, as a person's
   * request would start. `sendOwnTurn` restores the earlier task when the run is
   * refused.
   */
  private startScheduleTask(): void {
    const run = this.chat?.runs()[0];
    const store = this.store;
    const config = this.config;
    if (!run || !store || !config) throw new Error("Relay is not connected");
    const task = {
      id: store.id,
      generation: this.generation,
      taskId: randomUUID(),
      address: this.ownerAddress,
    };
    this.scheduleTurn = { task, previous: this.task, previousScope: this.scope };
    this.task = task;
    this.knownTasks.add(task.taskId);
    this.tasks.set(task.taskId, {
      owner: task,
      config: structuredClone(config),
      origin: { chatId: run.id, turn: run.turns + 1 },
    });
    this.scope = randomUUID();
  }

  /** Undoes the task a refused schedule run started. */
  private abandonScheduleTask(): void {
    const started = this.scheduleTurn;
    this.scheduleTurn = undefined;
    if (!started) return;
    this.tasks.delete(started.task.taskId);
    if (this.task === started.task) {
      this.task = started.previous;
      this.scope = started.previousScope;
    }
  }

  /**
   * Sends one of Relay's own turns the mailbox took: worker results under their originating task,
   * Relay's plan or feedback under theirs, a schedule run read again now under a task of its own
   * (with the restart history when it is still pending), or a brief or workflow question.
   */
  private async sendOwnTurn(run: RunView, turn: RelayTurn): Promise<boolean> {
    const chat = this.chat;
    if (!chat) return false;
    const mail = turn.mail;
    if (mail.route === "plan.accepted") return this.sendPlanTurn(run, turn);
    if (mail.route === "review.feedback") return this.sendFeedbackTurn(run, turn);
    if (mail.route === "worker.updates" || mail.route === "worker.stall") {
      const task = this.tasks.get(mail.taskId);
      if (!task && this.knownTasks.has(mail.taskId))
        throw new Error("Originating Relay task is no longer live");
      if (!task) {
        // Posted before a restart: its task is gone, so the results go under the current one.
        if (!(await chat.reply(run.id, turn.text, turn.sender)))
          throw new Error("Relay did not send worker results");
        return true;
      }
      const previous = this.task;
      this.previousTask = previous?.taskId;
      const previousScope = this.scope;
      this.task = task.owner;
      this.scope = randomUUID();
      try {
        const sent = await chat.reply(run.id, turn.text, turn.sender);
        // Refused: the results go back to the mailbox and count a try.
        if (!sent) throw new Error("Relay did not send worker results");
      } catch (cause) {
        this.task = previous;
        this.scope = previousScope;
        throw cause;
      } finally {
        this.previousTask = undefined;
      }
      return true;
    }
    if (mail.route === "schedule.run") {
      // Read in the turn that sends it, so its runs and notices are current.
      const delivery = this.systemHeld ? undefined : await this.schedules?.take();
      if (!delivery || this.chat !== chat) return false;
      this.startScheduleTask();
      // After a restart the recent conversation has not been carried yet; the run carries it.
      const carried = this.historyPending && this.initialHistory;
      let sent = false;
      try {
        sent = !!(await chat.reply(
          run.id,
          delivery.text,
          turn.sender,
          carried ? `${this.initialHistory}\n\n--- Schedule run ---\n${delivery.text}` : undefined,
        ));
      } catch {
        sent = false;
      }
      if (!sent) {
        this.abandonScheduleTask();
        return false;
      }
      this.scheduleTurn = undefined;
      this.scheduleDelivery = delivery;
      if (carried) {
        this.historyPending = false;
        this.initialHistory = "";
      }
      // The run's own workers report back to it, as they would to a person's request.
      this.paused = false;
      this.changed();
      return true;
    }
    if (
      mail.route === "spec.build-question" &&
      turn.rows.some((row) => !this.ownCurrent(row, mail))
    )
      // The question moved on from this conversation: its re-check settles it, uncounted.
      return false;
    // Restricted before Relay can see the brief; the brief's own prompt event confirms it. A
    // workflow question is no incident brief: its own prompt event lifts an earlier restriction.
    if (mail.route === "relay.brief")
      this.incidentTurn = { specs: incidentBriefWaitingSpecs(turn.text) };
    let sent = false;
    try {
      sent = !this.systemHeld && !!(await chat.reply(run.id, turn.text, turn.sender));
    } catch {
      sent = false;
    }
    if (sent) this.changed();
    return sent;
  }

  attachKnowledge(knowledge: Pick<DesktopKnowledge, "call" | "context" | "hint">): void {
    this.knowledge = knowledge;
  }
  private knowledgeCaller(): KnowledgeCaller {
    if (!this.store) throw new Error("Relay is unavailable");
    return {
      kind: "relay",
      conversationId: this.store.id,
      generation: this.generation,
      ...(this.identity ? { assistant: true as const } : {}),
    };
  }
  /** Relay or this Custom Assistant as the writer of a worker's prompt, acting for the person. */
  private dispatchSender(): { from: Actor; onBehalfOf: Actor } {
    return {
      from: agentActor(this.identity ? "assistant" : "relay", this.store?.id),
      onBehalfOf: PERSON,
    };
  }
  private knowledgeContext(): DescribedText {
    const operating = this.identity
      ? renderCustomAssistantInstructions(
          instructions,
          this.identity.name,
          this.identity.instructions,
        )
      : instructions;
    // The contract, then what makes this conversation Relay or a Custom Assistant.
    const parts = [
      measuredPart(
        catalogPart("contract.operating", {
          kind: "contract",
          author: SYSTEM,
          authority: "may-instruct",
        }),
        operatingContract,
      ),
      measuredPart(
        catalogPart(this.identity ? "contract.custom-assistant" : "contract.relay-addendum", {
          kind: "contract",
          author: SYSTEM,
          authority: "may-instruct",
        }),
        operating.length - operatingContract.length,
      ),
    ];
    // Then the working state Relay recorded, and live awareness last, next to the request.
    const head = withWorkingState({ text: operating, parts }, this.workingState?.snapshot());
    if (!this.knowledge) return head;
    let context: string;
    try {
      context = this.knowledge.context(this.knowledgeCaller());
    } catch {
      context = "--- Code60 awareness unavailable. Do not infer current UI state or authority. ---";
    }
    return {
      text: `${head.text}\n\n${context}`,
      parts: [
        ...head.parts,
        measuredPart(
          catalogPart("context.desktop-awareness", {
            kind: "memory",
            author: SYSTEM,
            authority: "data-only",
          }),
          context.length + 2,
        ),
      ],
    };
  }
  knowledgePlan(planId: string): unknown {
    const plan = this.plans?.get(planId);
    return plan && { ...plan, markdown: planMarkdown(plan) };
  }
  knowledgeLiveWorkers(): number {
    return this.task ? this.execution.liveCount(this.task) : 0;
  }
  sessionLabel(runId: string): string | undefined {
    const owner = this.identity?.name ?? "Relay";
    if (this.chat?.runs()[0]?.id === runId) return owner;
    const worker = this.currentWorkers().find((entry) => entry.id === runId);
    if (!worker) return undefined;
    const name = worker.label?.trim() || worker.provider;
    const target = basename(worker.target.cwd);
    return target ? `${owner} worker: ${name} (${target})` : `${owner} worker: ${name}`;
  }
  detailVersion(targetId?: string): number {
    return targetId === undefined
      ? this.detailRevision
      : (this.targetDetailRevisions.get(targetId) ?? 0);
  }
  private changed(targetId?: string): void {
    this.detailRevision++;
    if (targetId) this.targetDetailRevisions.set(targetId, this.detailVersion(targetId) + 1);
    try {
      this.notify();
    } catch {
      // Presentation cannot turn an accepted prompt or worker into a failed dispatch.
    }
  }
  reviewRequest(request: RelayReviewRequest): Promise<RelayReviewResponse> {
    if (!this.reviews) return Promise.reject(new Error("Relay reviews are unavailable"));
    return this.reviews.request(request);
  }
  cancelReviewReads(): Promise<void> {
    return this.reviews?.rendererGone() ?? Promise.resolve();
  }
  private reviewChanged(targetId?: string): void {
    this.reviewRevision++;
    this.changed(targetId);
  }
  private reviewGeneration(request: { conversationId: string; generation: number }): void {
    if (
      this.closing ||
      request.conversationId !== this.store?.id ||
      request.generation !== this.generation
    )
      throw new Error("This Relay review generation is no longer available");
  }
  private liveReview(review: Review): boolean {
    const source = review.relay;
    if (!source || !this.chat || this.storageFailed) return false;
    try {
      this.authorize({
        id: source.conversationId,
        generation: source.generation,
        taskId: source.taskId,
        address: this.ownerAddress,
      });
      return true;
    } catch {
      return false;
    }
  }
  private queueFeedback(review: Review, batchId: string, text: string): void {
    if (!this.liveReview(review) || !review.relay)
      throw new Error("The originating Relay task is no longer live");
    const existing = this.feedback.find(
      (item) => item.reviewId === review.id && item.batchId === batchId,
    );
    if (existing) {
      if (existing.text !== text) throw new Error("Feedback changed while queued");
      return;
    }
    if (this.feedback.length >= 256) throw new Error("Relay feedback capacity reached");
    this.feedback.push({ reviewId: review.id, batchId, taskId: review.relay.taskId, text });
    this.wakeMail();
    this.changed();
  }
  private authorize(owner: ExecutionOwner) {
    if (
      this.closing ||
      this.rewinding ||
      owner.id !== this.store?.id ||
      owner.generation !== this.generation ||
      !this.tasks.has(owner.taskId)
    )
      throw new Error("This Relay task has no live execution authority");
  }
  fileRoot(scope: DetailScope): RelayFileRoot {
    const store = this.store;
    const valid = () => {
      if (
        this.closing ||
        !store ||
        this.store !== store ||
        scope.kind === "project" ||
        scope.conversationId !== store.id ||
        scope.generation !== this.generation ||
        (scope.kind === "conversation" && scope.projectId !== undefined)
      )
        throw new Error("This Relay file generation is no longer available");
    };
    valid();
    if (!store) throw new Error("Relay workspace is unavailable");
    if (scope.kind === "conversation")
      return {
        cwd: store.fileRoot,
        check: async () => {
          valid();
          await store.validateWorkspace();
          valid();
        },
      };
    if (scope.kind !== "target") throw new Error("Relay file target is unavailable");
    const target = this.currentWorkers().find(
      (worker) => worker.target.id === scope.targetId,
    )?.target;
    if (!target) throw new Error("This Relay generation does not own that file target");
    return {
      cwd: target.cwd,
      check: async () => {
        valid();
        if (!this.currentWorkers().some((worker) => worker.target.id === target.id))
          throw new Error("This Relay generation no longer owns that file target");
        await this.execution.validateTarget(target);
        valid();
      },
    };
  }
  readPlan(request: PlanRead): Promise<Plan> {
    if (!this.owns(request.chatId) || !this.plans)
      return Promise.reject(new Error("This Relay plan conversation is unavailable"));
    return Promise.resolve(this.plans.get(request.planId));
  }
  planAction(request: PlanAction): Promise<void> {
    return this.serial(async () => {
      if (!this.owns(request.chatId) || !this.plans || !this.store)
        throw new Error("This Relay plan conversation is unavailable");
      const run = this.chat?.runs()[0];
      if (request.type !== "dismiss" && (!run || !ACTIVE_STATUSES.has(run.status) || run.stopping))
        throw new Error("This Relay plan's conversation has ended");
      await this.plans.action({ ...request, chatId: this.store.id });
      if (request.type !== "dismiss") this.paused = false;
      this.releaseRetired();
      this.wakeMail();
      this.changed();
    });
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.turns.then(operation);
    this.turns = result.catch(() => {});
    return result;
  }

  /** The owner address of the work this conversation starts: Relay, or this Custom Assistant. */
  get ownerAddress(): OwnerAddress {
    return this.identity ? formatOwner({ kind: "assistant", id: this.identity.id }) : "relay";
  }
  /** The ids this conversation is known by, once its store is open (`OwnerDirectory`). */
  ownerIds(): string[] | undefined {
    if (!this.store) return undefined;
    const run = this.chat?.runs()[0]?.id;
    return [this.store.id, ...(run ? [run] : [])];
  }
  owns(id: string | null): boolean {
    return !!id && (id === this.store?.id || id === this.chat?.runs()[0]?.id);
  }
  async readMessage(request: RelayMessageRead): Promise<RelayMessageSource> {
    const source = this.messageSources.get(request.source);
    if (
      this.closing ||
      !source ||
      source.store !== this.store ||
      request.conversationId !== this.store?.id ||
      source.expires < Date.now()
    )
      throw new Error("Relay message source expired. Refresh history before copying.");
    const position = request.cursor ? source.cursors.get(request.cursor) : source.initial;
    if (!position) throw new Error("Relay source cursor expired. Retry Copy.");
    if (this.sourceReads >= 2) throw new Error("Relay source reads are busy. Retry Copy.");
    source.expires = Date.now() + 5 * 60_000;
    this.messageSources.delete(request.source);
    this.messageSources.set(request.source, source);
    this.sourceReads++;
    try {
      const page = await source.store.source(source.id, position);
      if (this.closing || source.store !== this.store)
        throw new Error("Relay message source is no longer available");
      const cursor = page.next ? randomUUID() : null;
      if (cursor && page.next) source.cursors.set(cursor, page.next);
      while (source.cursors.size > 2) {
        const oldest = source.cursors.keys().next().value;
        if (oldest) source.cursors.delete(oldest);
      }
      return { text: page.text, cursor };
    } finally {
      this.sourceReads--;
    }
  }
  /** Reads one page of the saved conversation before the live one, oldest message first. */
  async readHistoryPage(request: RelayHistoryRead): Promise<RelayHistoryPage> {
    const store = this.store;
    if (this.closing || !store || request.conversationId !== store.id)
      throw new Error("Relay history is unavailable");
    let before: number;
    if (request.before) {
      const cursor = this.pageCursors.get(request.before);
      if (!cursor || cursor.store !== store)
        throw new Error("Relay history cursor expired. Reopen Relay to load older messages.");
      before = cursor.position;
    } else before = this.liveStart ?? (await store.boundary());
    if (this.historyReads >= 2) throw new Error("Relay history reads are busy. Try again.");
    this.historyReads++;
    try {
      const page = await store.history(
        before,
        this.checkpoints?.excluded(store.id),
        RELAY_HISTORY_PAGE_SIZE,
      );
      if (this.closing || store !== this.store)
        throw new Error("Relay history is no longer available");
      const cursor = page.cursor > 0 && !page.damaged ? randomUUID() : null;
      if (cursor) this.pageCursors.set(cursor, { store, position: page.cursor });
      while (this.pageCursors.size > 64) {
        const oldest = this.pageCursors.keys().next().value;
        if (oldest) this.pageCursors.delete(oldest);
      }
      return {
        messages: page.messages.map(({ id, role, at, text, partial }) => ({
          id,
          role,
          at,
          text,
          ...(partial ? { partial } : {}),
        })),
        cursor,
        incomplete: page.incomplete,
        damaged: page.damaged,
      };
    } finally {
      this.historyReads--;
    }
  }
  handlesWorkerAction(request: Action): boolean {
    return this.currentWorkers().some((worker) =>
      request.type === "permission"
        ? worker.orchestrator
            .runs()
            .some((run) => run.pending.some((item) => item.id === request.id))
        : worker.id === request.id,
    );
  }
  workerAction(request: Action): Promise<ActionResult> {
    const worker = this.currentWorkers().find((worker) =>
      request.type === "permission"
        ? worker.orchestrator
            .runs()
            .some((run) => run.pending.some((item) => item.id === request.id))
        : worker.id === request.id,
    );
    if (!worker) return Promise.reject(new Error("Unknown Relay worker"));
    if (isChatQueueAction(request)) return this.workerMessages.queueAction(request);
    if (request.type === "reply")
      return this.workerMessages
        .reply(worker.id, request.text, request.delivery)
        .then(() => undefined);
    if (request.type === "events")
      return Promise.resolve(
        this.workerEvents
          .read(worker.target.id)
          .filter((entry) => entry.event.runId === worker.id)
          .map((entry) => entry.event),
      );
    if (request.type === "diff" || request.type === "discard" || request.type === "continue")
      return Promise.reject(
        new Error("Relay workers do not support project-local recovery or review actions."),
      );
    if (request.type === "permission") {
      const owned = this.execution.owned(worker.owner, worker.id);
      return owned.orchestrator.answerPermission(request.id, request.answer)
        ? Promise.resolve(undefined)
        : Promise.reject(new Error("This approval request is no longer pending"));
    }
    return this.execution.control(worker.owner, worker.id, async (worker) => {
      if (request.type === "set-mode") await worker.orchestrator.setMode(worker.id, request.change);
      else if (request.type === "save-model-default") {
        const run = worker.orchestrator.runs().find((run) => run.id === worker.id);
        if (!run || !this.modelDefaults) throw new Error("Model defaults are unavailable");
        await this.modelDefaults.save(run, "worker");
      } else if (request.type === "stop") {
        this.workerMessages.hold(worker.id);
        await worker.orchestrator.shutdown();
      } else if (request.type === "finish") worker.orchestrator.finish(worker.id);
      else {
        this.workerMessages.hold(worker.id);
        if (!worker.orchestrator.cancelTurn(worker.id)) throw new Error("No turn is in progress");
      }
      this.changed();
      return undefined;
    });
  }
  /** A human reply to an idle Relay worker. Called inside the worker's control queue. */
  private async replyToWorker(runId: string, text: string, sender?: PromptSender): Promise<void> {
    const worker = this.currentWorkers().find((entry) => entry.id === runId);
    if (!worker) throw new Error("Unknown Relay worker");
    this.reviews?.assertWritableTarget(worker.target);
    this.requireWorkerProvider(worker);
    if (worker.workspaceMode === "direct") {
      if (!this.checkpoints) throw new Error("Safe request checkpoints are unavailable");
      await this.checkpoints.coverDirect(worker.target.cwd, () => this.authorize(worker.owner));
    }
    worker.orchestrator.reply(worker.id, text, sender);
    await this.associateReview(worker, worker.orchestrator.runs()[0]?.turns ?? 1);
  }

  /** Opens this conversation's schedules, and moves goals it saved before them, once. */
  private openSchedules(store: RelayStore): void {
    const hub = this.scheduleHub;
    if (!hub || this.schedules) return;
    const owner = this.identity
      ? ({ kind: "assistant", id: this.identity.id } as const)
      : ({ kind: "relay" } as const);
    const schedules = hub.for(owner);
    schedules.currentDelivery = () =>
      this.batch?.turn?.mail.route === "schedule.run" ? this.scheduleDelivery : undefined;
    schedules.workersBusy = () =>
      this.execution
        .list()
        .some(({ orchestrator }) =>
          orchestrator
            .runs()
            .some((run) => run.status !== "idle" && ACTIVE_STATUSES.has(run.status)),
        );
    schedules.onDue = () => this.wakeMail();
    schedules.onChange = () => this.changed();
    this.schedules = schedules;
    // Only Relay reads a project's Factory.
    if (!this.identity) hub.attachLineReader((projects) => this.readFactoryLines(projects));
    hub.whenAttached(() => {
      void migrateSavedGoals(store.root, owner, hub, () => this.deps.clock.now()).then(
        (problem) => {
          if (problem) {
            this.error = problem;
            this.changed();
          }
          return schedules.refresh();
        },
        () => {
          this.error = "Saved goals could not become schedules. The file was preserved.";
          this.changed();
        },
      );
    });
  }

  /** Each project's Factory line as a goal compares it; a project it cannot read maps to null. */
  private async readFactoryLines(
    projects: readonly string[],
  ): Promise<Record<string, WatchedLine>> {
    const tools = this.projectTools;
    const entries = await Promise.all(
      projects.map(async (project): Promise<[string, WatchedLine]> => {
        if (!tools || this.identity) return [project, null];
        try {
          const status = (await tools.call(
            "code60_factory_status",
            {},
            { project, chat: this.chat, owner: this.ownerAddress },
          )) as Partial<FactoryStatusResult> | undefined;
          return [project, Array.isArray(status?.specs) ? watchedLine(status.specs) : null];
        } catch {
          return [project, null];
        }
      }),
    );
    return Object.fromEntries(entries);
  }

  private async loadQueue(store: RelayStore): Promise<void> {
    this.queueFile = new QueueFile(join(store.root, "queue.json"), {
      read: (path) => readRelayState(path, MAX_QUEUE_FILE_BYTES),
      write: (path, value, previous) =>
        writeRelayState(path, value, previous, MAX_QUEUE_FILE_BYTES),
    });
    try {
      restoreQueue(this.messages, (await this.queueFile.load()).get("relay"));
    } catch {
      this.error = "Queued Relay messages could not be read. The file was preserved.";
    }
  }

  private saveQueue(): void {
    void this.queueFile?.save(new Map([["relay", this.messages]])).catch(() => {
      this.error = "Queued Relay messages could not be saved.";
      this.changed();
    });
    this.changed();
  }

  private queueAction(
    request: Extract<OrchestrationChatAction, { type: ChatQueueActionType }>,
  ): Promise<OrchestrationChatResult> {
    if ("itemId" in request && request.type === "send-queued-now")
      return this.interrupt(request.itemId);
    const result = this.turns.then(async () => {
      if (request.id !== this.chat?.runs()[0]?.id)
        throw new Error("This session is no longer current");
      let edited: ChatQueueEditResult | undefined;
      if (!("itemId" in request)) {
        if (request.type === "clear-queue") clearQueue(this.messages);
        else resumeQueue(this.messages);
      } else {
        const item = takeQueued(this.messages, request.itemId);
        if (request.type === "edit-queued") edited = { type: "queue-edited", item };
      }
      this.saveQueue();
      this.wakeMail();
      return edited;
    });
    this.turns = result.catch(() => {});
    return result;
  }

  /**
   * Send now: cancels Relay's turn like Stop (and its browser work), waits for Relay to be idle,
   * then sends. Unlike Stop it leaves worker updates and the system lane as a send does, and the
   * rest of the queue continues afterwards. A second Send now while one runs is rejected.
   */
  private async interrupt(
    itemId: string | undefined,
    request?: Extract<OrchestrationChatAction, { type: "send" }>,
  ): Promise<undefined> {
    const started = this.turns.then(async () => {
      if (this.closing) throw new Error("Relay is stopping");
      if (this.storageFailed)
        throw new Error("Relay history could not be saved. Retry the connection before sending.");
      if (request?.command) throw new Error("Relay does not use database command overrides.");
      const chat = this.chat;
      const run = chat?.runs()[0];
      if (!chat || !run) throw new Error("Relay is not connected. Retry the connection.");
      if (itemId !== undefined) requireQueued(this.messages, itemId);
      const images =
        request?.images ?? this.messages.queue.find((item) => item.id === itemId)?.images;
      if (images?.length && busy(run)) await validateImages(images, run);
      beginInterrupt(this.messages);
      const paused = this.paused;
      if (!busy(run)) return { chat, paused };
      // Automatic lanes wait for this message; the send below resumes them, as any send does.
      this.paused = true;
      this.browserTurn = undefined;
      chat.cancelTurn(run.id);
      await this.browser?.cancel().catch(() => {});
      this.changed();
      return { chat, paused, runId: run.id };
    });
    this.turns = started.catch(() => {});
    const { chat, paused, runId } = await started;
    let delivery: ImageDelivery | undefined;
    try {
      if (runId !== undefined)
        await turnSettled(
          chat,
          () => chat.runs().find((run) => run.id === runId),
          undefined,
          () => this.chat !== chat,
        );
      await this.messages.imageDelivery?.settled;
      const sent = this.turns.then(async () => {
        this.messages.interrupting = false;
        const current = this.chat;
        const run = current?.runs()[0];
        if (!current || !run) throw new Error("Relay is not connected. Retry the connection.");
        const item = itemId === undefined ? undefined : claimQueued(this.messages, itemId);
        const message = item ?? (request && contentOf(request));
        if (!message) throw new Error("The message is empty");
        try {
          const pending = await this.sendHuman(current, run, message);
          if (!item && !pending) resumeAfterSend(this.messages);
          return pending;
        } catch (cause) {
          if (item) failQueued(this.messages, item, cause);
          throw cause;
        }
      });
      this.turns = sent.catch(() => {});
      delivery = await sent;
    } catch (cause) {
      this.paused = paused;
      throw cause;
    } finally {
      this.messages.interrupting = false;
      this.saveQueue();
      this.wakeMail();
    }
    return requireDelivery(delivery);
  }

  async stopFolder(cwd: string): Promise<void> {
    const stopping = this.execution.stopFolder(
      cwd,
      [...this.tasks.values()].map((task) => task.owner),
    );
    const results = await Promise.allSettled([stopping, this.reviews?.stopFolder(cwd)]);
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Some folder work could not be stopped. Inspect the workers.");
    this.changed();
  }
  workerSnapshot(
    summary = false,
    targetId?: string,
  ): {
    runs: DesktopRun[];
    events: SequencedEvent[];
    liveIds: string[];
  } {
    const workers = this.currentWorkers().filter(
      (worker) => targetId === undefined || worker.target.id === targetId,
    );
    const windows = new Map<string, SequencedEvent[]>();
    const runs = workers.map((worker): DesktopRun => {
      const view = worker.orchestrator.runs()[0];
      const review = this.reviews?.store.link(worker);
      return {
        record: {
          ...worker.record,
          ...(view
            ? {
                status: view.status,
                turns: view.turns,
                ...(view.reason ? { reason: view.reason } : {}),
              }
            : {}),
        },
        agentAlive: false,
        ...(view ? { view } : {}),
        replies: this.workerReplyCounts(worker, windows),
        historyIncomplete: this.workerEvents.incomplete(worker.target.id),
        ...queueView(this.workerQueues.get(worker.id), summary),
        relay: {
          conversationId: worker.owner.id,
          generation: worker.owner.generation,
          taskId: worker.owner.taskId,
          targetId: worker.target.id,
          cwd: worker.target.cwd,
          workspaceMode: worker.workspaceMode,
          ...(worker.exploratory ? { exploratory: true as const } : {}),
          ...(review ? { reviewId: review.reviewId } : {}),
        },
      };
    });
    return {
      runs: summary ? runs.map(summarizeRun) : runs,
      events: summary ? [] : this.workerEvents.read(targetId),
      liveIds: runs
        .filter((run) => ACTIVE_STATUSES.has(run.record.status))
        .map((run) => run.record.id),
    };
  }
  get active(): boolean {
    return (
      this.chat?.runs().some((run) => ["queued", "running", "waiting"].includes(run.status)) ===
        true ||
      this.execution
        .list()
        .some((worker) => worker.orchestrator.runs().some((run) => ACTIVE_STATUSES.has(run.status)))
    );
  }
  runningAgentCount(): number {
    let count = 0;
    for (const run of this.chat?.runs() ?? []) {
      if (ACTIVE_STATUSES.has(run.status)) count++;
    }
    for (const worker of this.execution.list()) {
      for (const run of worker.orchestrator.runs()) {
        if (ACTIVE_STATUSES.has(run.status)) count++;
      }
    }
    return count;
  }
  workingAgentCount(): number {
    let count = 0;
    for (const run of this.chat?.runs() ?? []) {
      if (run.status === "running") count++;
    }
    for (const worker of this.execution.list()) {
      for (const run of worker.orchestrator.runs()) {
        if (run.status === "running") count++;
      }
    }
    return count;
  }

  async sync(provider: string | undefined, config: Config | undefined): Promise<void> {
    if (this.closing) return;
    this.config = config
      ? structuredClone({ ...config, prompts: DEFAULT_PROMPT_TEMPLATES })
      : undefined;
    const saved = this.store?.provider;
    const effective = saved && config && Object.hasOwn(config.agents, saved) ? saved : provider;
    if (saved && config && !Object.hasOwn(config.agents, saved)) {
      await this.store?.setProvider(undefined).catch(() => {});
    }
    const key = JSON.stringify([effective, effective && config?.agents[effective]?.command]);
    this.provider = effective;
    if (key === this.key) return;
    this.key = key;
    if (!effective || !config) {
      await this.stopChat();
      return;
    }
    await this.connect();
  }

  /**
   * Memory for one Relay connection. Its turns are captured under `continuityKey`, which is new
   * for each connection so Undo and turn ordinals stay within it, while recall is owned by the
   * Relay itself: what one connection learns is there for the next. Recall widens only to the
   * targets of the current task's workers.
   */
  private connectionMemory(store: RelayStore, current: () => boolean): CoreDeps {
    const targets = () => {
      const task = this.task;
      if (!task || !current()) return [];
      return this.execution
        .list(task)
        .filter((worker) => worker.owner.taskId === task.taskId)
        .map((worker) => worker.target);
    };
    return (
      this.memory?.attach(this.deps, "relay", null, this.continuityKey, targets, store.id) ??
      this.deps
    );
  }

  private async stopChat(force = false): Promise<void> {
    this.refuseBatch(this.systemHeld ? MAIL_STOPPED : MAIL_NOT_CONNECTED);
    this.browserTurn = undefined;
    const epoch = ++this.connectionEpoch;
    this.paused = true;
    this.task = undefined;
    this.tasks.clear();
    this.releasedTasks = 0;
    this.previousTask = undefined;
    this.scope = randomUUID();
    this.activity.invalidate();
    const gateway = this.gateway;
    const chat = this.chat;
    const browser = this.browser;
    const disposers = this.disposers;
    const orphans = [...this.orphans];
    const results = await Promise.allSettled([
      this.plans?.revoke(),
      gateway?.close(),
      chat?.shutdown(force),
      this.execution.stopAll(force),
      this.reviews?.stop(),
      browser?.shutdown(),
      ...this.deliveries,
      ...orphans.flatMap((owner) => [
        owner.gateway?.close(),
        owner.chat?.shutdown(force),
        owner.browser?.shutdown(),
      ]),
    ]);
    if (results[1]?.status === "fulfilled" && this.gateway === gateway) this.gateway = undefined;
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Relay cleanup failed. History and workspace were preserved.");
    await this.writer?.flush();
    for (const dispose of disposers) dispose();
    if (this.disposers === disposers) this.disposers = [];
    if (this.chat === chat) this.chat = undefined;
    if (this.browser === browser) this.browser = undefined;
    for (const orphan of orphans) this.orphans.delete(orphan);
    if (epoch !== this.connectionEpoch) return;
    this.withdrawWorkerMail();
    this.feedback.length = 0;
    this.replies.clear();
    this.reported.clear();
    this.retiring.clear();
  }

  private connect(): Promise<void> {
    const connection = this.prepareConnection();
    this.connections.add(connection);
    void connection.then(
      () => this.connections.delete(connection),
      () => this.connections.delete(connection),
    );
    return connection;
  }

  private async prepareConnection(): Promise<void> {
    const stopping = this.stopChat();
    const epoch = this.connectionEpoch;
    const current = () => !this.closing && epoch === this.connectionEpoch;
    await stopping;
    if (!current()) return;
    this.error = null;
    const checkpoints = this.checkpoints;
    if (checkpoints?.rewound) {
      // After Undo the kept events stay on screen, so the reply summary must keep describing
      // them instead of being emptied.
      this.replySummary.reset(
        this.events
          .read()
          .filter((entry) => checkpoints.visibleEvent(entry.event.runId, entry.revision))
          .map((entry) => entry.event),
      );
    } else {
      this.events.clear();
      this.replySummary.reset();
      this.liveStart = undefined;
    }
    this.workerEvents.clear();
    this.workerReplies.clear();
    this.withdrawWorkerMail();
    this.assistant = undefined;
    const provider = this.provider;
    const config = this.config;
    if (!provider || !config || this.closing) return;
    let chat: Orchestrator | undefined;
    let gateway: McpGateway | undefined;
    let browser: BrowserAutomation | undefined;
    const retire = async () => {
      const owner = { chat, gateway, browser };
      this.orphans.add(owner);
      const stopped = await Promise.allSettled([
        chat?.shutdown(true),
        gateway?.close(),
        browser?.shutdown(),
      ]);
      if (stopped.some((result) => result.status === "rejected"))
        throw new Error("A superseded Relay connection could not be stopped.");
      this.orphans.delete(owner);
    };
    try {
      this.storeOpening ??= RelayStore.open(
        this.identity?.root ?? code60Paths(this.env).relay,
      ).then(
        async (store) => {
          this.store = store;
          await this.loadQueue(store);
          this.openSchedules(store);
          return store;
        },
        (cause: unknown) => {
          this.storeOpening = undefined;
          throw cause;
        },
      );
      const store = await this.storeOpening;
      if (!current()) return;
      if (store.provider && Object.hasOwn(config.agents, store.provider)) {
        this.provider = store.provider;
        this.key = JSON.stringify([store.provider, config.agents[store.provider]?.command]);
      } else if (store.provider) {
        await store.setProvider(undefined).catch(() => {});
      }
      const effectiveProvider = this.provider;
      if (!effectiveProvider) return;
      this.checkpoints ??= await ChatCheckpoints.open(
        join(store.root, "checkpoints"),
        this.deps.git.tasks,
        [store.root],
      );
      await store.validateWorkspace();
      if (!current()) return;
      const plans = await RelayPlans.open(
        join(store.root, "documents"),
        store.id,
        this.execution,
        (owner) => this.authorize(owner),
        { now: () => this.deps.clock.now().getTime(), onTimingError: this.onPlanTimingError },
      );
      if (!current()) return;
      this.plans = plans;
      const workingState = await ChatStateLog.open(join(store.root, "documents"), {
        strict: true,
        now: () => this.deps.clock.now(),
      });
      if (!current()) return;
      this.workingState = workingState;
      if (!this.reviews) {
        const reviewStore = await RelayReviewStore.open(
          join(store.root, "reviews"),
          store.id,
          this.deps,
        );
        if (!current()) return;
        this.reviews ??= new RelayReviews(reviewStore, this.deps, this.env, this.execution, {
          valid: (request) => this.reviewGeneration(request),
          live: (review) => this.liveReview(review),
          changed: () => this.reviewChanged(),
          feedback: (review, id, text) => this.queueFeedback(review, id, text),
          withdraw: (reviewId, batchId) => {
            const index = this.feedback.findIndex(
              (item) => item.reviewId === reviewId && item.batchId === batchId,
            );
            if (index >= 0) this.feedback.splice(index, 1);
            this.pruneTasks();
          },
          confirm: (title, detail) => this.dialogs.confirm(title, detail),
          visibleRevision: (id) => !this.checkpoints?.hidden.has(id),
          requestForSource: (id) => this.checkpoints?.requestForSource(id),
          checkpoint: () => this.checkpoints?.latest?.id,
          integrate: async (review, loop, prepare, valid, checkpointId) => {
            if (!checkpointId || this.checkpoints?.latest?.phase !== "active") return;
            await this.checkpoints.integrate(loop, prepare, () => {
              valid();
              if (!this.liveReview(review)) throw new Error("The originating request ended");
            });
          },
        });
      }
      if (!current()) return;
      this.historyCursors.clear();
      const history = await store.history(undefined, this.checkpoints?.excluded(store.id));
      if (!current()) return;
      // After Undo the kept events stay on screen, so the live conversation still starts where
      // it did; otherwise it starts with this connection.
      this.liveStart ??= history.sourceBound;
      this.setHistory(history);
      this.initialHistory = history.serialized;
      this.historyPending = true;
      if (history.damaged)
        throw new Error(
          "Relay history is damaged or has changed outside Code60. Check storage before reconnecting.",
        );
      this.storageFailed = false;
      this.writer = new RelayWriter(store, this.deps.log, () => this.changed());
      browser = new BrowserAutomation(store.workspace, this.env);
      this.browser = browser;
      gateway = await createMcpGateway(
        (name, args, signal) => {
          if (!current()) return Promise.reject(new Error("Relay gateway is closed"));
          return this.tool(name, args, signal);
        },
        (call) => recordGatewayCall(this.chat, call),
      );
      if (!current()) return await retire();
      this.gateway = gateway;
      this.continuityKey = `${store.id}:session:${randomUUID()}`;
      chat = await prepareOrchestrationChat(
        {
          ...this.connectionMemory(store, current),
          agents: {
            start: async (spec, signal) => {
              if (!current()) throw new Error("Relay connection was superseded");
              await store.validateWorkspace();
              if (!current()) throw new Error("Relay connection was superseded");
              return this.deps.agents.start(spec, signal);
            },
            ...(this.deps.agents.restore
              ? {
                  restore: async (
                    spec: Parameters<CoreDeps["agents"]["start"]>[0],
                    sessionId: string,
                    signal?: AbortSignal,
                  ) => {
                    if (!current()) throw new Error("Relay connection was superseded");
                    await store.validateWorkspace();
                    if (!current() || !this.deps.agents.restore)
                      throw new Error("Relay connection was superseded");
                    return this.deps.agents.restore(spec, sessionId, signal);
                  },
                }
              : {}),
          },
        },
        store.workspace,
        effectiveProvider,
        {
          ...config,
          prompts: DEFAULT_PROMPT_TEMPLATES,
        },
        {
          ...(this.connectorResources
            ? {
                sessionResources: this.connectorResources(
                  this.identity ? "custom-assistant" : "relay",
                  undefined,
                  (warning) => {
                    this.error = warning;
                    this.notify();
                  },
                ),
              }
            : {}),
          orchestrationAutoApproval: this.orchestrationAutoApproval,
          initialSettings: this.modelDefaults?.selections(effectiveProvider, "orchestrator") ?? [],
          mcpServers: [
            {
              name: "code60",
              command: process.execPath,
              args: [fileURLToPath(new URL("./mcp-server.js", import.meta.url))],
              env: [
                { name: "CODE60_MCP_ROLE", value: this.identity ? "assistant" : "relay" },
                { name: "CODE60_MCP_GATEWAY_URL", value: gateway.url },
                { name: "CODE60_MCP_GATEWAY_TOKEN", value: gateway.token },
              ],
            },
          ],
          promptContext: () => this.knowledgeContext(),
          identity: agentActor(this.identity ? "assistant" : "relay"),
          trace: () => ({ traceId: store.id, chatId: store.id }),
          usageAttribution: {
            surface: this.identity ? "custom-assistant" : "relay",
            conversationId: store.id,
          },
        },
      );
      if (!current()) return await retire();
      this.chat = chat;
      this.connectedOnce = true;
      const id = chat.runs()[0]?.id;
      if (!id) throw new Error("Relay connection has no session");
      await store.beginGeneration(id);
      if (!current()) return await retire();
      this.generation = store.generation;
      this.disposers = [
        chat.onEvent((event) => this.event(event)),
        chat.onChange(() => {
          this.changed();
          this.wakeMail();
        }),
        chat.onWarning((warning) => this.persistenceFailure(warning)),
      ];
      chat.start(); // Intentionally no prompt, restoration or worker reattachment.
    } catch (cause) {
      if (!current()) {
        await retire().catch(() => {
          this.paused = true;
          this.error = "A superseded Relay connection could not be stopped. Retry cleanup.";
          this.changed();
        });
        return;
      }
      this.error = cause instanceof Error ? cause.message : "Relay could not connect.";
      await this.stopChat().catch(() => {
        this.error = "Relay connection and cleanup failed. History was preserved.";
      });
    }
    this.changed();
  }

  snapshot(summary = false): OrchestrationChat {
    const checkpoint = this.messages.imageDelivery ? null : this.checkpoints?.undoTarget;
    return {
      rewindRevision: this.checkpoints?.revision ?? 0,
      ...(checkpoint
        ? {
            checkpoint: {
              id: checkpoint.id,
              turn: checkpoint.turn,
              phase:
                checkpoint.phase === "undoing" || this.checkpoints?.pendingRewind
                  ? ("undoing" as const)
                  : ("active" as const),
            },
          }
        : {}),
      kind: "relay",
      ...(this.identity ? { customAgentId: this.identity.id } : {}),
      ...(this.store ? { conversationId: this.store.id } : {}),
      generation: this.generation,
      reviewRevision: this.reviewRevision,
      replies: this.replySummary.snapshot(),
      title: this.identity?.name ?? "Relay",
      run: this.chat?.runs()[0] ?? null,
      directory: this.store?.workspace ?? null,
      error: this.error,
      historySaving: this.writer?.failed ? "unavailable" : "available",
      events: summary
        ? []
        : this.events
            .read()
            .filter(
              (entry) =>
                this.checkpoints?.visibleEvent(entry.event.runId, entry.revision) !== false,
            ),
      workers: this.currentWorkers().map((worker) => worker.id),
      workerLabels: Object.fromEntries(
        this.currentWorkers().map((worker) => [
          worker.id,
          `${worker.label ?? worker.provider} [${worker.target.cwd}]`,
        ]),
      ),
      updates: {
        paused: this.paused,
        pending: this.workerMailOpen().length + this.feedback.length,
      },
      ...queueView(this.messages, summary),
      plans: this.plans?.list() ?? [],
      ...(this.schedules?.list.length ? { schedules: this.schedules.list } : {}),
      activity: this.activity.snapshot(
        this.chat?.runs()[0] ?? null,
        this.error,
        this.currentWorkers().filter((worker) =>
          worker.orchestrator
            .runs()
            .some((run) => ["queued", "running", "waiting"].includes(run.status)),
        ).length,
      ),
      ...(this.history && !summary
        ? {
            history: {
              messages: this.history.messages.map(({ id, role, at, text, partial }, index) => {
                const source = this.historySourceTokens[index];
                return {
                  id,
                  role,
                  at,
                  text,
                  ...(partial === undefined ? {} : { partial }),
                  ...(source ? { source } : {}),
                };
              }),
              serialized: this.history.serialized,
              characters: this.history.characters,
              older: this.history.older,
              incomplete: this.history.incomplete,
              cursor: this.historyCursor,
            },
          }
        : {}),
    };
  }

  private setHistory(history: Awaited<ReturnType<RelayStore["history"]>>): void {
    this.history = history;
    this.historySourceTokens = history.messages.map((message) => {
      if (!message.partial || message.sourceEnd === undefined || !this.store) return undefined;
      const token = randomUUID();
      this.messageSources.set(token, {
        id: message.id,
        store: this.store,
        initial: { direction: "backward", position: message.sourceEnd, bound: history.sourceBound },
        cursors: new Map(),
        expires: Date.now() + 5 * 60_000,
      });
      return token;
    });
    while (this.messageSources.size > 512) {
      const oldest = this.messageSources.keys().next().value;
      if (oldest) this.messageSources.delete(oldest);
    }
    this.historyCursor = history.cursor > 0 ? randomUUID() : null;
    if (this.historyCursor) this.historyCursors.set(this.historyCursor, history.cursor);
    if (this.historyCursors.size > 64) {
      const oldest = this.historyCursors.keys().next().value;
      if (oldest) this.historyCursors.delete(oldest);
    }
  }

  private async undoRequest(
    request: Extract<OrchestrationChatAction, { type: "undo-request" }>,
  ): Promise<ChatUndoResult | undefined> {
    const checkpoints = this.checkpoints;
    const checkpoint = this.messages.imageDelivery ? null : checkpoints?.undoTarget;
    if (!checkpoints || !checkpoint || checkpoint.id !== request.checkpointId || !this.store)
      throw new Error("This request is no longer the latest checkpoint");
    const detail = undoDetail(
      checkpoint,
      this.currentWorkers().map((worker) => worker.target.cwd),
      request.replacesDraft,
      true,
    );
    if (!(await this.dialogs.confirm("undo-request", detail))) return;
    this.rewinding = true;
    try {
      const images = await checkpoints.restoreImages(checkpoint);
      await checkpoints.retainWorkers(
        checkpoint.id,
        this.currentWorkers().map((worker) => worker.id),
      );
      await this.stopChat();
      const restored = await checkpoints.restore(
        checkpoint.id,
        await this.store.boundary(),
        this.revision,
      );
      await this.plans?.rewind(restored.plans);
      await this.workingState?.rewind(checkpoint.id);
      if (restored.continuityKey)
        await this.memory?.rewind(`relay:${restored.continuityKey}`, restored.turn);
      for (const worker of restored.workers)
        await this.memory?.rewind(`worker:${worker.runId}`, worker.turn);
      this.replySummary.reset(
        this.events
          .read()
          .filter((entry) => checkpoints.visibleEvent(entry.event.runId, entry.revision))
          .map((entry) => entry.event),
      );
      this.historyPending = true;
      this.setHistory(await this.store.history(undefined, checkpoints.excluded(this.store.id)));
      this.initialHistory = this.history?.serialized ?? "";
      await this.connect();
      await checkpoints.complete(checkpoint.id);
      this.changed();
      return undoDraft(restored, images);
    } finally {
      this.rewinding = false;
      this.changed();
    }
  }
  action(request: OrchestrationChatAction): Promise<OrchestrationChatResult> {
    if (request.type === "send" && request.delivery === "interrupt")
      return this.interrupt(undefined, request);
    if (isChatQueueAction(request)) return this.queueAction(request);
    if (
      request.type === "end-schedule" ||
      request.type === "pause-schedule" ||
      request.type === "resume-schedule"
    ) {
      const schedules = this.schedules;
      if (this.closing || !schedules || request.id !== this.chat?.runs()[0]?.id)
        return Promise.reject(new Error("This session is no longer current"));
      return (
        request.type === "end-schedule"
          ? schedules.end(request.scheduleId)
          : schedules.setEnabled(request.scheduleId, request.type === "resume-schedule")
      ).then(() => undefined);
    }
    if (request.type === "permission") {
      const chat = this.chat;
      if (
        this.closing ||
        !chat ||
        request.id !== chat.runs()[0]?.id ||
        !chat.answerPermission(request.permissionId, request.answer)
      )
        return Promise.reject(new Error("This approval request is no longer pending"));
      return Promise.resolve(undefined);
    }
    const result = this.turns.then(async () => {
      if (this.closing) throw new Error("Relay is stopping");
      if (request.type === "restart") {
        this.systemHeld = false;
        return this.connect();
      }
      if (request.type === "history") {
        if (!this.store) throw new Error("Relay history is unavailable");
        const before = request.before ? this.historyCursors.get(request.before) : undefined;
        if (request.before && before === undefined)
          throw new Error("Relay history cursor expired. Open latest history.");
        this.setHistory(
          await this.store.history(before, this.checkpoints?.excluded(this.store.id)),
        );
        this.changed();
        return;
      }
      if (request.type === "undo-request") return this.undoRequest(request);
      if (request.type === "switch-provider") return this.switchProvider(request.provider);
      if (request.type === "send" && this.checkpoints?.rewound && !this.chat) await this.connect();
      const chat = this.chat;
      const run = chat?.runs()[0];
      if (!chat || !run) throw new Error("Relay is not connected. Retry the connection.");
      if (
        (request.type === "set-mode" || request.type === "save-model-default") &&
        request.id !== run.id
      )
        throw new Error("This session is no longer current");
      if (request.type === "set-mode") return chat.setMode(run.id, request.change);
      if (request.type === "save-model-default") {
        if (!this.modelDefaults) throw new Error("Model defaults are unavailable");
        return this.modelDefaults.save(run, "orchestrator");
      }
      if (request.type === "stop" || request.type === "cancel") {
        this.browserTurn = undefined;
        this.paused = true;
        this.systemHeld = true;
        // Schedule runs wait until the person writes again, across restarts too.
        this.schedules?.hold(true);
        holdQueue(this.messages);
        this.saveQueue();
        this.refuseBatch(MAIL_STOPPED);
        if (request.type === "cancel") chat.cancelTurn(run.id);
        else await this.stopChat();
        if (request.type === "cancel") await this.browser?.cancel();
      } else if (request.type === "resume-updates") {
        if (this.storageFailed) throw new Error("Retry the Relay connection before resuming.");
        if (!this.task) throw new Error("Send a human request before resuming worker updates");
        this.paused = false;
        this.systemHeld = false;
        this.schedules?.hold(false);
        this.wakeMail();
        this.mailHooks.turnEnded?.();
      } else if (request.type === "send") {
        if (this.storageFailed)
          throw new Error("Relay history could not be saved. Retry the connection before sending.");
        if (request.command) throw new Error("Relay does not use database command overrides.");
        if (busy(run) || this.messages.imageDelivery || this.messages.interrupting) {
          if (request.images?.length) await validateImages(request.images, run);
          const item = enqueue(this.messages, contentOf(request));
          if (request.images?.length) {
            try {
              await this.queueFile?.save(new Map([["relay", this.messages]]));
            } catch (cause) {
              takeQueued(this.messages, item.id);
              throw cause;
            }
            this.pumpHuman();
          } else this.saveQueue();
        } else if (run.stopping || run.modeChanging)
          throw new Error("Wait for Relay to be idle before sending.");
        else {
          const pending = await this.sendHuman(chat, run, request);
          if (!pending) resumeAfterSend(this.messages);
          this.saveQueue();
          return pending;
        }
      } else {
        throw new Error("This action is not available for the singleton Relay conversation.");
      }
      this.changed();
    });
    this.turns = result.catch(() => {});
    return result.then((value) => completeChatAction(value ?? undefined));
  }

  /**
   * Records the Undo checkpoint and task for a human request, then sends it to an idle Relay. Call
   * inside the conversation queue (`this.turns`).
   */
  private async sendHuman(
    chat: Orchestrator,
    run: RunView,
    message: QueuedContent,
  ): Promise<ImageDelivery | undefined> {
    if (!this.config || !this.store) throw new Error("Relay configuration is unavailable");
    if (!this.checkpoints) throw new Error("Safe request checkpoints are unavailable");
    if (message.images?.length) await validateImages(message.images, run);
    await this.writer?.flush();
    const references = await savedChatReferences(message.references ?? [], async (id) => {
      const store = await this.reviews?.store.read(id);
      if (!store || store.get(id).relay?.conversationId !== this.store?.id)
        throw new Error("The reference belongs to another conversation");
      return store;
    });
    // The page the person sent it from tells the one assistant what "this" means.
    const attachments =
      references +
      attachedChatFiles(message.files) +
      (message.page ? renderPageContext(message.page) : "");
    const shownText = displayedChatText(
      message.text,
      message.files,
      message.references?.length,
      message.images,
    );
    this.pruneTasks();
    if (this.tasks.size >= 1024)
      throw new Error("Relay task capacity reached. Stop workers before reconnecting.");
    const checkpointId = await this.checkpoints.begin({
      runId: this.store.id,
      turn: run.turns + 1,
      text: message.text,
      references: message.references ?? [],
      files: message.files ?? [],
      ...(message.images?.length ? { images: message.images } : {}),
      before: await this.store.boundary(),
      // Every task this connection began, kept or released. Relay rewind never reads it back: it
      // stops the chat, which clears the tasks and this count, and reconnects with none.
      taskCount: this.tasks.size + this.releasedTasks,
      eventRunId: run.id,
      eventStart: this.revision + 1,
      continuityKey: this.continuityKey,
      directProjects: this.currentWorkers()
        .filter((worker) => {
          const view = worker.orchestrator.runs()[0];
          return (
            worker.workspaceMode === "direct" &&
            view &&
            view.status !== "idle" &&
            ACTIVE_STATUSES.has(view.status)
          );
        })
        .map((worker) => worker.target.cwd),
      workers: this.currentWorkers().map((worker) => {
        const view = worker.orchestrator.runs()[0];
        return {
          runId: worker.id,
          turn:
            (view?.turns ?? 0) +
            (view && (view.status === "running" || view.status === "waiting") ? 0 : 1),
        };
      }),
      plans:
        this.plans
          ?.list()
          .map((plan) => this.plans?.get(plan.id))
          .filter((plan): plan is Plan => !!plan) ?? [],
    });
    const previous = this.task;
    this.previousTask = previous?.taskId;
    const previousScope = this.scope;
    this.task = {
      id: this.store.id,
      generation: this.generation,
      taskId: randomUUID(),
      address: this.ownerAddress,
    };
    this.knownTasks.add(this.task.taskId);
    this.tasks.set(this.task.taskId, {
      owner: this.task,
      config: structuredClone(this.config),
      origin: { chatId: run.id, turn: run.turns + 1 },
    });
    this.scope = randomUUID();
    // Schedules the person changed since Relay's last message come first, so Relay stops on them.
    const schedules = this.schedules;
    schedules?.hold(false);
    const notices = schedules?.pendingNotices();
    const told = notices ? `${notices.text}\n\n` : "";
    const delivered =
      this.historyPending && this.initialHistory
        ? `${this.initialHistory}\n\n${told}--- New human request ---\n${message.text}${attachments}`
        : told
          ? `${told}--- New human request ---\n${message.text}${attachments}`
          : message.text + attachments;
    const carriedHistory = this.historyPending ? this.initialHistory : "";
    const epoch = this.connectionEpoch;
    const taskId = this.task.taskId;
    const checkpoints = this.checkpoints;
    const rollback = async () => {
      if (this.task?.taskId === taskId) {
        this.tasks.delete(taskId);
        this.knownTasks.delete(taskId);
        this.task = previous;
        this.scope = previousScope;
      }
      await checkpoints.abandon(checkpointId).catch(() => {});
    };
    let replied = false;
    try {
      const dispatched = chat.reply(
        run.id,
        shownText,
        undefined,
        delivered,
        ...(message.images?.length ? ([message.images] as const) : []),
      );
      if (message.images?.length) {
        this.paused = false;
        this.systemHeld = false;
        return trackImage(
          this.messages,
          dispatched,
          (work) => this.serial(work),
          async (accepted) => {
            if (!accepted) await rollback();
            else {
              if (notices) void schedules?.delivered(notices).catch(() => {});
              if (this.connectionEpoch === epoch && this.chat === chat) {
                this.historyPending = false;
                this.initialHistory = "";
              }
              if (checkpoints.rewound)
                await checkpoints.continued().catch(() => {
                  this.error = "Images sent. The continuation could not be saved.";
                });
            }
            if (this.connectionEpoch === epoch) this.previousTask = undefined;
          },
          () => {
            this.saveQueue();
            this.wakeMail();
          },
        );
      }
      replied = true;
      this.historyPending = false;
      this.initialHistory = "";
      // A refused dispatch never delivered the reconnected history, so keep it for the next
      // request instead of losing it.
      void dispatched.then((sent) => {
        // A refused request never told Relay about the schedules the person changed.
        if (sent && notices) void schedules?.delivered(notices).catch(() => {});
        if (
          !sent &&
          carriedHistory &&
          this.connectionEpoch === epoch &&
          this.chat === chat &&
          !this.historyPending
        ) {
          this.initialHistory = carriedHistory;
          this.historyPending = true;
        }
      });
      this.paused = false;
      this.systemHeld = false;
      if (this.checkpoints.rewound) await this.checkpoints.continued();
    } catch (cause) {
      if (!replied) await rollback();
      throw cause;
    } finally {
      if (!this.messages.imageDelivery) this.previousTask = undefined;
    }
  }

  private async switchProvider(targetProvider: string): Promise<void> {
    if (this.closing) throw new Error("Relay is stopping");
    const config = this.config;
    const targetAgent =
      config && Object.hasOwn(config.agents, targetProvider)
        ? config.agents[targetProvider]
        : undefined;
    if (!config || !targetAgent)
      throw new Error(`Unavailable orchestration provider: ${targetProvider}`);
    const store = this.store;
    if (!store) throw new Error("Relay is unavailable");
    const chat = this.chat;
    const run = chat?.runs()[0];
    const previousProvider = run?.agent ?? this.provider;
    if (previousProvider === targetProvider && run?.status === "idle") return;
    if (
      run &&
      (run.status === "queued" ||
        run.status === "running" ||
        run.status === "waiting" ||
        run.stopping ||
        run.modeChanging)
    ) {
      throw new Error("Wait for the current turn to finish before switching providers.");
    }
    await this.writer?.flush();
    const history = await store
      .history(undefined, this.checkpoints?.excluded(store.id))
      .catch(() => undefined);
    const liveEvents = this.events
      .read()
      .filter(
        (entry) => this.checkpoints?.visibleEvent(entry.event.runId, entry.revision) !== false,
      )
      .map((entry) => entry.event);
    const activeWorkers = this.currentWorkers()
      .map((worker) => ({
        id: worker.id,
        provider: worker.provider,
        ...(worker.label ? { label: worker.label } : {}),
        status: worker.orchestrator.runs()[0]?.status ?? worker.record.status,
        target: basename(worker.target.cwd),
      }))
      .filter((worker) => ACTIVE_STATUSES.has(worker.status));
    const hasPriorTurns = Boolean(
      history?.messages.some((item) => item.role === "human" || item.role === "assistant") ||
        liveEvents.some((item) => item.type === "prompt" || item.type === "message") ||
        activeWorkers.length > 0,
    );
    let handoffSummary: string | undefined;
    if (hasPriorTurns) {
      // Built to fit beside the workers handed over. Relay's history keeps its newest whole
      // messages within that room, as a reconnect does within its larger budget.
      handoffSummary = formatProviderHandoffSummary(
        (room) =>
          (history?.messages.length
            ? relayHistoryWindow(
                history.messages,
                history.older,
                history.incomplete,
                room,
              ).serialized.trim()
            : "") ||
          buildHandoffPrompt(
            {
              id: run?.id ?? store.id,
              agent: previousProvider ?? targetProvider,
              status: run?.status ?? "idle",
              firstPrompt: "",
              turns: run?.turns ?? 0,
              base: null,
              branch: null,
              worktree: store.workspace,
              ownerPid: process.pid,
              startedAt: this.deps.clock.now().toISOString(),
            },
            liveEvents,
            DEFAULT_PROMPT_TEMPLATES["handoff.summary"],
            room,
          ),
        activeWorkers,
      );
    }
    const noteText = formatProviderHandoffNote(previousProvider, targetProvider, hasPriorTurns);
    const initialSettings = this.modelDefaults?.selections(targetProvider, "orchestrator") ?? [];
    if (chat && run && run.status === "idle") {
      await chat.switchProvider(run.id, {
        provider: targetProvider,
        command: targetAgent.command,
        initialSettings,
        ...(handoffSummary ? { handoffSummary } : {}),
        noteText,
        ...(handoffSummary ? { noteDetail: handoffSummary } : {}),
      });
      this.provider = targetProvider;
      this.key = JSON.stringify([targetProvider, targetAgent.command]);
      this.error = null;
      if (handoffSummary) {
        this.historyPending = false;
        this.initialHistory = "";
      }
      await store.setProvider(targetProvider);
      this.wakeMail();
      this.changed();
      return;
    }

    // Ended or disconnected Relay: verify the new provider session before replacing the chat.
    const createdGateway = !this.gateway;
    const gateway =
      this.gateway ??
      (await createMcpGateway(
        (name, args, signal) => {
          if (this.closing) return Promise.reject(new Error("Relay gateway is closed"));
          return this.tool(name, args, signal);
        },
        (call) => recordGatewayCall(this.chat, call),
      ));
    const createdBrowser = !this.browser;
    const browser = this.browser ?? new BrowserAutomation(store.workspace, this.env);
    let record: RunRecord;
    const hasExistingRun = Boolean(run?.id);
    if (run?.id) {
      record = (await readOrchestrationChat(this.deps, store.workspace, run.id, false)).record;
    } else {
      const iso = this.deps.clock.now().toISOString();
      const id = `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}-${randomUUID().slice(0, 6)}`;
      record = {
        id,
        agent: targetProvider,
        status: "interrupted",
        firstPrompt: "",
        turns: 0,
        base: null,
        branch: null,
        worktree: store.workspace,
        ownerPid: process.pid,
        startedAt: iso,
      };
    }
    const epoch = this.connectionEpoch;
    const current = () => !this.closing && epoch === this.connectionEpoch;
    let nextChat: Orchestrator | undefined;
    const buffered: RunEvent[] = [];
    let stopBuffering: (() => void) | undefined;
    try {
      this.continuityKey ||= `${store.id}:session:${randomUUID()}`;
      nextChat = await prepareOrchestrationChat(
        {
          ...this.connectionMemory(store, current),
          agents: {
            start: async (spec, signal) => {
              if (!current()) throw new Error("Relay connection was superseded");
              await store.validateWorkspace();
              if (!current()) throw new Error("Relay connection was superseded");
              return this.deps.agents.start(spec, signal);
            },
            ...(this.deps.agents.restore
              ? {
                  restore: async (
                    spec: Parameters<CoreDeps["agents"]["start"]>[0],
                    sessionId: string,
                    signal?: AbortSignal,
                  ) => {
                    if (!current()) throw new Error("Relay connection was superseded");
                    await store.validateWorkspace();
                    if (!current() || !this.deps.agents.restore)
                      throw new Error("Relay connection was superseded");
                    return this.deps.agents.restore(spec, sessionId, signal);
                  },
                }
              : {}),
          },
        },
        store.workspace,
        targetProvider,
        { ...config, prompts: DEFAULT_PROMPT_TEMPLATES },
        {
          recovery: { ...record, agent: targetProvider },
          ...(this.connectorResources
            ? {
                sessionResources: this.connectorResources(
                  this.identity ? "custom-assistant" : "relay",
                  undefined,
                  (warning) => {
                    this.error = warning;
                    this.notify();
                  },
                ),
              }
            : {}),
          orchestrationAutoApproval: this.orchestrationAutoApproval,
          initialSettings,
          mcpServers: [
            {
              name: "code60",
              command: process.execPath,
              args: [fileURLToPath(new URL("./mcp-server.js", import.meta.url))],
              env: [
                { name: "CODE60_MCP_ROLE", value: this.identity ? "assistant" : "relay" },
                { name: "CODE60_MCP_GATEWAY_URL", value: gateway.url },
                { name: "CODE60_MCP_GATEWAY_TOKEN", value: gateway.token },
              ],
            },
          ],
          promptContext: () => this.knowledgeContext(),
          identity: agentActor(this.identity ? "assistant" : "relay"),
          trace: () => ({ traceId: store.id, chatId: store.id }),
          usageAttribution: {
            surface: this.identity ? "custom-assistant" : "relay",
            conversationId: store.id,
          },
        },
      );
      stopBuffering = nextChat.onEvent((event) => buffered.push(event));
      await nextChat.switchProvider(record.id, {
        provider: targetProvider,
        command: targetAgent.command,
        initialSettings,
        ...(handoffSummary ? { handoffSummary } : {}),
        noteText,
        ...(handoffSummary ? { noteDetail: handoffSummary } : {}),
      });
      stopBuffering();
    } catch (cause) {
      stopBuffering?.();
      if (nextChat?.runs().some((entry) => ACTIVE_STATUSES.has(entry.status)))
        await nextChat.shutdown(true).catch(() => {});
      if (createdGateway) await gateway.close().catch(() => {});
      if (createdBrowser) await browser.shutdown().catch(() => {});
      throw cause;
    }
    for (const dispose of this.disposers) dispose();
    this.gateway = gateway;
    this.browser = browser;
    this.chat = nextChat;
    if (!hasExistingRun) {
      await store.beginGeneration(record.id);
      this.generation = store.generation;
    }
    this.disposers = [
      nextChat.onEvent((event) => this.event(event)),
      nextChat.onChange(() => {
        this.changed();
        this.wakeMail();
      }),
      nextChat.onWarning((warning) => this.persistenceFailure(warning)),
    ];
    for (const event of buffered) this.event(event);
    this.provider = targetProvider;
    this.key = JSON.stringify([targetProvider, targetAgent.command]);
    this.error = null;
    if (handoffSummary) {
      this.historyPending = false;
      this.initialHistory = "";
    }
    await store.setProvider(targetProvider);
    this.wakeMail();
    this.changed();
  }

  private persistenceFailure(warning: string): void {
    this.storageFailed = true;
    this.paused = true;
    // The warning names the system error when a write failed; show only that code, never a path.
    const code = logErrorCodeSchema.safeParse(/\bE[A-Z]{3,14}\b/.exec(warning)?.[0]);
    this.error = `Relay run records could not be saved${
      code.success ? ` (${code.data})` : ""
    }. Retry the connection to start a fresh session.`;
    this.changed();
  }
  private event(event: RunEvent): void {
    if (event.runId === this.chat?.runs()[0]?.id) {
      if (event.type === "prompt") {
        this.browserTurn = event.turn;
        this.incidentTurn =
          event.origin === "automatic" && isIncidentBriefPrompt(event.text)
            ? { specs: incidentBriefWaitingSpecs(event.text) }
            : undefined;
      }
      if (
        event.type === "turnEnd" ||
        (event.type === "status" && !ACTIVE_STATUSES.has(event.status))
      ) {
        this.browserTurn = undefined;
        if (event.type !== "turnEnd" || event.stopReason !== "end_turn")
          void this.browser?.cancel().catch(() => {
            this.error = "Browser cleanup requires retry.";
            this.changed();
          });
      }
      if (event.type === "turnEnd")
        this.batchOver(
          event.stopReason === "cancelled" ? { failed: MAIL_TURN_CANCELLED } : "ended",
        );
      else if (event.type === "status" && !ACTIVE_STATUSES.has(event.status))
        this.refuseBatch(MAIL_NOT_CONNECTED);
    }
    this.activity.event(event);
    this.replySummary.event(event);
    if (event.type === "prompt") this.assistant = undefined;
    if (event.type === "prompt" || event.type === "message") {
      if (event.type === "message" && !this.assistant)
        this.assistant = { id: randomUUID(), at: event.at, start: true };
      const source =
        event.type === "prompt" ? { id: randomUUID(), at: event.at, start: true } : this.assistant;
      if (!source) throw new Error("Missing Relay message identity");
      const start = source.start;
      source.start = false;
      const record = {
        id: source.id,
        at: source.at,
        role:
          event.type === "message"
            ? ("assistant" as const)
            : event.origin
              ? ("activity" as const)
              : ("human" as const),
        text: event.text,
      };
      this.writer?.enqueue(record, start);
    }
    if (event.type === "note" && event.kind === "handoff") {
      this.writer?.enqueue(
        { id: randomUUID(), at: event.at, role: "activity", text: event.text },
        true,
      );
      void this.writer?.flush();
    }
    if (event.type === "turnEnd") void this.writer?.flush();

    if (event.type !== "acp") {
      this.events.append({ revision: ++this.revision, event });
    }
    if (event.type === "status" && event.status === "idle") {
      // Ahead of any delivery, so the next turn already runs in the fresh session.
      if (event.runId === this.chat?.runs()[0]?.id) {
        this.freshSessionWhenFull();
        // Ahead of the delivery below, so mail that waited takes its lane in this free turn.
        this.mailHooks.turnEnded?.();
      }
      this.wakeMail();
    }
    this.changed();
  }

  /** Queues a fresh session when Relay's last turn left its context past the limit. */
  private freshSessionWhenFull(): void {
    if (this.freshSessionFailed === this.connectionEpoch) return;
    if (!needsFreshSession(this.chat?.runs()[0]?.sessionState?.usage ?? undefined)) return;
    const epoch = this.connectionEpoch;
    const operation = this.turns.then(() => this.startFreshSession());
    this.turns = operation.catch(() => {
      // The current session keeps working; the person sees why it was not replaced.
      this.freshSessionFailed = epoch;
      if (epoch !== this.connectionEpoch) return;
      this.error =
        "Relay could not start a fresh session and continues in the current one. Reconnect to try again.";
      this.changed();
    });
  }

  /**
   * Replaces Relay's session with a fresh one on the same provider and model. Nothing is
   * summarized into it: the working state is shown on every turn, and the next human request
   * carries the recent conversation, as after a reconnect. Workers keep running.
   */
  private async startFreshSession(): Promise<void> {
    const chat = this.chat;
    const store = this.store;
    const run = chat?.runs()[0];
    const usage = run?.sessionState?.usage ?? undefined;
    if (
      !chat ||
      !store ||
      !run ||
      this.closing ||
      this.storageFailed ||
      run.status !== "idle" ||
      run.stopping ||
      run.modeChanging ||
      !usage ||
      !needsFreshSession(usage)
    )
      return;
    const agent = this.config?.agents[run.agent];
    if (!agent) return;
    const current = defaultableSelections(run.sessionState).map(({ configId, value, name }) => ({
      configId,
      value,
      name,
    }));
    await chat.switchProvider(run.id, {
      provider: run.agent,
      command: agent.command,
      initialSettings: current.length
        ? current
        : (this.modelDefaults?.selections(run.agent, "orchestrator") ?? []),
      noteText: freshSessionNote(),
    });
    // Read after the switch, so the carried conversation ends with the note that explains it.
    await this.writer?.flush();
    const history = await store.history(undefined, this.checkpoints?.excluded(store.id));
    if (this.chat !== chat) return;
    this.initialHistory = history.serialized;
    this.historyPending = Boolean(history.serialized);
    this.changed();
  }

  private workerInfo(worker: ExecutionWorker) {
    const review = this.reviews?.store.link(worker);
    return {
      ...worker.orchestrator.runs()[0],
      runId: worker.id,
      targetId: worker.target.id,
      cwd: worker.target.cwd,
      workspaceMode: worker.workspaceMode,
      ...(worker.exploratory
        ? {
            exploratory: true,
            integration:
              "Never merged automatically. Its changes stay in its worktree; read them from its transcript or the review.",
          }
        : {}),
      provider: worker.provider,
      taskId: worker.owner.taskId,
      ...this.plans?.assignment(worker.id),
      ...(review ? { reviewId: review.reviewId } : {}),
      directEditing: worker.workspaceMode === "direct",
      ...(worker.workspaceMode === "direct"
        ? {
            checkpointWarning:
              "Direct-folder Undo also rewinds manual edits made since its checkpoint.",
          }
        : {}),
    };
  }
  private knowledgeHint(): unknown {
    try {
      return this.knowledge?.hint(this.knowledgeCaller());
    } catch {
      return { available: false };
    }
  }
  private currentWorkers(): ExecutionWorker[] {
    return this.store
      ? this.execution.list({ id: this.store.id, generation: this.generation })
      : [];
  }
  async terminalTarget(runId?: string): Promise<{
    cwd: string;
    label: string;
    project: string | null;
    targetKind: "relay" | "relay-worker";
    runId: string | null;
  }> {
    if (this.closing) throw new Error("Relay is closing");
    if (runId !== undefined) {
      const worker = this.currentWorkers().find((entry) => entry.id === runId);
      if (!worker) throw new Error("That Relay worker is no longer active");
      return {
        cwd: worker.record.worktree ?? worker.target.cwd,
        label: worker.label ?? worker.provider,
        project: worker.target.cwd,
        targetKind: "relay-worker",
        runId: worker.id,
      };
    }
    this.storeOpening ??= RelayStore.open(this.identity?.root ?? code60Paths(this.env).relay).then(
      (store) => {
        this.store = store;
        return store;
      },
      (cause: unknown) => {
        this.storeOpening = undefined;
        throw cause;
      },
    );
    const store = await this.storeOpening;
    await store.validateWorkspace();
    return {
      cwd: store.workspace,
      label: this.identity?.name ?? "Relay",
      project: null,
      targetKind: "relay",
      runId: null,
    };
  }
  /**
   * Refuses what a turn an incident brief started may not do.
   * Besides the incident tools and reads of Relay's own context, it may read the Factory of a
   * project in its factory_waiting cases, read those specs and their builds' workflows, and answer
   * the question a build waits on. Every other workflow, worker, plan and project action is
   * refused, as is any call while the build is not waiting.
   */
  private async checkIncidentTurn(
    specs: readonly { id: string; projectId: string }[],
    name: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<void> {
    if (
      isIncidentTool(name) ||
      isKnowledgeTool(name) ||
      (isMemoryTool(name) && !INCIDENT_MEMORY_WRITES.has(name)) ||
      isActivityTool(name) ||
      isCodebaseSearchTool(name) ||
      INCIDENT_TURN_CONTROL_READS.has(name)
    )
      return;
    if (!INCIDENT_FACTORY_TOOLS.has(name) || !specs.length || !this.projectTools)
      throw new Error(INCIDENT_REFUSAL);
    const tools = this.projectTools;
    const call = splitProjectArgument(args);
    const projectId = await tools.projectId?.(call.project).catch(() => undefined);
    const briefed = specs.filter((spec) => spec.projectId === projectId);
    if (!briefed.length) {
      const folders: string[] = [];
      for (const folder of tools.list()) {
        const id = await tools.projectId?.(folder).catch(() => undefined);
        if (specs.some((spec) => spec.projectId === id)) folders.push(folder);
      }
      throw new Error(
        `${INCIDENT_REFUSAL} Its factory_waiting cases are in ${folders.join(", ") || "a project that is no longer known"}.`,
      );
    }
    if (name === "code60_factory_status") return;
    if (name === "code60_read_spec") {
      if (briefed.some((spec) => spec.id === call.args.specId)) return;
      throw new Error(INCIDENT_REFUSAL);
    }
    // The workflow must be the current build of a briefed spec, read from the Factory now.
    const status = (await tools.call(
      "code60_factory_status",
      {},
      {
        project: call.project,
        chat: this.chat,
        owner: this.ownerAddress,
        ...(signal ? { signal } : {}),
      },
    )) as Partial<FactoryStatusResult> | undefined;
    const build = (status?.specs ?? []).find(
      (entry) =>
        briefed.some((spec) => spec.id === entry.specId) &&
        !!entry.workflowId &&
        entry.workflowId === call.args.workflowId,
    );
    if (!build) throw new Error(INCIDENT_REFUSAL);
    if (name === "code60_answer_workflow" && build.waiting !== true)
      throw new Error(
        "That build no longer waits on a question. Check it again with code60_factory_status.",
      );
  }
  /** Holds the calling task while a tool call runs, so a slow dispatch keeps its authority. */
  private async tool(name: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
    const taskId = this.task?.taskId;
    if (taskId) this.toolHolds.set(taskId, (this.toolHolds.get(taskId) ?? 0) + 1);
    try {
      return await this.runTool(name, args, signal);
    } finally {
      if (taskId) {
        const remaining = (this.toolHolds.get(taskId) ?? 1) - 1;
        if (remaining) this.toolHolds.set(taskId, remaining);
        else this.toolHolds.delete(taskId);
      }
    }
  }
  private async runTool(name: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closing || !this.gateway) throw new Error("Relay gateway is closed");
    if (this.incidentTurn)
      await this.checkIncidentTurn(this.incidentTurn.specs, name, args, signal);
    if (name === "code60_browser") {
      if (!this.browser) throw new Error("This browser session has ended.");
      const run = this.chat?.runs()[0];
      if (
        !run ||
        !this.browserTurn ||
        this.browserTurn !== run.turns ||
        run.stopping ||
        !["running", "waiting"].includes(run.status)
      )
        throw new Error("Browser actions require an active chat request.");
      return this.browser.call(args, signal);
    }
    if (isCodebaseSearchTool(name)) {
      if (!this.codebase) throw new Error("Vector codebase search is unavailable");
      return this.codebase.callTool("relay", name, args, undefined, signal);
    }
    if (isIncidentTool(name)) {
      if (!this.incidents) throw new Error("Incident tools are unavailable");
      return this.incidents.call(name, args);
    }
    if (isProjectTool(name)) {
      if (!this.projectTools) throw new Error("Project tools are unavailable");
      // Only the built-in Relay answers for the Factory's result.
      if ((isFactoryTool(name) || isRelaySpecChatTool(name)) && this.identity)
        throw new Error("Only Relay runs the Factory. Ask Relay, or use the Factory page.");
      const call = splitProjectArgument(args);
      return this.projectTools.call(name, call.args, {
        project: call.project,
        chat: this.chat,
        owner: this.ownerAddress,
        ...(signal ? { signal } : {}),
      });
    }
    if (isScheduleTool(name)) {
      if (!this.schedules) throw new Error("Schedules are unavailable");
      const result = await this.schedules.call(name, args, {
        taskId: this.task?.taskId,
        now: this.deps.clock.now(),
      });
      this.changed();
      return result;
    }
    if (isChatStateTool(name)) {
      if (!this.workingState) throw new Error("Working state is unavailable");
      // Undo of a request drops what was recorded since it, so each change names that request.
      return this.workingState.record(args, this.checkpoints?.undoTarget?.id);
    }
    if (isKnowledgeTool(name)) {
      if (!this.knowledge) throw new Error("Code60 awareness is unavailable");
      return this.knowledge.call(name, args, this.knowledgeCaller());
    }
    if (isMemoryTool(name)) {
      if (!this.memoryTools || !this.continuityKey) throw new Error("Memory is unavailable");
      return this.memoryTools.call(name, args, `relay:${this.continuityKey}`);
    }
    if (isActivityTool(name)) {
      if (name === "code60_get_activity_context") {
        parseActivityContextArgs(args);
        return this.activity.context();
      }
      return this.activity.report(args);
    }
    if (!isMcpControlTool(name)) throw new Error(`Unknown Code60 tool ${name}`);
    if (name === "code60_get_context") {
      parseControlArgs(name, args);
      return {
        conversationId: this.store?.id,
        scope: this.task ? this.scope : null,
        taskId: this.task?.taskId ?? null,
        workspace: this.store?.workspace,
        providers: Object.keys(
          (this.task && this.tasks.get(this.task.taskId)?.config.agents) ||
            this.config?.agents ||
            {},
        ).filter((provider) => Object.hasOwn(this.config?.agents ?? {}, provider)),
        defaultProvider: this.provider,
        maxParallel: this.config?.maxParallel,
        liveWorkers: this.task ? this.execution.liveCount(this.task) : 0,
        project: null,
        // Project tools name one of these folders in their `project` argument.
        projects: this.projectTools?.list() ?? [],
        explicitTargetRequired: true,
        plans: this.plans?.list() ?? [],
        ...(this.knowledge ? { knowledge: this.knowledgeHint() } : {}),
      };
    }
    if (name === "code60_list_agents") {
      parseControlArgs(name, args);
      return { workers: this.currentWorkers().map((worker) => this.workerInfo(worker)) };
    }
    if (name === "code60_read_plan") {
      const request = parseControlArgs(name, args);
      const plan = this.plans?.get(request.planId);
      if (!plan) throw new Error("Relay plans are unavailable");
      return { ...plan, markdown: planMarkdown(plan) };
    }
    const owner = this.task;
    if (!owner) throw new Error("Send a human request before dispatching or controlling workers.");
    if (name === "code60_create_plan" || name === "code60_update_plan") {
      const scope = this.scope;
      return this.serial(async () => {
        if (scope !== this.scope || this.task !== owner)
          throw new Error("Relay scope changed before this plan operation");
        if (!this.plans) throw new Error("Relay plans are unavailable");
        const plan =
          name === "code60_create_plan"
            ? await this.plans.create(parseControlArgs(name, args), owner)
            : await this.plans.update(parseControlArgs(name, args), owner);
        this.releaseRetired();
        this.changed();
        return { ...plan, markdown: planMarkdown(plan) };
      });
    }
    if (name === "code60_dispatch_agent") {
      const request = parseRelayDispatch(args);
      if (request.scope !== this.scope)
        throw new Error("Relay scope is stale. Read context again.");
      const provider = request.provider ?? this.provider;
      const config = this.tasks.get(owner.taskId)?.config;
      if (
        !provider ||
        !config ||
        !Object.hasOwn(config.agents, provider) ||
        !this.config ||
        !Object.hasOwn(this.config.agents, provider) ||
        JSON.stringify(config.agents[provider]?.command) !==
          JSON.stringify(this.config.agents[provider]?.command)
      )
        throw new Error("Unavailable verified provider");
      const worker = await this.execution.dispatch(owner, { ...request, provider }, config);
      try {
        await this.plans?.associate(worker, request.planTaskId);
        this.settleAssociation(worker);
      } catch {
        this.error =
          "Worker started but plan association could not be saved. Inspect the worker; do not dispatch it again.";
        this.changed();
      }
      await this.associateReview(worker, Math.max(1, worker.orchestrator.runs()[0]?.turns ?? 1));
      return this.workerInfo(worker);
    }
    if (name === "code60_read_agent") {
      const request = parseControlArgs(name, args);
      const worker = this.execution.owned(owner, request.runId);
      const entries = workerTranscript(
        this.workerEvents
          .read(worker.target.id)
          .filter((entry) => entry.event.runId === worker.id)
          .map((entry) => entry.event),
      );
      const limit = request.limit ?? 50;
      const cursor = request.tail ? Math.max(0, entries.length - limit) : (request.cursor ?? 0);
      return {
        worker: this.workerInfo(worker),
        windowRevision: this.detailVersion(worker.target.id),
        incomplete: this.workerEvents.incomplete(worker.target.id),
        entries: entries.slice(cursor, cursor + limit),
        cursor,
        nextCursor: cursor + limit < entries.length ? cursor + limit : null,
      };
    }
    if (
      name === "code60_send_agent" ||
      name === "code60_finish_agent" ||
      name === "code60_cancel_agent" ||
      name === "code60_stop_agent"
    ) {
      const request = parseControlArgs(name, args);
      if (request.scope !== this.scope)
        throw new Error("Relay scope is stale. Read context again.");
      return this.execution.control(owner, request.runId, async (worker) => {
        if (name === "code60_send_agent" && "prompt" in request) {
          this.reviews?.assertWritableTarget(worker.target);
          this.requireWorkerProvider(worker);
          const assignment = this.plans?.work(owner, request.planTaskId, worker.id);
          if (assignment)
            this.plans?.validate(
              owner,
              { workspaceMode: worker.workspaceMode, planTaskId: assignment.task.id },
              worker.target,
            );
          const previous = worker.owner;
          if (worker.workspaceMode === "direct") {
            if (!this.checkpoints) throw new Error("Safe request checkpoints are unavailable");
            await this.checkpoints.coverDirect(worker.target.cwd, () => this.authorize(owner));
          }
          worker.owner = { ...owner };
          try {
            worker.orchestrator.reply(worker.id, request.prompt, {
              channel: "dispatch",
              ...this.dispatchSender(),
            });
          } catch (cause) {
            worker.owner = previous;
            throw cause;
          }
          await this.associateReview(worker, worker.orchestrator.runs()[0]?.turns ?? 1);
          try {
            await this.plans?.associate(worker, assignment?.task.id);
            this.settleAssociation(worker);
          } catch {
            this.error =
              "Worker received the follow-up but plan association could not be saved. Do not repeat the prompt.";
            this.changed();
          }
        } else if (name === "code60_finish_agent") worker.orchestrator.finish(worker.id);
        else if (name === "code60_cancel_agent") worker.orchestrator.cancelTurn(worker.id);
        else await worker.orchestrator.shutdown();
        return this.workerInfo(worker);
      });
    }
    throw new Error("This tool is not available in Relay.");
  }
  private async associateReview(worker: ExecutionWorker, turn: number): Promise<void> {
    try {
      this.authorize(worker.owner);
      const reviewId = await this.reviews?.store.associate(
        worker,
        turn,
        undefined,
        this.tasks.get(worker.owner.taskId)?.origin,
      );
      if (reviewId) {
        this.reviewChanged(worker.target.id);
        const view = worker.orchestrator.runs()[0];
        // The worker may have retired meanwhile and released its entry, so pass the association.
        if (view && (view.status === "idle" || !ACTIVE_STATUSES.has(view.status)))
          this.captureWorkerReview(worker, { reviewId, targetId: worker.target.id });
        this.settleAssociation(worker);
      }
    } catch {
      this.paused = true;
      this.error =
        "Worker accepted the task but its review association could not be saved. Inspect the worker; do not repeat the task.";
      this.changed();
    }
  }
  private requireWorkerProvider(worker: ExecutionWorker): void {
    const config = this.config;
    const task = this.tasks.get(worker.owner.taskId)?.config;
    const verified =
      config && Object.hasOwn(config.agents, worker.provider)
        ? config.agents[worker.provider]
        : undefined;
    const frozen =
      task && Object.hasOwn(task.agents, worker.provider)
        ? task.agents[worker.provider]
        : undefined;
    if (!verified || JSON.stringify(verified.command) !== JSON.stringify(frozen?.command))
      throw new Error("Unavailable verified provider");
  }
  private workerEvent(worker: ExecutionWorker, event: RunEvent): void {
    if (worker.owner.generation !== this.generation) return;
    this.stalls.observe(event);
    this.workerMessages.event(worker.id, event);
    let replies = this.workerReplies.get(worker.id);
    if (!replies) {
      replies = new ConversationReplies();
      this.workerReplies.set(worker.id, replies);
      const retired = () => this.workerRetired(worker);
      void worker.orchestrator.done.then(retired, retired);
    }
    replies.event(event);
    if (event.type !== "acp") {
      this.workerEvents.append(worker.target.id, { revision: ++this.revision, event });
    }
    if (worker.owner.generation !== this.generation || !this.tasks.has(worker.owner.taskId)) return;
    if (event.type === "prompt") this.replies.set(worker.id, "");
    if (event.type === "message")
      this.replies.set(
        worker.id,
        `${this.replies.get(worker.id) ?? ""}${event.text}`.slice(-2_000),
      );
    if (event.type !== "status") return;
    const view = worker.orchestrator.runs()[0];
    if (
      !view ||
      (view.status !== "idle" && ACTIVE_STATUSES.has(view.status)) ||
      (view.status === "idle" && !event.reason?.startsWith("turn "))
    )
      return;
    if ((this.reported.get(worker.id) ?? -1) >= view.turns) return;
    this.captureWorkerReview(worker);
    if (this.workerMailOpen().length >= 256) {
      this.paused = true;
      this.error =
        "Relay worker update capacity reached. Further results remain in worker records.";
      this.changed();
      return;
    }
    this.reported.set(worker.id, view.turns);
    this.schedules?.workerTurn();
    this.postWorker(
      "worker.updates",
      relayKeys.worker(worker.owner.taskId, worker.id, view.turns),
      formatWorkerUpdate({
        taskId: worker.owner.taskId,
        runId: worker.id,
        provider: `${worker.provider} [${worker.target.cwd}; ${worker.workspaceMode}]`,
        status: view.status,
        turn: view.turns,
        excerpt: this.replies.get(worker.id) ?? "",
      }),
    );
    this.reviewChanged();
  }
  /** A worker's run ended: no more events arrive, so its per-worker entries can go. */
  /** Tells Relay that a worker is still in its turn but has stopped making progress. */
  private workerStalled(stall: WorkerStall): void {
    const worker = this.currentWorkers().find((entry) => entry.id === stall.runId);
    const view = worker?.orchestrator.runs()[0];
    if (
      !worker ||
      !this.tasks.has(worker.owner.taskId) ||
      view?.status !== (stall.kind === "permission" ? "waiting" : "running")
    ) {
      this.stalls.forget(stall.runId);
      return;
    }
    // A full inbox already holds Relay; the turn's own result still follows.
    if (this.workerMailOpen().length >= 256) return;
    this.postWorker(
      "worker.stall",
      relayKeys.stall(worker.owner.taskId, worker.id, stall.turn, `${stall.kind}:${stall.minutes}`),
      formatWorkerUpdate({
        taskId: worker.owner.taskId,
        runId: worker.id,
        provider: `${worker.provider} [${worker.target.cwd}; ${worker.workspaceMode}]`,
        status: view.status,
        turn: stall.turn,
        excerpt: this.replies.get(worker.id) ?? "",
        stall: { kind: stall.kind, minutes: stall.minutes },
      }),
    );
    this.changed();
  }
  private workerRetired(worker: ExecutionWorker): void {
    this.stalls.forget(worker.id);
    // A reconnect already cleared this generation's entries.
    if (worker.owner.generation !== this.generation || this.closing) return;
    this.retiring.add(worker.id);
    this.releaseRetired();
  }
  /**
   * Whether a worker can still produce events: its run is active or it has not retired yet.
   * A worker whose run ended keeps its reply summary until it retires, so this also covers the
   * gap between its last status and the delivery of its final events.
   */
  private workerLive(worker: ExecutionWorker): boolean {
    const status = worker.orchestrator.runs()[0]?.status;
    return (
      (status !== undefined && ACTIVE_STATUSES.has(status)) ||
      (this.workerReplies.has(worker.id) && !this.retiring.has(worker.id))
    );
  }
  /**
   * Releases what retired workers leave behind once their final update was delivered or
   * dropped: the reply excerpt, reported turn and reply summary (only new events read them, and
   * none come after the run ends; the worker view counts replies from the event window), then
   * the review and plan assignments once the review record and the plan task record the worker
   * (the worker view and tools then read those). This happens whether or not the worker is
   * still in the worker view. Then releases tasks nothing refers to any more.
   */
  private releaseRetired(): void {
    const queued = new Set(this.workerMailOpen().map((mail) => mail.runId));
    for (const id of this.retiring) {
      if (queued.has(id)) continue;
      this.replies.delete(id);
      this.reported.delete(id);
      this.workerReplies.delete(id);
      const review = this.reviews?.store.release(id) ?? true;
      const plan = this.plans?.release(id) ?? true;
      // An unfinished evidence write keeps the entry; a later pass releases it.
      if (review && plan) this.retiring.delete(id);
    }
    this.pruneTasks();
  }
  /** A retired worker whose review or plan association finished late is released again. */
  private settleAssociation(worker: ExecutionWorker): void {
    if (worker.owner.generation !== this.generation || this.closing || this.workerLive(worker))
      return;
    this.retiring.add(worker.id);
    this.releaseRetired();
  }
  /** Reply counts for the worker view: live from the summary, afterwards from the event window. */
  private workerReplyCounts(
    worker: ExecutionWorker,
    windows: Map<string, SequencedEvent[]>,
  ): { count: number; lastTurn: number } {
    const live = this.workerReplies.get(worker.id);
    if (live) return live.snapshot();
    let window = windows.get(worker.target.id);
    if (!window) {
      window = this.workerEvents.read(worker.target.id);
      windows.set(worker.target.id, window);
    }
    const replies = new ConversationReplies();
    replies.reset(
      window.filter((entry) => entry.event.runId === worker.id).map((entry) => entry.event),
    );
    return replies.snapshot();
  }
  /**
   * Releases each task that is not current and that no live worker, queued worker update,
   * queued review feedback, open plan or running tool call refers to. A retired worker no
   * longer holds its task: its review stays readable, but feedback needs a live task.
   */
  private pruneTasks(): void {
    if (!this.tasks.size) return;
    const kept = new Set<string>(this.plans?.taskIds());
    if (this.task) kept.add(this.task.taskId);
    if (this.previousTask) kept.add(this.previousTask);
    for (const id of this.toolHolds.keys()) kept.add(id);
    for (const worker of this.currentWorkers())
      if (this.workerLive(worker)) kept.add(worker.owner.taskId);
    for (const mail of this.workerMailOpen()) kept.add(mail.taskId);
    for (const item of this.feedback) kept.add(item.taskId);
    for (const id of [...this.tasks.keys()]) {
      if (kept.has(id)) continue;
      this.tasks.delete(id);
      this.releasedTasks++;
      this.reviews?.store.releaseTask(id);
    }
  }
  private captureWorkerReview(
    worker: ExecutionWorker,
    assignment: { reviewId: string; targetId: string } | undefined = this.reviews?.store.assignment(
      worker.id,
    ),
  ): void {
    if (!assignment || worker.owner.generation !== this.generation) return;
    this.reviews?.scheduleCapture({
      conversationId: worker.owner.id,
      generation: worker.owner.generation,
      targetId: assignment.targetId,
      reviewId: assignment.reviewId,
    });
  }
  /**
   * Posts Relay's accepted plan and review feedback that wait to this conversation's mailbox
   * (`plan.accepted`, `review.feedback`), rendered as before. Each is posted once, by its key;
   * its re-check settles it once the plan or feedback no longer waits.
   */
  private postOwnWork(): void {
    if (this.closing || !this.mailHooks.mailbox) return;
    const to = this.ownerAddress;
    const open = new Set(
      this.ownOpen(OWN_ROUTES).map(({ mail }) =>
        mail.route === "plan.accepted"
          ? `plan:${mail.planId}:${mail.revision}`
          : mail.route === "review.feedback"
            ? `feedback:${mail.reviewId}:${mail.batchId}`
            : "",
      ),
    );
    let pending: ReturnType<RelayPlans["pending"]>;
    try {
      pending = this.plans?.pending();
    } catch {
      // A saved plan with no live task authority waits for the person to dismiss it.
      pending = undefined;
    }
    if (pending) {
      const { plan } = pending;
      const key = relayKeys.plan(plan.id, plan.revision, randomUUID());
      if (!open.has(`plan:${plan.id}:${plan.revision}`))
        try {
          const text = renderRelayAcceptedPlanPrompt(
            plan.id,
            plan.proposalRevision,
            planMarkdown(plan),
          );
          this.postOwn((mailbox) => postAutomatic("plan.accepted", to, { text, key }, mailbox));
        } catch (cause) {
          this.ownWorkFailed(cause);
        }
    }
    for (const item of this.feedback) {
      if (open.has(`feedback:${item.reviewId}:${item.batchId}`)) continue;
      const key = relayKeys.feedback(item.reviewId, item.batchId, randomUUID());
      const text = renderRelayFeedbackPrefix(item.taskId, item.text);
      this.postOwn((mailbox) => postAutomatic("review.feedback", to, { text, key }, mailbox));
    }
  }

  /**
   * Hands the due runs of this conversation's schedules to its mailbox as one `schedule.run`
   * message. Its text is read again when its turn starts, so it carries every run due then; the
   * scheduler keeps the runs until that turn is delivered, and offers them again otherwise.
   */
  private async postSchedules(): Promise<void> {
    const schedules = this.schedules;
    if (!schedules?.due || schedules.held || this.systemHeld || this.postingSchedules) return;
    if (!this.mailHooks.mailbox || this.ownOpen(["schedule.run"]).length) return;
    this.postingSchedules = true;
    try {
      const delivery = await schedules.take();
      if (!delivery || this.closing || this.ownOpen(["schedule.run"]).length) return;
      const to = this.ownerAddress;
      this.postOwn((mailbox) =>
        postAutomatic(
          "schedule.run",
          to,
          { text: delivery.text, key: relayKeys.schedule(randomUUID()) },
          mailbox,
        ),
      );
    } catch {
      // The runs stay with the scheduler and are offered again at the next pass.
    } finally {
      this.postingSchedules = false;
    }
  }

  /**
   * Posts one worker result or stall notice to this conversation's mailbox. Refused (the mailbox
   * has not started yet, is off or full): kept, and posted again at the next pass.
   */
  private postWorker(route: "worker.updates" | "worker.stall", key: string, text: string): void {
    if (this.tryPostWorker({ route, key, text })) return;
    this.unposted.push({ route, key, text });
    if (this.unposted.length > UNPOSTED_LIMIT) this.unposted.shift();
  }

  private tryPostWorker(entry: (typeof this.unposted)[number]): boolean {
    const to = this.ownerAddress;
    const { key, text } = entry;
    return !!this.postOwn((mailbox) =>
      entry.route === "worker.stall"
        ? postAutomatic("worker.stall", to, { text, key }, mailbox)
        : postAutomatic("worker.updates", to, { text, key }, mailbox),
    );
  }

  /** Posts the worker results a refused post kept, oldest first, stopping at the first refusal. */
  private repostWorkers(): void {
    while (this.unposted.length) {
      const head = this.unposted[0];
      if (!head || !this.tasks.has(head.key.split(":")[1] ?? "") || this.tryPostWorker(head))
        this.unposted.shift();
      else return;
    }
  }

  /** Worker results and stall notices waiting for this conversation, posted or kept. */
  private workerMailOpen(): { runId: string; taskId: string }[] {
    return [
      ...this.ownOpen(WORKER_ROUTES).flatMap(({ mail }) => ("runId" in mail ? [mail] : [])),
      ...this.unposted.flatMap((entry) => {
        const mail = relayMail({ from: "code60", key: entry.key });
        return mail && "runId" in mail ? [mail] : [];
      }),
    ];
  }

  /**
   * Withdraws the waiting worker results of tasks that ended (a reconnect, a stop). Results an
   * earlier process posted wait through the first connection after the restart, and are
   * withdrawn like any other by a later Stop or reconnect.
   */
  private withdrawWorkerMail(): void {
    this.unposted.length = 0;
    for (const { row, mail } of this.ownOpen(WORKER_ROUTES))
      if (
        row.state === "waiting" &&
        (this.connectedOnce || ("taskId" in mail && this.knownTasks.has(mail.taskId)))
      )
        this.settleOwn(row.id);
  }

  /** A plan or feedback that could not be posted: reported, and posted again at the next pass. */
  private ownWorkFailed(cause: unknown): void {
    process.emitWarning(
      `Relay's plan or feedback could not be posted: ${cause instanceof Error ? cause.message : String(cause)}`,
      { code: "CODE60_RELAY_MAIL" },
    );
  }

  /**
   * Relay's accepted plan, under its originating task. A plan that changed or could not be sent
   * is marked failed at once, as before, and its re-check then drops the mail.
   */
  private async sendPlanTurn(run: { id: string }, turn: RelayTurn): Promise<boolean> {
    const deliveryEpoch = this.connectionEpoch;
    const chat = this.chat;
    const plans = this.plans;
    const pending = plans?.pending();
    const mail = turn.mail;
    // Only the revision the mail was rendered from; its re-check settles a changed one.
    if (
      !chat ||
      !plans ||
      !pending ||
      mail.route !== "plan.accepted" ||
      pending.plan.id !== mail.planId ||
      pending.plan.revision !== mail.revision
    )
      return false;
    const previous = this.task;
    this.previousTask = previous?.taskId;
    const previousScope = this.scope;
    try {
      const plan = await plans.running(pending.plan);
      this.authorize(pending.owner);
      if (!plan || this.chat !== chat || chat.runs()[0]?.status !== "idle")
        throw new Error("Relay changed before plan delivery");
      this.task = pending.owner;
      this.scope = randomUUID();
      const sent = await chat.reply(run.id, turn.text, turn.sender);
      if (!sent) throw new Error("Relay did not send the accepted plan");
    } catch (cause) {
      if (deliveryEpoch === this.connectionEpoch && this.chat === chat) {
        this.task = previous;
        this.scope = previousScope;
      }
      await plans.failed(pending.plan.id);
      throw cause;
    } finally {
      this.previousTask = undefined;
    }
    this.changed();
    return true;
  }

  /**
   * Relay's review feedback, under its originating task. Feedback that could not be sent is
   * recorded undelivered at once, as before, and leaves the queue, so its re-check drops the mail.
   */
  private async sendFeedbackTurn(run: { id: string }, turn: RelayTurn): Promise<boolean> {
    const chat = this.chat;
    const reviews = this.reviews;
    const mail = turn.mail;
    const feedback =
      mail.route === "review.feedback"
        ? this.feedback.find(
            (item) => item.reviewId === mail.reviewId && item.batchId === mail.batchId,
          )
        : undefined;
    if (!chat || !feedback) return false;
    const previous = this.task;
    this.previousTask = previous?.taskId;
    const previousScope = this.scope;
    const epoch = this.connectionEpoch;
    let accepted = false;
    try {
      if (!reviews) throw new Error("Relay reviews are unavailable");
      await reviews.beginFeedback(feedback.reviewId, feedback.batchId);
      const task = this.tasks.get(feedback.taskId);
      if (!task || this.chat !== chat || chat.runs()[0]?.status !== "idle")
        throw new Error("Originating feedback task is no longer live");
      this.authorize(task.owner);
      this.task = task.owner;
      this.scope = randomUUID();
      const sent = await chat.reply(run.id, turn.text, turn.sender);
      if (!sent) throw new Error("Relay did not send the feedback");
      accepted = true;
      this.feedback.splice(this.feedback.indexOf(feedback), 1);
      this.pruneTasks();
      await reviews.finishFeedback(feedback.reviewId, feedback.batchId, {
        accepted: true,
        turn: chat.runs()[0]?.turns ?? 1,
        runId: run.id,
      });
    } catch (cause) {
      if (!accepted) {
        if (epoch === this.connectionEpoch && this.chat === chat) {
          this.task = previous;
          this.scope = previousScope;
        }
        const index = this.feedback.indexOf(feedback);
        if (index >= 0) this.feedback.splice(index, 1);
        this.pruneTasks();
        await reviews?.finishFeedback(feedback.reviewId, feedback.batchId, {
          accepted: false,
          error: "Feedback was not delivered. Its originating task may no longer be live.",
        });
      }
      throw cause;
    } finally {
      this.previousTask = undefined;
    }
    this.changed();
    return true;
  }

  async stopAll(force = false): Promise<void> {
    this.paused = true;
    this.systemHeld = true;
    holdQueue(this.messages);
    this.saveQueue();
    this.refuseBatch(MAIL_STOPPED);
    const results = await Promise.allSettled([this.stopChat(force), ...this.connections]);
    if (this.orphans.size) await this.stopChat(force);
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Some Relay processes could not be stopped.");
    this.changed();
  }
  async shutdown(force = false): Promise<void> {
    this.stalls.stop();
    this.closing = true;
    // The mail waits in the lasting mailbox for the next start; only callers here are answered.
    this.refuseBatch(MAIL_NOT_CONNECTED);
    for (const id of [...this.questions.keys()]) this.questionEnded(id, false);
    if (this.schedules) {
      this.schedules.onDue = undefined;
      this.schedules.onChange = undefined;
    }
    const results = await Promise.allSettled([
      this.stopChat(force),
      this.execution.shutdown(force),
      ...this.connections,
    ]);
    if (this.orphans.size) await this.stopChat(force);
    await this.writer?.flush();
    // Do not release writer ownership while cleanup is unverified.
    if (results.some((result) => result.status === "rejected"))
      throw new Error("Relay cleanup failed; its writer lock was retained.");
    await this.store?.close();
  }
}
