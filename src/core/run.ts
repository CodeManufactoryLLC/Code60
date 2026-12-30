import { createHash, randomUUID } from "node:crypto";
import {
  type AgentMcpServer,
  type AgentSession,
  type AgentSpec,
  AgentStartError,
  type Agents,
  type AgentUpdate,
  type PermissionAnswer,
  type PermissionRequest,
  type PromptImage,
  providerErrorDetail,
} from "../agents/index.js";
import {
  type Actor,
  type AgentMessage,
  agentActor,
  type DescribedText,
  emitLog,
  emptySessionState,
  type LogInput,
  type LogSink,
  logErrorCode,
  logInputSchema,
  type MessageTrace,
  type ModeChange,
  modeChangeSchema,
  PERSON,
  type PromptSender,
  type PromptTemplates,
  parseValue,
  promptSender,
  renderGlobalRules,
  renderPrompt,
  renderResumeNotice,
  type SessionCommand,
  type SessionState,
  SHOWN_IMAGE_LIMITS,
  SYSTEM,
  shownImageCaption,
  supportsModeChange,
  type UsageAttribution,
  type UsageSink,
} from "../contracts/index.js";
import type { Git } from "../git/index.js";
import { diagnosticMessage, diagnosticText } from "../platform/index.js";
import {
  type MemoryFactory,
  MemoryGenerationTimeoutError,
  type MemoryPreparation,
  type RunMemory,
} from "./agent-memory.js";
import {
  ActiveClock,
  type ActiveDeadline,
  AllProvidersFailedError,
  activeDeadline,
  authoredPart,
  bindBaseline,
  type Clock,
  catalogPart,
  changedFiles,
  closeSession,
  createEventStream,
  createPermissionGate,
  createWorktree,
  type EventDelivery,
  type EventStream,
  fallbackNotice,
  formatDuration,
  MessageDraft,
  onSessionClose,
  openSession,
  type PauseAt,
  type PermissionChoice,
  type PermissionGate,
  type PermissionPolicyLink,
  type ReopenedSession,
  reopenSession,
  type SessionResourceControls,
  SessionStartCancelledError,
  SessionStartTimeoutError,
  startWithFallback,
  suspendSession,
  textDigest,
} from "./kernel/index.js";
import { type Processes, recordedAgentAlive } from "./processes.js";
import type { RecordStore } from "./records.js";
import { buildHandoffPrompt, HANDOFF_PROMPT_LIMIT } from "./recovery.js";
import { prepareShownImage, ShownImageError, type ShownImageStore } from "./run-images.js";
import { RunTelemetry } from "./run-telemetry.js";
import { ScriptCalls } from "./script-calls.js";
import type { SessionResourceFactory } from "./session-resources.js";
import {
  classifyStop,
  isLimitStop,
  limitName,
  renderContinue,
  type TurnOutcome,
} from "./stop-reasons.js";
import type {
  FinalRunStatus,
  Mode,
  RecoveryResult,
  ResumeResult,
  RunEvent,
  RunEventBody,
  RunRecord,
  RunStatus,
  RunView,
  StopReason,
} from "./types.js";
import { ACTIVE_STATUSES, RefusedError } from "./types.js";

export interface RunDeps {
  memory?: MemoryFactory;
  /** The user's saved global rules, sent at the start of each turn; absent for the CLI. */
  globalRules?: () => string;
  log?: LogSink;
  usage?: UsageSink;
  /** Where images the agent shows are kept; absent, the run shows none. */
  images?: ShownImageStore;
  agents: Agents;
  git: Git;
  store: RecordStore;
  clock: Clock;
  processes: Processes;
  ownerPid?: number;
  /** One recorded event, in emit order, after its ledger append settled or was deferred. */
  onEvent(event: RunEvent, delivery: EventDelivery): void;
  /** Called when view-only state changes without an event, such as a run starting to stop. */
  onChange(): void;
  warn(message: string): void;
}

export interface RunSettings {
  mode: Mode;
  repoDir: string;
  command: readonly [string, ...string[]];
  env?: Readonly<Record<string, string>>;
  mcpServers?: readonly AgentMcpServer[];
  sessionResources?: SessionResourceFactory;
  /**
   * Additional context sent with each user turn, but not recorded as user-authored text. A host
   * that returns the parts it was built from has them recorded on the turn's envelope.
   */
  promptContext?: (promptId?: string) => string | DescribedText;
  /**
   * The rules of the campaign this run's agent belongs to, delimited, as they are at the start
   * of each turn; undefined, or absent outside a campaign, when there are none.
   */
  campaignRules?: () => string | undefined;
  /** What this run's agent is, as the receiver of its prompts. Defaults to a worker. */
  identity?: Actor;
  /** The work this run belongs to, beyond its own id: its chat. */
  trace?: () => Partial<MessageTrace>;
  turnTimeoutMs: number;
  /**
   * Headless only: how many automatic continue prompts the run may send after turns that stop at
   * a limit (`max_tokens`, `max_turn_requests`). 0 turns automatic continue off. Default 3.
   */
  autoContinueLimit?: number;
  /** How long a cancelled turn may take to end before the agent is killed. */
  cancelGraceMs: number;
  /** Time between SIGTERM and SIGKILL when stopping the agent. */
  killGraceMs: number;
  /** The permission policy chain: the base policy, then restricting policies (K3). */
  policies: readonly PermissionPolicyLink[];
  prompts: Readonly<PromptTemplates>;
  /**
   * Interactive only: saved session-option defaults applied to each newly created ACP session
   * before its first prompt, model first. Restored sessions keep their own reported options.
   */
  initialSettings?: readonly SessionSelection[];
  /** Internal usage attribution for turns started by this run. */
  usageAttribution?: UsageAttribution;
  /**
   * Where a fresh session goes when this run's provider cannot connect at the start of a turn.
   * Absent (the CLI, scheduled jobs): a start failure ends the turn as it always did.
   */
  providerFallback?: ProviderFallback;
}

/**
 * The saved provider order a run falls back through. Only a start falls back: a session that
 * started and then failed is never replayed elsewhere.
 */
export interface ProviderFallback {
  /** The verified providers in the person's saved order; position 1 is the primary. */
  order(): readonly string[];
  /** How to start `provider`, with its own saved session defaults; undefined when it cannot start. */
  target(
    provider: string,
  ): { command: RunSettings["command"]; initialSettings?: readonly SessionSelection[] } | undefined;
  /** The name a person knows `provider` by. */
  displayName(provider: string): string;
  /** Told after run `runId` moved from `from` to `to`, so its owner saves the new provider. */
  adopted?(from: string, to: string, runId: string): void | Promise<void>;
  /**
   * Set for workers: only the run's first session start falls back. A worker's later fresh
   * session (a handoff after a failed restore) stays on its provider, so a worker that has run
   * never changes provider.
   */
  firstStartOnly?: boolean;
}

/** One advertised session option value, identified by the harness's own option ID. */
export interface SessionSelection {
  configId: string;
  value: string;
  name: string;
}

export interface SwitchProviderOptions {
  provider: string;
  command: readonly [string, ...string[]];
  initialSettings?: readonly SessionSelection[];
  /** Bounded conversation summary to prepend on the next turn after switching providers. */
  handoffSummary?: string;
  /** Visible inline chat notification describing the switch/handoff. */
  noteText: string;
  /** Optional expandable detail for the inline handoff notification. */
  noteDetail?: string;
}

type CancelCause = "user" | "timeout" | "shutdown" | "pause";

/** How many changed files a resumed agent is told about by name. */
const RESUME_FILES_LIMIT = 50;

/** Automatic continues a headless run may use when its settings name none (config default). */
const DEFAULT_AUTO_CONTINUE_LIMIT = 3;

interface Outcome {
  status: TurnOutcome;
  reason?: string;
}

interface FinalOutcome {
  status: FinalRunStatus;
  reason?: string;
}

function outcomeOf(reason: StopReason, turn: number): Outcome {
  return classifyStop(reason, turn);
}

/**
 * A run never ends as `limited`: a last turn that stopped at a limit ended normally, so the run
 * finishes with a reason that names the limit (REQ-2.5). No outcome means the run finished.
 */
function finalOutcome(outcome: Outcome | undefined, stopReason?: StopReason): FinalOutcome {
  if (outcome === undefined) return { status: "finished" };
  if (outcome.status !== "limited") return { ...outcome, status: outcome.status };
  const limit =
    stopReason !== undefined && isLimitStop(stopReason) ? limitName(stopReason) : "turn limit";
  return { status: "finished", reason: `last turn stopped at the ${limit}` };
}

function message(error: unknown): string {
  return diagnosticMessage(error);
}

// A restored run keeps its run ID. Keep pending request IDs unique across its live instances.
let permissionSequence = 0;

/** One agent session, in its own worktree or directly in a directory, driven through the run lifecycle. */
export class Run {
  private readonly memory: RunMemory | undefined;
  private readonly telemetry: RunTelemetry;
  private readonly stream: EventStream<RunEvent>;
  private readonly resourceControls: SessionResourceControls;
  private readonly scriptCalls = new ScriptCalls();
  private readonly lifecycleOperation = randomUUID();
  private turnOperation = this.lifecycleOperation;
  private admittedAt?: string;
  private turnStarted = 0;
  private persistenceReported = false;
  private flushReported = false;
  private lastTimedOutUpdate: string | undefined;
  readonly finished: Promise<void>;
  private resolveFinished!: () => void;
  private session: AgentSession | undefined;
  private sessionExited = false;
  private sessionCommands: SessionCommand[] | undefined;
  private modeChanging = false;
  private switching = false;
  private pendingHandoffSummary: string | undefined;
  private reconnecting = false;
  private recovering = false;
  /** Confirmed explicit session-option choices, reapplied to replacement sessions of this run. */
  private readonly chosen = new Map<string, SessionSelection>();
  private chosenModel = false;
  private worktreeCreated = false;
  private turnActive = false;
  /** K-time: runs only while a turn runs, never while a person decides or the run is paused. */
  private readonly active: ActiveClock;
  /** The per-turn deadline, measured on active time. */
  private turnDeadline: ActiveDeadline | undefined;
  /** The run is being taken out of execution; nothing else may use its session meanwhile. */
  private suspending = false;
  private pauseWaiters: (() => void)[] = [];
  /** What the next delivered turn tells the agent about the pause it was resumed from. */
  private pendingResumeNotice: string | undefined;
  private graceTimer: unknown;
  private cancelCause: CancelCause | undefined;
  private lastOutcome: Outcome | undefined;
  private waitingFromIdle = false;
  private readonly gate: PermissionGate;
  private shutdownRequested = false;
  private forced = false;
  private ending = false;
  private readonly startAbort = new AbortController();
  private preparationAbort: AbortController | undefined;
  private provisionalImage: { accept(): void; output: AgentUpdate[] } | undefined;
  /** Images the current turn showed or is preparing, against the per-turn limit. */
  private shownImages = { turn: 0, count: 0 };
  /** Shown images are prepared in order; a turn ends only after its images are recorded. */
  private imageWork: Promise<void> = Promise.resolve();
  private dispatchSettle: ((sent: boolean) => void) | undefined;

  constructor(
    readonly record: RunRecord,
    private readonly deps: RunDeps,
    private readonly settings: RunSettings,
    /** Sequence number of the last event already recorded for this run; 0 for a new run. */
    lastSeq = 0,
  ) {
    this.active = new ActiveClock(deps.clock, record.activeMs ?? 0);
    this.stream = createEventStream<RunEvent>({
      clock: deps.clock,
      lastSeq,
      append: (event) => deps.store.appendEvent(event),
      deliver: (event, delivery) => deps.onEvent(event, delivery),
      appendFailed: (error) => {
        this.persistenceFailure(error);
        deps.warn(`could not write events for run ${this.id}: ${message(error)}`);
      },
    });
    // K3 decides, holds and withdraws asks; this run only presents and records them.
    this.gate = createPermissionGate({
      clock: deps.clock,
      policies: settings.policies,
      headless: settings.mode === "headless",
      // A person who reviews a request may allow it for the session; nobody reviews headless.
      sessionRules: settings.mode === "interactive",
      newId: () => `${record.id}#${++permissionSequence}`,
      accepting: () => this.cancelCause === undefined && !this.ending,
      notify: () => {
        if (this.gate.pending().length === 1) this.waitingFromIdle = this.status === "idle";
        void this.setStatus("waiting");
      },
      decided: (request, answer, by, rule) => this.emitPermission(request, answer, by, rule),
      changed: () => this.permissionSettled(),
    });
    this.resourceControls = {
      idle: () =>
        this.status === "idle" &&
        !this.turnActive &&
        !this.ending &&
        !this.modeChanging &&
        !this.switching &&
        !this.suspending &&
        !this.shutdownRequested,
      canRestore: () =>
        this.session?.restoreSupported === true && this.deps.agents.restore !== undefined,
      reconnect: () => this.reconnect(),
      scriptCall: (report) => this.emit(this.scriptCalls.event(report)),
      showImage: (bytes, caption) => this.showImage(bytes, "tool", caption),
    };
    this.memory =
      settings.mode === "interactive" ? deps.memory?.(record, settings.repoDir) : undefined;
    this.telemetry = new RunTelemetry(record.id, record.agent);
    this.finished = new Promise((resolve) => {
      this.resolveFinished = resolve;
    });
  }

  get id(): string {
    return this.record.id;
  }

  private log(
    event: LogInput["event"],
    outcome: LogInput["outcome"],
    durationMs?: number,
    failure?: Pick<LogInput, "errorCategory" | "errorCode" | "persistenceStage">,
  ): void {
    if (!this.deps.log) return;
    const provider = logInputSchema.shape.provider.safeParse(this.record.agent);
    emitLog(this.deps.log, {
      event,
      outcome,
      operationId: this.turnOperation,
      runId: this.id,
      ...(provider.success && provider.data ? { provider: provider.data } : {}),
      ...(this.record.branch
        ? {
            projectId: createHash("sha256")
              .update(this.settings.repoDir)
              .digest("hex")
              .slice(0, 16),
          }
        : {}),
      ...(durationMs === undefined ? {} : { durationMs: Math.max(0, durationMs) }),
      ...(outcome === "failed" ? { errorCategory: "unknown" as const } : {}),
      ...failure,
    });
  }

  private diagnostic() {
    return this.deps.log
      ? {
          diagnostic: {
            operationId: this.turnOperation,
            runId: this.id,
            ...(this.record.branch
              ? {
                  projectId: createHash("sha256")
                    .update(this.settings.repoDir)
                    .digest("hex")
                    .slice(0, 16),
                }
              : {}),
          },
        }
      : {};
  }

  /** What every physical session of this run is started with. */
  private spec(
    options: { diagnostic?: boolean; name?: string; command?: RunSettings["command"] } = {},
  ): AgentSpec {
    const { settings } = this;
    return {
      name: options.name ?? this.record.agent,
      ...(options.diagnostic === false ? {} : this.diagnostic()),
      ...this.usageSpec(),
      command: options.command ?? settings.command,
      cwd: this.record.worktree,
      ...(settings.env === undefined ? {} : { env: settings.env }),
      ...(settings.mcpServers === undefined ? {} : { mcpServers: settings.mcpServers }),
    };
  }

  /** Opens a physical session through the kernel (K1), with this run's session resources. */
  private open(
    spec: AgentSpec,
    signal: AbortSignal,
    restoreId?: string,
    startTimeoutMs?: number,
  ): Promise<AgentSession> {
    const { settings } = this;
    return openSession(this.deps.agents, spec, {
      clock: this.deps.clock,
      startTimeoutMs: startTimeoutMs ?? settings.turnTimeoutMs,
      signal,
      ...(restoreId === undefined ? {} : { restoreId }),
      ...(settings.sessionResources
        ? {
            resources: {
              factory: settings.sessionResources,
              runId: this.id,
              turnTimeoutMs: settings.turnTimeoutMs,
              controls: this.resourceControls,
            },
          }
        : {}),
    });
  }

  private usageSpec(): { usage?: UsageAttribution } {
    if (!this.deps.usage && !this.settings.usageAttribution) return {};
    const base = this.settings.usageAttribution ?? { surface: "worker" as const };
    const projectId =
      base.projectId ??
      (this.record.branch
        ? createHash("sha256").update(this.settings.repoDir).digest("hex").slice(0, 16)
        : undefined);
    return {
      usage: {
        ...base,
        runId: this.id,
        ...(projectId ? { projectId } : {}),
      },
    };
  }

  /** Resolves once every event this run has emitted so far has reached the subscribers. */
  delivered(): Promise<void> {
    return this.stream.drained();
  }

  get status(): RunStatus {
    return this.record.status;
  }

  get hasWorktree(): boolean {
    return this.worktreeCreated;
  }

  view(): RunView {
    const r = this.record;
    const availableCommands =
      this.session &&
      !this.sessionExited &&
      !this.ending &&
      !this.switching &&
      ACTIVE_STATUSES.has(r.status)
        ? this.sessionCommands
        : undefined;
    return {
      id: r.id,
      agent: r.agent,
      ...(this.session?.imageSupported ? { imageSupported: true } : {}),
      status: r.status,
      ...(r.reason === undefined ? {} : { reason: r.reason }),
      turns: r.turns,
      branch: r.branch,
      worktree: r.worktree,
      ...(r.lastStopReason === undefined ? {} : { lastStopReason: r.lastStopReason }),
      ...(this.lastOutcome ? { lastOutcome: this.lastOutcome.status } : {}),
      ...(r.autoContinues === undefined ? {} : { autoContinues: r.autoContinues }),
      ...(r.sessionState === undefined
        ? {}
        : {
            sessionState: availableCommands
              ? { ...r.sessionState, availableCommands }
              : r.sessionState,
          }),
      modeChanging: this.modeChanging || this.switching || this.suspending,
      ...(r.pausing === undefined ? {} : { pausing: r.pausing }),
      pending: this.gate.pending().map(({ id, request, sessionRule }) => {
        // The input digest stays in the backend.
        const { inputDigest: _digest, ...shown } = request;
        return { id, runId: r.id, ...shown, ...(sessionRule ? { allowForSession: true } : {}) };
      }),
      ...(this.gate.sessionRules().length
        ? { sessionApprovals: this.gate.sessionRules().map((rule) => ({ ...rule })) }
        : {}),
      stopping: this.ending && !this.isFinal(),
      ...(this.admittedAt ? { admittedAt: this.admittedAt } : {}),
      ...(this.turnActive ? { turnStartedAt: new Date(this.turnStarted).toISOString() } : {}),
      ...(this.turnActive && this.cancelCause !== undefined ? { cancelling: true } : {}),
    };
  }

  /** Announces the queued run. */
  queue(): Promise<void> {
    this.log("dispatch.accepted", "succeeded");
    return this.setStatus("queued");
  }

  /** Never rejects: every failure becomes the run's final status. */
  async start(): Promise<void> {
    try {
      this.admittedAt = this.deps.clock.now().toISOString();
      await this.startAndRun();
    } catch (error) {
      await this.end({ status: "failed", reason: message(error) });
    }
  }

  /** Restores a saved ACP session without replaying a previous prompt. */
  async restore(): Promise<RecoveryResult> {
    await this.assertRecoverableAndSafe();
    this.recovering = true;
    try {
      this.turnOperation = randomUUID();
      this.log("recovery.start", "started");
      const previousStatus = this.status;
      const previousReason = this.record.reason;
      const sessionId = this.record.acpSessionId;
      if (!sessionId) {
        this.log("recovery.end", "failed");
        return {
          type: "handoff-required",
          reason: "This run has no saved ACP session ID to restore.",
        };
      }
      if (!this.deps.agents.restore) {
        this.log("recovery.end", "failed");
        return {
          type: "handoff-required",
          reason: "The configured agent launcher does not support ACP session restore.",
        };
      }
      let session: AgentSession;
      try {
        if (this.memory?.restore)
          this.memory.restore(
            buildHandoffPrompt(
              this.record,
              await this.deps.store.readEvents(this.id),
              this.settings.prompts["handoff.summary"],
            ),
          );
        session = await this.openRecovery(this.spec(), sessionId);
      } catch (error) {
        this.log("recovery.end", "failed");
        return { type: "handoff-required", reason: message(error) };
      }
      await this.installSession(session);
      this.record.ownerPid = this.deps.ownerPid ?? process.pid;
      delete this.record.endedAt;
      this.lastOutcome = { status: "finished" };
      const previousOutcome =
        previousStatus === "interrupted"
          ? "The previous turn was interrupted."
          : `This run previously ended with status ${previousStatus}.`;
      this.emit({ type: "note", text: "Reconnected to the earlier agent session." });
      await this.setStatus(
        "idle",
        `${previousOutcome}${previousReason ? ` Recorded reason: ${previousReason}.` : ""} The ACP session was restored; review the worktree before replying.`,
      );
      if (this.shutdownRequested && !this.ending) {
        void this.end(this.finalLastOutcome());
      } else if (this.sessionExited && !this.ending) {
        void this.end({ status: "failed", reason: "the agent exited while idle" });
      }
      this.log("recovery.end", "succeeded");
      return { type: "restored" };
    } finally {
      this.recovering = false;
      if (this.shutdownRequested && !ACTIVE_STATUSES.has(this.status) && !this.ending) {
        this.ending = true;
        this.resolveFinished();
      }
    }
  }

  /**
   * Starts a fresh ACP session in this run's existing worktree. Its first turn sends the bounded
   * summary with the user's message; the transcript records the summary as a note.
   */
  async handoff(
    summary: string,
    text: string,
    reason: string,
    deliveredText = text,
    origin?: "automatic" | PromptSender,
    images?: readonly PromptImage[],
  ): Promise<undefined | { dispatched: Promise<boolean> }> {
    await this.assertRecoverableAndSafe();
    if (summary.trim() === "") throw new Error("the recovery handoff is empty");
    if (summary.length > HANDOFF_PROMPT_LIMIT)
      throw new Error("the recovery handoff exceeds its size limit");
    if (text.trim() === "") throw new Error("the message is empty");
    this.recovering = true;
    try {
      this.memory?.restore?.(summary);
      const sender = promptSender(origin);
      const { request, draft } = this.request(sender, deliveredText);
      const sent = this.handoffTurn(draft, summary, request);
      this.log("recovery.start", "started");
      let session: AgentSession;
      try {
        session = await this.openFresh(
          (spec, timeout) => this.openRecovery(spec, undefined, undefined, timeout),
          this.startAbort.signal,
          false,
        );
      } catch (error) {
        this.log("recovery.end", "failed");
        if (error instanceof AllProvidersFailedError) throw error;
        throw new Error(`could not start a fresh agent session: ${message(error)}`);
      }
      await this.installSession(session);
      this.log("recovery.end", "succeeded");
      this.record.ownerPid = this.deps.ownerPid ?? process.pid;
      delete this.record.endedAt;
      this.lastOutcome = { status: "finished" };
      this.emit({
        type: "note",
        text: `The earlier agent session could not be restored (${reason.replace(/\.$/, "")}). Started a fresh session in the same worktree with a summary of the earlier work.`,
        detail: summary,
      });
      await this.setStatus("running", "Started a fresh session with a handoff summary.");
      if (images?.length) {
        const dispatched = this.dispatchTurn(() =>
          this.runTurn(text, true, true, sent, sender, false, undefined, draft, images),
        );
        return { dispatched };
      } else void this.runTurn(text, true, true, sent, sender, false, undefined, draft);
    } finally {
      this.recovering = false;
      if (this.shutdownRequested && !ACTIVE_STATUSES.has(this.status) && !this.ending) {
        this.ending = true;
        this.resolveFinished();
      }
    }
  }

  /** Replace an idle physical session without manufacturing or replaying a prompt. */
  private async reconnect(): Promise<void> {
    const previous = this.session;
    if (
      this.status !== "idle" ||
      this.turnActive ||
      this.modeChanging ||
      this.switching ||
      this.suspending ||
      this.ending ||
      this.shutdownRequested ||
      !previous?.restoreSupported ||
      !this.deps.agents.restore
    )
      throw new RefusedError("Reconnect requires an idle session with ACP restoration support");
    this.modeChanging = true;
    this.reconnecting = true;
    this.deps.onChange();
    this.session = undefined;
    let previousStopped = false;
    try {
      await closeSession(previous, this.settings.killGraceMs);
      previousStopped = true;
      if (this.shutdownRequested || this.ending) {
        throw new Error("cancelled during shutdown");
      }
      const session = await this.openRecovery(this.spec({ diagnostic: false }), previous.sessionId);
      await this.installSession(session);
      this.emit({
        type: "note",
        text: "Reconnected MCP resources in a fresh ACP session. No prompt was replayed.",
      });
    } catch {
      if (!previousStopped) this.session ??= previous;
      if (this.shutdownRequested || this.ending) {
        await this.end(this.finalLastOutcome());
        throw new RefusedError("Session reconnect cancelled during shutdown");
      }
      this.session ??= previous;
      await this.end({
        status: "failed",
        reason: "Session reconnect failed; no work was replayed",
      });
      throw new RefusedError("Session reconnect failed; start a new session");
    } finally {
      this.reconnecting = false;
      this.modeChanging = false;
      this.deps.onChange();
    }
  }

  /**
   * Starts and verifies a new provider session before retiring the previous one.
   * If startup fails, any live session and persisted provider metadata remain untouched.
   */
  async switchProvider(options: SwitchProviderOptions): Promise<void> {
    if (this.settings.mode !== "interactive")
      throw new RefusedError("Provider switching is only available in interactive sessions");
    const wasEnded = !ACTIVE_STATUSES.has(this.status);
    if (
      (this.status !== "idle" && !wasEnded) ||
      this.status === "paused" ||
      this.suspending ||
      this.turnActive ||
      this.ending ||
      this.modeChanging ||
      this.switching ||
      this.reconnecting ||
      this.recovering ||
      this.shutdownRequested
    ) {
      throw new RefusedError("Provider can be changed only when the session is idle or ended");
    }
    if (wasEnded && (await recordedAgentAlive(this.deps.processes, this.deps.store, this.record))) {
      throw new RefusedError(
        `the leftover agent for run ${this.id} is still alive (process group ${this.record.agentPid}); stop it before switching providers`,
      );
    }
    const summary = options.handoffSummary?.trim() ? options.handoffSummary : undefined;
    if (summary && summary.length > HANDOFF_PROMPT_LIMIT)
      throw new Error("the provider handoff exceeds its size limit");
    this.switching = true;
    if (wasEnded) this.recovering = true;
    this.deps.onChange();
    try {
      this.turnOperation = randomUUID();
      this.log("recovery.start", "started");
      let nextSession: AgentSession;
      try {
        nextSession = await this.openRecovery(
          this.spec({ name: options.provider, command: options.command }),
        );
      } catch (error) {
        this.log("recovery.end", "failed");
        throw new Error(`Could not connect ${options.provider}: ${message(error)}`);
      }
      const previous = this.session;
      this.record.agent = options.provider;
      this.settings.command = options.command;
      if (options.initialSettings?.length) this.settings.initialSettings = options.initialSettings;
      else delete this.settings.initialSettings;
      this.chosen.clear();
      this.chosenModel = false;
      this.record.ownerPid = this.deps.ownerPid ?? process.pid;
      delete this.record.endedAt;
      this.lastOutcome = { status: "finished" };
      this.pendingHandoffSummary = summary;
      if (summary) this.memory?.restore?.(summary);
      // Without this, memory keeps counting the retired session's context and demands a handoff
      // from the empty one before every send.
      else this.memory?.sessionReplaced?.();
      await this.installSession(nextSession);
      if (summary) {
        delete this.record.acpSessionId;
        await this.save();
      }
      await this.applySelections(nextSession);
      this.log("recovery.end", "succeeded");
      this.emit({
        type: "note",
        kind: "handoff",
        text: options.noteText,
        ...(options.noteDetail ? { detail: options.noteDetail } : {}),
      });
      if (wasEnded) await this.setStatus("idle", `Switched provider to ${options.provider}.`);
      else await this.save();
      if (previous !== undefined) {
        await closeSession(previous, this.settings.killGraceMs).catch((error) => {
          this.deps.warn(`could not stop previous provider session: ${message(error)}`);
        });
      }
      if (this.shutdownRequested && !this.ending) {
        void this.end(this.finalLastOutcome());
      } else if (this.sessionExited && !this.ending) {
        void this.end({ status: "failed", reason: "the agent exited while idle" });
      }
    } finally {
      this.switching = false;
      if (wasEnded) this.recovering = false;
      this.deps.onChange();
      if (this.shutdownRequested && !this.ending) {
        if (ACTIVE_STATUSES.has(this.status)) void this.end(this.finalLastOutcome());
        else {
          this.ending = true;
          this.resolveFinished();
        }
      }
    }
  }

  async setMode(value: ModeChange): Promise<void> {
    const change = parseValue(modeChangeSchema, value);
    const session = this.session;
    if (
      this.settings.mode !== "interactive" ||
      this.status !== "idle" ||
      this.ending ||
      this.modeChanging ||
      this.switching ||
      this.suspending ||
      this.sessionExited ||
      !session?.setMode
    ) {
      throw new RefusedError(
        "Session options can be changed only while the connected session is idle",
      );
    }
    if (!supportsModeChange(this.record.sessionState ?? emptySessionState(), change)) {
      throw new RefusedError("This session option is no longer available");
    }
    this.modeChanging = true;
    this.deps.onChange();
    try {
      await session.setMode(change);
      const control = session.sessionState?.settings?.controls.find(
        (item) => item.id === change.configId,
      );
      const option = control?.options.find((item) => item.value === control.currentValue);
      if (control && option && session.sessionState?.settings?.confirmed) {
        // A model change can invalidate dependent reasoning choices; reapply it first.
        if (control.category === "model") {
          this.chosen.clear();
          this.chosenModel = true;
        }
        this.chosen.set(control.id, {
          configId: control.id,
          value: option.value,
          name: option.name,
        });
      }
    } finally {
      this.modeChanging = false;
      this.deps.onChange();
    }
  }

  /**
   * Sends a follow-up prompt to an idle run (desktop app only). State errors throw synchronously;
   * the promise resolves true once the prompt is dispatched and false if it never will be.
   */
  reply(
    text: string,
    origin?: "automatic" | PromptSender,
    deliveredText = text,
    images?: readonly PromptImage[],
  ): Promise<boolean> {
    if (this.settings.mode !== "interactive")
      throw new Error("follow-up prompts are only available in the desktop app");
    if (
      this.status !== "idle" ||
      this.ending ||
      this.modeChanging ||
      this.switching ||
      this.suspending
    ) {
      throw new Error(`run ${this.id} is ${this.status}; you can reply only to an idle run`);
    }
    if (text.trim() === "") throw new Error("the reply is empty");
    if (images?.length && !this.session?.imageSupported)
      throw new Error("Could not send images. Choose a provider and model that accept images.");
    const sender = promptSender(origin);
    // ACP dispatches a session control only at the start of the prompt. Never
    // treat an automatic message, expanded prompt or attachment as a control.
    const command = /^\/(\S+)/.exec(text)?.[1];
    if (
      origin === undefined &&
      !images?.length &&
      deliveredText === text &&
      command &&
      this.sessionCommands?.some(({ name }) => name === command)
    ) {
      // Leave pending resume and handoff context for the next model request.
      return this.dispatchTurn(() =>
        this.runTurn(
          text,
          true,
          false,
          text,
          sender,
          false,
          undefined,
          undefined,
          undefined,
          "session-control",
        ),
      );
    }
    const { request, draft } = this.request(sender, deliveredText);
    // A resumed agent first learns that it was paused; the user's text stays as typed.
    const notice = this.pendingResumeNotice;
    const baseSent = notice ? `${notice}\n\n${request}` : request;
    if (notice)
      draft.prepend(
        catalogPart("context.resume-notice", {
          kind: "notice",
          author: SYSTEM,
          authority: "data-only",
        }),
        notice.length + 2,
      );
    const pendingHandoff = this.pendingHandoffSummary;
    const sent = pendingHandoff ? this.handoffTurn(draft, pendingHandoff, baseSent) : baseSent;
    return this.dispatchTurn(() =>
      this.runTurn(text, true, false, sent, sender, Boolean(pendingHandoff), notice, draft, images),
    );
  }

  private dispatchTurn(start: () => Promise<void>): Promise<boolean> {
    this.settleDispatch(false);
    const dispatched = new Promise<boolean>((resolve) => {
      this.dispatchSettle = resolve;
    });
    const receipt = this.dispatchSettle;
    start()
      .catch((error) => this.end({ status: "failed", reason: message(error) }))
      .finally(() => {
        if (this.dispatchSettle === receipt) this.settleDispatch(false);
      });
    return dispatched;
  }

  /** The run's final outcome from its last turn; a limited last turn finishes the run. */
  private finalLastOutcome(): FinalOutcome {
    return finalOutcome(this.lastOutcome, this.record.lastStopReason);
  }

  /** Ends an idle run. Its final status comes from the last turn. */
  finish(): void {
    if (
      this.status !== "idle" ||
      this.ending ||
      this.modeChanging ||
      this.switching ||
      this.suspending
    ) {
      throw new Error(`run ${this.id} is ${this.status}; you can finish only an idle run`);
    }
    void this.end(this.finalLastOutcome());
  }

  /** Cancels the current turn. Returns false when no turn is in progress. */
  cancelTurn(cause: CancelCause = "user"): boolean {
    const session = this.session;
    const preparing = this.preparationAbort;
    if (!this.turnActive || (session === undefined && preparing === undefined)) return false;
    if (this.cancelCause !== undefined) return true;
    this.cancelCause = cause;
    this.log("cancel.requested", cause === "timeout" ? "timed_out" : "cancelled");
    this.withdrawPending();
    // Before dispatch there is no agent turn to cancel; abort preparation or handoff startup.
    if (preparing !== undefined || session === undefined) {
      preparing?.abort();
      return true;
    }
    if (this.status === "waiting") void this.setStatus("running");
    session.cancel().catch(() => {});
    this.graceTimer = this.deps.clock.setTimeout(
      () => {
        this.log("cancel.escalated", "cancelled");
        void session.stop(this.forced ? 0 : this.settings.killGraceMs).catch(() => {
          this.log("cancel.escalation_failed", "failed");
        });
      },
      this.forced ? 0 : this.settings.cancelGraceMs,
    );
    return true;
  }

  /** Answers an ask, or with "revoke" ends a session rule. */
  answerPermission(id: string, answer: PermissionChoice): boolean {
    return this.gate.answer(id, answer);
  }

  /** Cancels any turn and ends the run. With `force`, skips the grace periods. */
  shutdown(force = false): Promise<void> {
    this.shutdownRequested = true;
    if (force) {
      this.forced = true;
      this.startAbort.abort();
      if (this.session !== undefined) void this.session.stop(0);
      if (this.cancelCause !== undefined && this.session !== undefined) {
        this.deps.clock.clearTimeout(this.graceTimer);
      }
    }
    if (this.reconnecting || this.switching) {
      this.startAbort.abort();
      return this.finished;
    }
    // A pause in progress stops the agent itself, then settles this shutdown.
    if (this.suspending) return this.finished;
    switch (this.status) {
      case "queued":
        void this.end({ status: "cancelled", reason: "cancelled before it started" });
        break;
      case "idle":
        if (!this.ending) void this.end(this.finalLastOutcome());
        break;
      case "running":
      case "waiting":
        if (this.status === "waiting" && this.waitingFromIdle)
          void this.end(this.finalLastOutcome());
        else if (!this.cancelTurn("shutdown")) this.startAbort.abort();
        break;
      default:
        if (this.recovering) {
          this.startAbort.abort();
        } else if (!this.ending) {
          this.ending = true;
          this.resolveFinished();
        }
        break;
    }
    return this.finished;
  }

  /**
   * Pauses this run. `turnEnd` lets the current turn finish first;
   * `now` cancels it. An idle run pauses at once either way. Resolves when the run is paused, or
   * has ended instead. Headless runs are one turn and can only stop.
   */
  pause(at: PauseAt): Promise<void> {
    if (this.settings.mode !== "interactive")
      throw new RefusedError("A headless run is one turn; it can be stopped but not paused");
    if (this.status === "paused") return Promise.resolve();
    const started = this.status === "running" ? this.turnActive : ACTIVE_STATUSES.has(this.status);
    if (
      !started ||
      this.status === "queued" ||
      this.ending ||
      this.switching ||
      this.reconnecting ||
      this.recovering ||
      this.shutdownRequested ||
      (this.modeChanging && !this.turnActive && !this.suspending)
    )
      throw new RefusedError(`run ${this.id} is ${this.status}; only a started run can be paused`);
    const settled = new Promise<void>((resolve) => {
      this.pauseWaiters.push(resolve);
    });
    if (this.suspending) return settled;
    if (!this.turnActive) {
      void this.enterPaused(false);
      return settled;
    }
    // `now` overrides an earlier `turnEnd`, never the other way round.
    if (this.record.pausing !== "now") this.record.pausing = at;
    void this.save();
    this.deps.onChange();
    if (at === "now") this.cancelTurn("pause");
    return settled;
  }

  /**
   * Takes the run out of execution: withdraws pending asks, stops the active clock and the
   * agent's process group, keeps the workspace and the saved session ID, and records a baseline
   * of the worktree so a later resume can say what changed meanwhile.
   */
  private async enterPaused(
    turnCutShort: boolean,
    timing?: { turn: number; completedAt: string },
    turnFailed = false,
  ): Promise<void> {
    if (this.ending || this.suspending || this.status === "paused") return;
    this.suspending = true;
    this.deps.onChange();
    const { record } = this;
    const session = this.session;
    this.session = undefined;
    this.endTurnClock();
    try {
      await suspendSession({
        gate: this.gate,
        active: this.active,
        session,
        graceMs: this.forced ? 0 : this.settings.killGraceMs,
      });
      this.log("process.stopped", "succeeded");
    } catch (error) {
      // A paused run must not leave an agent behind; without proof it stopped, the run fails.
      this.log("process.stopped", "failed");
      this.suspending = false;
      const reason = `could not verify agent cleanup while pausing: ${message(error)}`;
      this.deps.warn(reason);
      return this.end({ status: "failed", reason }, timing);
    }
    // A pause is a normal stop, so the agent's stderr is routine diagnostics, not an error,
    // unless the turn the pause cut short really failed or timed out (REQ-1.3).
    this.emitStderr(session?.stderrTail() ?? "", turnFailed ? "error" : "diagnostic");
    // Only a run's own worktree is captured; a shared directory is never snapshotted here.
    const tasks = this.deps.git.tasks;
    let baseline: string | undefined;
    if (tasks && record.branch !== null && this.worktreeExists())
      baseline = await bindBaseline({ capture: () => tasks.snapshot(record.worktree) }).then(
        (bound) => bound.baseline,
        () => undefined,
      );
    record.pause = {
      at: this.deps.clock.now().toISOString(),
      turnCutShort,
      ...(baseline === undefined ? {} : { baseline }),
    };
    delete record.pausing;
    await this.setStatus(
      "paused",
      turnCutShort ? "Paused; the last turn was cut short." : "Paused.",
      timing,
    );
    this.suspending = false;
    this.deps.onChange();
    this.settlePauseWaiters();
    if (this.shutdownRequested && !this.ending) {
      this.ending = true;
      // The run is reported over here, not in `end`, so the paused record is flushed here.
      await this.flushTurn();
      this.resolveFinished();
    }
  }

  /** A recovered run was created by an earlier process, which made its worktree. */
  private worktreeExists(): boolean {
    return this.worktreeCreated || this.record.turns > 0;
  }

  /**
   * Resumes a paused run without sending or replaying a prompt. The saved ACP session is
   * restored when the provider supports it, so the agent keeps its context; otherwise a fresh
   * session starts and the next turn carries a handoff summary built from the ledger. Either
   * way the next turn tells the agent that the run was paused, whether its last turn was cut
   * short, and which worktree files changed while it was paused.
   */
  async resume(): Promise<ResumeResult> {
    const { record } = this;
    if (
      this.status !== "paused" ||
      this.ending ||
      this.suspending ||
      this.recovering ||
      this.shutdownRequested
    )
      throw new RefusedError(`run ${this.id} is ${this.status}; only a paused run can be resumed`);
    if (record.discardedAt !== undefined)
      throw new RefusedError(`run ${this.id} was discarded and cannot be resumed`);
    if (await recordedAgentAlive(this.deps.processes, this.deps.store, record))
      throw new RefusedError(
        `the leftover agent for run ${this.id} is still alive (process group ${record.agentPid}); stop it before resuming`,
      );
    this.recovering = true;
    try {
      this.turnOperation = randomUUID();
      this.log("recovery.start", "started");
      const pause = record.pause;
      let summary: string | undefined;
      let reopened: ReopenedSession;
      try {
        const { settings } = this;
        reopened = await reopenSession(this.deps.agents, this.spec(), {
          clock: this.deps.clock,
          startTimeoutMs: settings.turnTimeoutMs,
          signal: this.startAbort.signal,
          sessionId: record.acpSessionId,
          ...(settings.sessionResources
            ? {
                resources: {
                  factory: settings.sessionResources,
                  runId: this.id,
                  turnTimeoutMs: settings.turnTimeoutMs,
                  controls: this.resourceControls,
                },
              }
            : {}),
          beforeFresh: async () => {
            if (this.shutdownRequested) throw new Error("cancelled during shutdown");
            summary = buildHandoffPrompt(
              record,
              await this.deps.store.readEvents(this.id),
              this.settings.prompts["handoff.summary"],
            );
          },
        });
      } catch (error) {
        // The run stays paused and can be resumed again.
        this.log("recovery.end", "failed");
        throw new Error(`could not resume run ${this.id}: ${message(error)}`);
      }
      const { session, restored } = reopened;
      const changed =
        pause?.baseline === undefined
          ? undefined
          : await changedFiles(this.deps.git, record.worktree, pause.baseline).then(
              (files) => files.map((file) => file.path),
              () => undefined,
            );
      await this.installSession(session);
      record.ownerPid = this.deps.ownerPid ?? process.pid;
      this.lastOutcome ??= { status: "finished" };
      if (summary !== undefined) {
        // Until the summary is delivered, the fresh session knows nothing worth restoring.
        this.pendingHandoffSummary = summary;
        this.memory?.restore?.(summary);
        delete record.acpSessionId;
        await this.applySelections(session);
      }
      this.pendingResumeNotice = renderResumeNotice({
        pausedAt: pause?.at ?? "an unknown time",
        turnCutShort: pause?.turnCutShort === true,
        restored,
        ...(changed === undefined
          ? {}
          : { changed: changed.slice(0, RESUME_FILES_LIMIT), changedCount: changed.length }),
      });
      delete record.pause;
      this.emit({
        type: "note",
        text: restored
          ? "Resumed the paused run in its earlier agent session. No prompt was replayed."
          : "Resumed the paused run in a fresh agent session with a summary of the earlier work. No prompt was replayed.",
        ...(summary === undefined ? {} : { detail: summary }),
      });
      await this.setStatus("idle", "Resumed after a pause.");
      if (this.shutdownRequested && !this.ending) {
        void this.end(this.finalLastOutcome());
      } else if (this.sessionExited && !this.ending) {
        void this.end({ status: "failed", reason: "the agent exited while idle" });
      }
      this.log("recovery.end", "succeeded");
      return { type: restored ? "restored" : "handoff" };
    } finally {
      this.recovering = false;
      if (this.shutdownRequested && !ACTIVE_STATUSES.has(this.status) && !this.ending) {
        this.ending = true;
        this.resolveFinished();
      }
    }
  }

  private isFinal(): boolean {
    return !ACTIVE_STATUSES.has(this.status);
  }

  private async startAndRun(): Promise<void> {
    if (this.ending || this.shutdownRequested) {
      return this.end({ status: "cancelled", reason: "cancelled before it started" });
    }
    const { git } = this.deps;
    const { record, settings } = this;
    await this.setStatus("running");
    if (record.branch !== null && record.base !== null) {
      try {
        const spec = {
          repoDir: settings.repoDir,
          path: record.worktree,
          branch: record.branch,
          base: record.base,
        };
        await createWorktree(
          git,
          spec,
          settings.mode === "interactive" ? this.startAbort.signal : undefined,
        );
        this.worktreeCreated = true;
        this.log("worktree.create", "succeeded");
      } catch (error) {
        this.log("worktree.create", "failed");
        if (settings.mode === "interactive" && this.shutdownRequested)
          return this.end({ status: "cancelled", reason: "cancelled before the agent started" });
        return this.end({
          status: "failed",
          reason: `could not create the worktree: ${message(error)}`,
        });
      }
    }
    if (this.shutdownRequested) {
      return this.end({ status: "cancelled", reason: "cancelled before the agent started" });
    }

    let session: AgentSession;
    try {
      session = await this.openFresh(
        (spec, timeout) => this.open(spec, this.startAbort.signal, undefined, timeout),
        this.startAbort.signal,
      );
    } catch (error) {
      const timedOut = error instanceof SessionStartTimeoutError;
      const cause = timedOut ? error.cause : error;
      if (cause instanceof AgentStartError) this.emitStderr(cause.stderrTail, "error");
      this.showProviderError(cause);
      if (timedOut) return this.end({ status: "timed_out", reason: error.message });
      // The agent finished starting after shutdown began; the kernel already stopped it.
      if (error instanceof SessionStartCancelledError)
        return this.end({ status: "cancelled", reason: "cancelled before the first prompt" });
      if (this.shutdownRequested) {
        return this.end({ status: "cancelled", reason: "cancelled before the agent started" });
      }
      return this.end({ status: "failed", reason: message(error) });
    }
    await this.installSession(session);
    await this.applySelections(session);

    if (this.shutdownRequested) {
      return this.end({ status: "cancelled", reason: "cancelled before the first prompt" });
    }
    if (this.sessionExited)
      return this.end({ status: "failed", reason: "the agent exited before the first prompt" });
    if (record.firstPrompt === "") {
      this.lastOutcome = { status: "finished", reason: "no prompt was sent" };
      await this.setStatus("idle", "no prompt yet");
      return;
    }
    // A dispatched worker's first prompt was written by its orchestrator, not typed here.
    const author = record.firstPromptSender;
    await this.runTurn(
      record.firstPrompt,
      true,
      false,
      undefined,
      author === undefined ? undefined : { channel: "dispatch", ...author },
    );
  }

  /** Saved defaults overlaid with this run's explicit choices, in application order. */
  private selections(): SessionSelection[] {
    if (this.settings.mode !== "interactive") return [];
    const merged = new Map<string, SessionSelection>();
    // Saved reasoning values belong to the saved model; an explicit model replaces them all.
    for (const item of this.chosenModel ? [] : (this.settings.initialSettings ?? []))
      merged.set(item.configId, item);
    for (const [id, item] of this.chosen) merged.set(id, item);
    return [...merged.values()];
  }

  /**
   * Applies saved or explicit session options to a newly created session. Unavailable or refused
   * values are reported and skipped; the session keeps the connector's own current value.
   */
  private async applySelections(
    session: AgentSession,
    signal = this.startAbort.signal,
  ): Promise<void> {
    const selections = this.selections();
    if (selections.length === 0) return;
    const controls = session.sessionState?.settings?.controls;
    selections.sort(
      (a, b) =>
        Number(controls?.find((c) => c.id === b.configId)?.category === "model") -
        Number(controls?.find((c) => c.id === a.configId)?.category === "model"),
    );
    this.modeChanging = true;
    this.deps.onChange();
    try {
      for (const selection of selections) {
        signal.throwIfAborted();
        if (this.sessionExited) throw new Error("the agent exited while applying session settings");
        if (this.session !== session || this.shutdownRequested || this.ending) return;
        const state = session.sessionState ?? emptySessionState();
        const control = state.settings?.controls.find((item) => item.id === selection.configId);
        if (control?.currentValue === selection.value && state.settings?.confirmed) continue;
        const change = {
          source: "config" as const,
          configId: selection.configId,
          value: selection.value,
        };
        if (!session.setMode || !control?.options.some((item) => item.value === selection.value)) {
          this.emit({
            type: "note",
            text: `Saved default "${selection.name}" isn't available; using the connector's current value.`,
          });
          continue;
        }
        let abort = () => {};
        try {
          await Promise.race([
            session.setMode(change),
            new Promise<never>((_, reject) => {
              abort = () => reject(new Error("session settings cancelled"));
              signal.addEventListener("abort", abort, { once: true });
              if (signal.aborted) abort();
            }),
            session.exited.then(() => {
              throw new Error("the agent exited while applying session settings");
            }),
          ]);
          signal.throwIfAborted();
          if (this.sessionExited)
            throw new Error("the agent exited while applying session settings");
          if (
            !session.sessionState?.settings?.confirmed ||
            session.sessionState.settings.controls.find((c) => c.id === selection.configId)
              ?.currentValue !== selection.value
          )
            throw new Error("Session option was not confirmed");
        } catch (error) {
          if (signal.aborted) {
            // A pending setter must not outlive preparation or leave a busy session reusable.
            await closeSession(session, this.forced ? 0 : this.settings.killGraceMs);
            if (this.session === session) this.session = undefined;
            if (this.shutdownRequested) return;
            throw error;
          }
          if (this.sessionExited) throw error;
          this.emit({
            type: "note",
            text: `Saved default "${selection.name}" could not be confirmed; using the connector's reported value (which may be unconfirmed).`,
          });
        } finally {
          signal.removeEventListener("abort", abort);
        }
      }
    } finally {
      this.modeChanging = false;
      this.deps.onChange();
    }
  }

  private async installSession(session: AgentSession): Promise<void> {
    this.session = session;
    this.sessionExited = false;
    if (session.sessionState || this.record.sessionState) {
      this.emit({ type: "sessionState", state: session.sessionState ?? emptySessionState() });
    }
    onSessionClose(
      session,
      session.onUpdate((update) => {
        if (
          this.session === session &&
          (update.type !== "sessionState" || (!this.sessionExited && !this.ending))
        ) {
          if (update.type === "toolCall") this.provisionalImage?.accept();
          if (update.type === "imageContent") this.showAgentImage(update.data);
          else if (
            this.provisionalImage &&
            (update.type === "message" || update.type === "thought")
          )
            this.provisionalImage.output.push(update);
          else this.emit(update.type === "toolCall" ? this.scriptCalls.observe(update) : update);
        }
      }),
    );
    this.gate.bind(session);
    void session.exited.then(() => {
      if (this.session !== session) return;
      this.sessionExited = true;
      if (
        (this.status === "idle" || (this.status === "waiting" && this.waitingFromIdle)) &&
        !this.ending
      ) {
        void this.end({ status: "failed", reason: "the agent exited while idle" });
      }
    });

    this.record.agentPid = session.pid;
    delete this.record.agentIdentity;
    delete this.record.ownerIdentity;
    this.record.agentCommand = this.settings.command;
    this.record.acpSessionId = session.sessionId;
    const commandLine = await this.deps.processes.commandLine(session.pid).catch(() => undefined);
    if (commandLine === undefined) delete this.record.agentCommandLine;
    else this.record.agentCommandLine = commandLine;
    await this.save();
  }

  private async assertRecoverableAndSafe(): Promise<void> {
    if (
      ACTIVE_STATUSES.has(this.status) ||
      this.ending ||
      this.recovering ||
      this.shutdownRequested
    ) {
      throw new RefusedError(`run ${this.id} is ${this.status}; only ended runs can be recovered`);
    }
    if (this.status === "paused")
      throw new RefusedError(`run ${this.id} is paused; resume it instead of recovering it`);
    if (await recordedAgentAlive(this.deps.processes, this.deps.store, this.record)) {
      throw new RefusedError(
        `the leftover agent for run ${this.id} is still alive (process group ${this.record.agentPid}); stop it before retrying`,
      );
    }
  }

  /** Opens a replacement session; a start cancelled by shutdown reads as such. */
  private async openRecovery(
    spec: AgentSpec,
    restoreId?: string,
    cancel: AbortSignal = this.startAbort.signal,
    startTimeoutMs?: number,
  ): Promise<AgentSession> {
    try {
      return await this.open(spec, cancel, restoreId, startTimeoutMs);
    } catch (error) {
      if (error instanceof SessionStartCancelledError) throw new Error("cancelled during shutdown");
      throw error;
    }
  }

  /**
   * Opens a fresh session at the start of a turn. When the run's provider cannot connect, falls
   * back once through the saved provider order (see `startWithFallback`) and moves the run to the
   * provider that started, as a manual switch would: its command, its own saved session defaults
   * and, through the session name, its Code Mode choice. Autonomy and approvals are the run's and
   * do not change. A person-only notice says why; the reason is provider text, so it is never
   * sent to an agent.
   */
  private async openFresh(
    opener: (spec: AgentSpec, startTimeoutMs?: number) => Promise<AgentSession>,
    signal: AbortSignal,
    /** True for the run's first session start; false for a handoff's fresh session. */
    firstStart = true,
  ): Promise<AgentSession> {
    const fallback = this.settings.providerFallback;
    if (!fallback || (fallback.firstStartOnly && !firstStart)) return opener(this.spec());
    const from = this.record.agent;
    const started = await startWithFallback({
      first: from,
      order: () => fallback.order().filter((id) => id === from || fallback.target(id)),
      aborted: () => signal.aborted || this.shutdownRequested,
      displayName: (id) => fallback.displayName(id),
      attempt: ({ provider, deadlineMs }) => {
        const command =
          provider === from ? this.settings.command : fallback.target(provider)?.command;
        if (!command) throw new AgentStartError(`${provider} is not connected`, "");
        return opener(this.spec({ name: provider, command }), deadlineMs);
      },
    });
    const to = started.provider;
    if (to === from) return started.value;
    const target = fallback.target(to);
    this.record.agent = to;
    if (target) {
      this.settings.command = target.command;
      if (target.initialSettings?.length) this.settings.initialSettings = target.initialSettings;
      else delete this.settings.initialSettings;
    }
    this.chosen.clear();
    this.chosenModel = false;
    const reason = started.failures[0]?.reason ?? "the agent did not start";
    this.emit({
      type: "note",
      tone: "warning",
      text: fallbackNotice(fallback.displayName(from), fallback.displayName(to), reason),
    });
    try {
      await fallback.adopted?.(from, to, this.id);
    } catch (error) {
      this.deps.warn(`could not save the fallback provider: ${message(error)}`);
    }
    return started.value;
  }

  /** Ends a turn whose request was never dispatched, keeping its text visible. */
  private async notSent(
    statusSaved: Promise<void>,
    note: string | undefined,
    text: string,
  ): Promise<void> {
    this.endTurnClock();
    this.withdrawPending();
    this.settleDispatch(false);
    await statusSaved;
    if (note) this.emit({ type: "note", text: note, detail: text, tone: "warning" });
    if (this.shutdownRequested)
      return this.end({ status: "cancelled", reason: "cancelled before dispatch" });
    if (this.session === undefined)
      return this.end(
        this.cancelCause
          ? { status: "cancelled", reason: "cancelled during context handoff" }
          : { status: "failed", reason: "the context handoff session could not start" },
      );
    if (this.sessionExited)
      return this.end({ status: "failed", reason: "the agent exited during context handoff" });
    // Nothing was dispatched, so a pause requested meanwhile cut no turn short.
    if (this.record.pausing !== undefined) return this.enterPaused(false);
    await this.setStatus("idle", "Message not sent.");
  }

  /** One request as delivered: the host's context, the heading that ends it, then the text. */
  private request(
    sender: PromptSender,
    deliveredText: string,
  ): { request: string; draft: MessageDraft } {
    const supplied = this.settings.promptContext?.(sender.part?.promptId);
    const context = typeof supplied === "string" ? supplied : supplied?.text;
    const heading = sender.automatic
      ? "--- Automatic Code60 update (not written by the user) ---"
      : "--- User request ---";
    const draft = new MessageDraft();
    if (context) {
      if (supplied !== undefined && typeof supplied !== "string") draft.appendAll(supplied.parts);
      else draft.append(authoredPart(SYSTEM, "contract"), context);
      draft.append(
        catalogPart("context.turn-delimiter", {
          kind: "notice",
          author: SYSTEM,
          authority: "data-only",
        }),
        heading.length + 3,
      );
    }
    draft.append(sender.part ?? authoredPart(sender.from), deliveredText);
    return {
      request: context ? `${context}\n\n${heading}\n${deliveredText}` : deliveredText,
      draft,
    };
  }

  /** Wraps a first turn in the handoff summary of the session it replaces. */
  private handoffTurn(draft: MessageDraft, summary: string, message: string): string {
    const template = this.settings.prompts["handoff.first-turn"];
    const sent = renderPrompt("handoff.first-turn", template, { summary, message });
    draft.prepend(
      catalogPart(
        "handoff.summary",
        { kind: "quoted", author: agentActor("worker", this.id), authority: "data-only" },
        this.settings.prompts["handoff.summary"],
      ),
      summary,
    );
    draft.prepend(
      catalogPart(
        "handoff.first-turn",
        { kind: "notice", author: SYSTEM, authority: "may-instruct" },
        template,
      ),
      sent.length - message.length - summary.length,
    );
    return sent;
  }

  /**
   * The envelope of one delivered turn. Its text is stored by content hash; a store that cannot
   * keep it is reported once and never stops the turn.
   */
  private envelope(draft: MessageDraft, sender: PromptSender, sent: string): AgentMessage {
    const sealed = draft.seal(
      {
        channel: sender.channel,
        intent: "instruct",
        from: sender.from,
        to: { ...(this.settings.identity ?? agentActor("worker")), id: this.id },
        ...(sender.onBehalfOf === undefined ? {} : { onBehalfOf: sender.onBehalfOf }),
        trace: {
          traceId: this.id,
          ...this.settings.trace?.(),
          ...sender.trace,
          runId: this.id,
        },
      },
      sent,
    );
    void this.deps.store.putBlob(sent).catch((error) => {
      this.persistenceFailure(error);
      this.deps.warn(`could not keep the delivered prompt of run ${this.id}: ${message(error)}`);
    });
    return sealed;
  }

  private settleDispatch(sent: boolean): void {
    const settle = this.dispatchSettle;
    this.dispatchSettle = undefined;
    settle?.(sent);
  }

  /**
   * One turn, then the turn's flush to the drive. Every caller starts a turn here, so however
   * the turn ends (answered, failed, stopped, timed out, paused), what it wrote is flushed. A
   * turn that ends the run leaves the flush to `end` (or to `enterPaused`, for a pause during a
   * shutdown), which runs it before the run is reported over. Some paths ask for the flush twice:
   * each turn of an automatic continue asks before the next starts and again as the chain
   * unwinds, and a turn that throws asks here and again when its caller ends the run. A second
   * flush finds nothing waiting, so each file still reaches the drive once.
   */
  private async runTurn(...turn: Parameters<typeof Run.prototype.turn>): Promise<void> {
    try {
      await this.turn(...turn);
    } finally {
      if (!this.ending) await this.flushTurn();
    }
  }

  /**
   * Makes what this run wrote durable: its record, its events, and whatever else the host wrote
   * to private storage meanwhile. Writes are not flushed one by one (a flush takes milliseconds),
   * so a power loss loses at most the turn in progress. A failed flush never fails the turn: what
   * was written is still written, and the run warns once.
   */
  private async flushTurn(): Promise<void> {
    try {
      await this.deps.store.flush?.(this.id);
    } catch (error) {
      if (this.flushReported) return;
      this.flushReported = true;
      this.deps.warn(`could not flush the records of run ${this.id} to disk: ${message(error)}`);
    }
  }

  private async turn(
    text: string,
    setInitialPrompt = true,
    preserveInterruptedOnFailure = false,
    sent = text,
    origin?: "automatic" | PromptSender,
    consumePendingHandoff = false,
    resumeNotice?: string,
    draft = new MessageDraft().append(
      promptSender(origin).part ?? authoredPart(promptSender(origin).from),
      sent,
    ),
    images?: readonly PromptImage[],
    kind: "prompt" | "session-control" = "prompt",
  ): Promise<void> {
    const sender = promptSender(origin);
    let session = this.session as AgentSession;
    const { clock } = this.deps;
    const { settings } = this;
    this.record.turns += 1;
    this.turnOperation = randomUUID();
    this.turnStarted = clock.now().getTime();
    this.log("turn.start", "started");
    const turn = this.record.turns;
    const initial = setInitialPrompt && this.record.firstPrompt === "";
    if (initial && !images?.length) this.record.firstPrompt = text;
    this.cancelCause = undefined;
    this.turnActive = true;
    const statusSaved = this.status === "running" ? Promise.resolve() : this.setStatus("running");
    // The turn deadline counts active time only: it stands still while a person decides.
    this.track();
    this.turnDeadline = activeDeadline(clock, this.active, settings.turnTimeoutMs, () =>
      this.cancelTurn("timeout"),
    );
    this.turnDeadline.sync();

    let stopReason: StopReason | undefined;
    let failure: unknown;
    let memoryUsed: string[] = [];
    try {
      // Let the host publish the live handoff before a saved option can wait for human approval.
      if (preserveInterruptedOnFailure) {
        const abort = new AbortController();
        this.preparationAbort = abort;
        try {
          await this.applySelections(
            session,
            AbortSignal.any([abort.signal, this.startAbort.signal]),
          );
        } finally {
          this.preparationAbort = undefined;
        }
        if (this.cancelCause || this.shutdownRequested)
          return await this.notSent(statusSaved, "Cancelled before this message was sent.", text);
      }
      const sessionControl = kind === "session-control";
      // User-authored rules lead every model request; the recorded prompt keeps the typed text.
      // A campaign's rules come after the global rules and before the operating context.
      const campaignRules = sessionControl ? undefined : this.settings.campaignRules?.();
      if (campaignRules) {
        sent = `${campaignRules}\n\n${sent}`;
        draft.prepend(
          catalogPart("context.campaign-rules", {
            kind: "rules",
            author: PERSON,
            authority: "may-instruct",
          }),
          campaignRules.length + 2,
        );
      }
      const rules = sessionControl ? "" : (this.deps.globalRules?.() ?? "");
      if (rules.trim() !== "") {
        const rendered = renderGlobalRules(rules);
        sent = `${rendered}\n\n${sent}`;
        draft.prepend(
          catalogPart("context.global-rules", {
            kind: "rules",
            author: PERSON,
            authority: "may-instruct",
          }),
          rendered.length + 2,
        );
      }
      if (!sessionControl && this.memory) {
        const abort = new AbortController();
        this.preparationAbort = abort;
        const signal = AbortSignal.any([this.startAbort.signal, abort.signal]);
        const stopped = () => this.cancelCause !== undefined || this.shutdownRequested;
        try {
          let preparation: MemoryPreparation;
          try {
            preparation = await this.memory.prepare(
              {
                text,
                delivered: sent,
                turn,
                usage: this.record.sessionState?.usage ?? null,
              },
              signal,
            );
          } catch (error) {
            if (!stopped() && error instanceof MemoryGenerationTimeoutError) {
              // The mailbox can retry an undelivered update. Keep one inline
              // notice for identical retries, but always show a person's request.
              const digest = sender.automatic ? textDigest(text) : undefined;
              const repeated = digest !== undefined && digest === this.lastTimedOutUpdate;
              this.lastTimedOutUpdate = digest;
              return await this.notSent(
                statusSaved,
                repeated
                  ? undefined
                  : sender.automatic
                    ? "Could not send the automatic update. The conversation summary timed out."
                    : "Could not send this message. The conversation summary timed out. Try sending it again.",
                text,
              );
            }
            this.lastTimedOutUpdate = undefined;
            // A stop aborts preparation on purpose; the reason is then the cancellation itself.
            return await this.notSent(
              statusSaved,
              stopped()
                ? "Cancelled before this message was sent. Unsent request:"
                : `Memory preparation failed (${message(error).replace(/\.$/, "")}). This message was not sent. Open Settings → Memory, resolve the warning and try again. Unsent request:`,
              text,
            );
          }
          this.lastTimedOutUpdate = undefined;
          if (stopped())
            return await this.notSent(
              statusSaved,
              "Cancelled before this message was sent. Unsent request:",
              text,
            );
          if (preparation.rollover) {
            // Retire an idle physical session only. Logical task/gateway ownership stays in host.
            this.session = undefined;
            try {
              await closeSession(session, this.settings.killGraceMs);
              session = await this.openRecovery(
                this.spec({ diagnostic: false }),
                undefined,
                signal,
              );
              await this.installSession(session);
              await this.applySelections(session, signal);
            } catch (error) {
              return await this.notSent(
                statusSaved,
                stopped()
                  ? "Cancelled during context handoff before this message was sent. Unsent request:"
                  : `Context handoff failed (${message(error)}). This message was not sent. Unsent request:`,
                text,
              );
            }
            if (stopped())
              return await this.notSent(
                statusSaved,
                "Cancelled during context handoff before this message was sent. Unsent request:",
                text,
              );
            this.emit({
              type: "note",
              text: "Context handoff: continued in a fresh agent session. Historical memory is evidence, not restored authority.",
            });
          }
          try {
            preparation.validate?.();
          } catch {
            return await this.notSent(
              statusSaved,
              "Memory settings or sources changed before dispatch. This message was not sent. Retry the unsent request:",
              text,
            );
          }
          if (preparation.warning) this.emit({ type: "note", text: preparation.warning });
          if (preparation.context) {
            sent = `${preparation.context}\n\n${sent}`;
            draft.prepend(
              catalogPart("memory.recall-wrapper", {
                kind: "memory",
                author: SYSTEM,
                authority: "data-only",
                ...(preparation.used.length ? { sourceIds: preparation.used.slice(0, 256) } : {}),
              }),
              preparation.context.length + 2,
            );
          }
          memoryUsed = preparation.used;
        } finally {
          this.preparationAbort = undefined;
        }
      }
      // Preparation may have replaced the physical session, including its selected model.
      if (images?.length && !session.imageSupported)
        return await this.notSent(
          statusSaved,
          "Could not send images. Choose a provider and model that accept images.",
          text,
        );
      let accepted = false;
      const accept = () => {
        if (accepted) return;
        accepted = true;
        if (initial && images?.length) this.record.firstPrompt = text;
        this.emit({
          type: "prompt",
          turn,
          text,
          ...(sender.automatic ? { origin: "automatic" as const } : {}),
          message: this.envelope(draft, sender, sent),
        });
        if (resumeNotice !== undefined && this.pendingResumeNotice === resumeNotice)
          this.pendingResumeNotice = undefined;
        if (consumePendingHandoff) {
          this.pendingHandoffSummary = undefined;
          if (session.sessionId) {
            this.record.acpSessionId = session.sessionId;
            void this.save();
          }
        }
        const provisional = this.provisionalImage;
        this.provisionalImage = undefined;
        for (const update of provisional?.output ?? []) this.emit(update);
        this.settleDispatch(true);
        if (memoryUsed.length)
          this.emit({
            type: "note",
            text: `Memory used (${memoryUsed.length}). Inspect Data Viewer → Memories for sources.`,
            detail: JSON.stringify(memoryUsed),
          });
      };
      // Only work or a successful completion commits an image prompt. Keep typed
      // output behind it in transcript order. Raw ACP evidence is always recorded.
      if (images?.length) this.provisionalImage = { accept, output: [] };
      else accept();
      try {
        const args: Parameters<AgentSession["prompt"]> = images?.length
          ? [sent, images, accept]
          : [sent];
        stopReason = await session.prompt(...args);
        if (stopReason !== "refusal" && stopReason !== "cancelled") accept();
      } catch (cause) {
        if (!images?.length) throw cause;
        if (accepted) throw new Error("The agent stopped during the image turn.");
      } finally {
        this.provisionalImage = undefined;
      }
      if (!accepted)
        return await this.notSent(
          statusSaved,
          "Could not send images. Check the provider and model and try again.",
          text,
        );
    } catch (error) {
      failure = error;
    }
    const completedAt = clock.now().toISOString();
    // Images the agent showed belong to this turn, so they are recorded before it ends.
    await this.imageWork;
    this.endTurnClock();
    this.withdrawPending();
    await statusSaved;

    const cause = this.cancelCause;
    const causeOutcome = (c: CancelCause): Outcome =>
      c === "timeout"
        ? {
            status: "timed_out",
            reason: `turn ${turn} exceeded the ${formatDuration(settings.turnTimeoutMs)} turn timeout`,
          }
        : {
            status: "cancelled",
            reason:
              c === "user"
                ? "the turn was cancelled"
                : c === "pause"
                  ? "the turn was cancelled to pause the run"
                  : "cancelled during shutdown",
          };

    if (stopReason === undefined) {
      this.log(
        "turn.end",
        cause === "timeout" ? "timed_out" : cause ? "cancelled" : "failed",
        clock.now().getTime() - this.turnStarted,
      );
      if (cause === undefined) this.showProviderError(failure);
      // The agent never answered the cancellation; the pause still completes.
      // A turn that failed or timed out keeps its output as an error (REQ-1.3).
      if (this.record.pausing !== undefined && !this.shutdownRequested)
        return this.enterPaused(
          true,
          { turn, completedAt },
          cause === undefined || cause === "timeout",
        );
      if (preserveInterruptedOnFailure) {
        return this.end(
          {
            status: "interrupted",
            reason: `the handoff session could not complete: ${message(failure)}`,
          },
          { turn, completedAt },
          // The handoff turn failed or timed out, so its output is an error (REQ-1.3).
          cause === undefined || cause === "timeout",
        );
      }
      return this.end(
        cause !== undefined ? causeOutcome(cause) : { status: "failed", reason: message(failure) },
        { turn, completedAt },
      );
    }
    this.record.lastStopReason = stopReason;
    const outcome =
      cause !== undefined && (cause === "timeout" || stopReason === "cancelled")
        ? causeOutcome(cause)
        : outcomeOf(stopReason, turn);
    this.log(
      "turn.end",
      // A limited turn ended normally; the run may still continue it.
      outcome.status === "finished" || outcome.status === "limited" ? "succeeded" : outcome.status,
      clock.now().getTime() - this.turnStarted,
    );
    this.emit({ type: "turnEnd", turn, stopReason, completedAt, outcome: outcome.status });
    if (this.shutdownRequested) return this.end(finalOutcome(outcome, stopReason));
    if (settings.mode === "headless") {
      if (outcome.status !== "limited" || !isLimitStop(stopReason)) return this.end(outcome);
      // A pause requested meanwhile wins over continuing; the limited turn ended normally.
      if (this.record.pausing !== undefined) return this.enterPaused(false, { turn, completedAt });
      const used = this.record.autoContinues ?? 0;
      const limit = settings.autoContinueLimit ?? DEFAULT_AUTO_CONTINUE_LIMIT;
      if (used >= limit)
        return this.end(
          { status: "failed", reason: `${outcome.reason} after ${used} automatic continue(s)` },
          { turn, completedAt },
        );
      this.record.autoContinues = used + 1;
      await this.save();
      // The turn that just ended is flushed before the next one starts.
      await this.flushTurn();
      this.emit({
        type: "note",
        text: `Automatic continue ${used + 1} of ${limit}: ${outcome.reason}`,
      });
      return this.runTurn(
        renderContinue(stopReason, settings.prompts),
        false,
        false,
        undefined,
        "automatic",
      );
    }

    this.lastOutcome = outcome;
    // A limited turn ended normally, so a pause after it did not cut the turn short.
    if (this.record.pausing !== undefined)
      return this.enterPaused(outcome.status !== "finished" && outcome.status !== "limited");
    const note = cause === "timeout" ? " (turn timed out)" : "";
    await this.setStatus("idle", `turn ${turn} ended: ${stopReason}${note}`);
    if (this.sessionExited && !this.ending) {
      return this.end(
        outcome.status === "finished" || outcome.status === "limited"
          ? { status: "failed", reason: "the agent exited while idle" }
          : outcome,
      );
    }
  }

  /**
   * Asks the user about something Code60 itself does for the agent, such as a GitHub change made
   * with Code60's own token. No policy or auto-approval answers it: only the user, through the
   * same pending approvals as a provider's request. Denied when nobody can answer (headless),
   * when the turn is ending, or when `signal` aborts first; the decision is recorded either way.
   */
  askUser(request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    return this.gate.ask(request, signal);
  }

  /** Records a Code60 tool call this run's agent made, as the gateway saw it. */
  toolCalled(call: Omit<Extract<RunEventBody, { type: "code60Tool" }>, "type">): void {
    // Gateway tools can execute without any corresponding ACP tool notification.
    this.provisionalImage?.accept();
    this.emit({ type: "code60Tool", ...call });
  }

  /**
   * Shows one image in the current turn: checked by signature, downscaled to the display limits,
   * kept privately under its hash, and recorded as an `image` event that names only the hash.
   * Resolves once it is recorded; rejects with the reason the agent is told. Each turn shows at
   * most `SHOWN_IMAGE_LIMITS.perTurn` images, counting refused ones.
   */
  showImage(bytes: Uint8Array, source: "agent" | "tool", caption?: string): Promise<void> {
    const store = this.deps.images;
    if (!store)
      return Promise.reject(
        new ShownImageError("Could not show the image. Images cannot be shown in this chat."),
      );
    if (!this.turnActive || this.ending)
      return Promise.reject(
        new ShownImageError("Could not show the image. Images can be shown only during your turn."),
      );
    const turn = this.record.turns;
    if (this.shownImages.turn !== turn) this.shownImages = { turn, count: 0 };
    if (this.shownImages.count >= SHOWN_IMAGE_LIMITS.perTurn)
      return Promise.reject(
        new ShownImageError(
          `Could not show the image. A turn can show at most ${SHOWN_IMAGE_LIMITS.perTurn} images.`,
        ),
      );
    this.shownImages.count++;
    const text = shownImageCaption(caption);
    const shown = this.imageWork.then(async () => {
      const image = await prepareShownImage(bytes);
      const sha256 = await store.put(image);
      // Showing an image is work, so it commits a pending image prompt.
      this.provisionalImage?.accept();
      this.emit({
        type: "image",
        sha256,
        mimeType: image.mimeType,
        bytes: image.data.length,
        width: image.width,
        height: image.height,
        source,
        ...(text === undefined ? {} : { caption: text }),
        ...(image.resized ? { resized: true as const } : {}),
      });
    });
    this.imageWork = shown.catch(() => {});
    return shown;
  }

  /** An ACP image block from the agent. One that cannot be shown leaves a note instead. */
  private showAgentImage(data: string): void {
    // Refuse an oversized block before decoding it.
    const bytes =
      (data.length * 3) / 4 > SHOWN_IMAGE_LIMITS.sourceBytes + 2
        ? undefined
        : Buffer.from(data, "base64");
    const shown = bytes
      ? this.showImage(bytes, "agent")
      : Promise.reject(
          new ShownImageError(
            `Could not show the image. It is larger than ${SHOWN_IMAGE_LIMITS.sourceBytes / 1024 / 1024} MiB.`,
          ),
        );
    shown.catch((error: unknown) => {
      this.emit({
        type: "note",
        text:
          error instanceof ShownImageError
            ? error.message.replace("the image", "an image from the agent")
            : "Could not show an image from the agent.",
      });
    });
  }

  private permissionSettled(): void {
    if (!this.gate.pending().length && this.status === "waiting" && !this.ending)
      void this.setStatus(this.waitingFromIdle ? "idle" : "running");
    else {
      // Other asks are still waiting; keep the saved asks accurate.
      void this.save();
      this.deps.onChange();
    }
  }

  private withdrawPending(): void {
    this.gate.withdrawAll();
  }

  private emitPermission(
    request: PermissionRequest,
    answer: PermissionAnswer,
    by: "policy" | "user",
    rule?: "session",
  ): void {
    this.log("permission.decided", answer === "allow" ? "allowed" : "denied");
    this.emit({
      type: "permission",
      toolCallId: request.toolCallId,
      title: request.title,
      kind: request.kind,
      decision: answer === "allow" ? "allowed" : "denied",
      by,
      ...(rule === undefined ? {} : { rule }),
      ...(request.options === undefined
        ? {}
        : { options: request.options.map((option) => ({ ...option })) }),
    });
  }

  /**
   * Records the agent's redacted, bounded stderr tail. Agents such as Claude Code write
   * routine timing lines to stderr on every start and resume, so only a failing path
   * marks it an error; a run that did not fail keeps it as diagnostics.
   */
  private emitStderr(tail: string, level: "error" | "diagnostic"): void {
    if (tail === "") return;
    this.emit({ type: "stderr", text: diagnosticText(tail, 64 * 1024), level });
  }

  private async end(
    turnOutcome: Outcome,
    timing?: { turn: number; completedAt: string },
    turnFailed = false,
  ): Promise<void> {
    if (this.ending) return this.finished;
    let outcome = finalOutcome(turnOutcome, this.record.lastStopReason);
    this.ending = true;
    const { clock } = this.deps;
    this.endTurnClock();
    this.withdrawPending();
    // Session rules end with the run.
    this.gate.clearSessionRules();
    delete this.record.pausing;
    this.deps.onChange();
    const session = this.session;
    if (session !== undefined) {
      try {
        await closeSession(session, this.forced ? 0 : this.settings.killGraceMs);
        this.log("process.stopped", "succeeded");
      } catch (error) {
        this.log("process.stopped", "failed");
        const reason = `could not verify agent cleanup: ${message(error)}`;
        this.deps.warn(reason);
        outcome = {
          status: outcome.status === "finished" ? "failed" : outcome.status,
          reason: outcome.reason ? `${outcome.reason}; ${reason}` : reason,
        };
      }
      // Chosen after the cleanup check, so a cleanup failure still counts as an error.
      const failed = turnFailed || outcome.status === "failed" || outcome.status === "timed_out";
      this.emitStderr(session.stderrTail(), failed ? "error" : "diagnostic");
    }
    if (outcome.status === "interrupted") delete this.record.endedAt;
    else this.record.endedAt = clock.now().toISOString();
    await this.setStatus(outcome.status, outcome.reason, timing);
    // The run's last writes are durable before anything is told that it ended.
    await this.flushTurn();
    this.memory?.dispose();
    this.settlePauseWaiters();
    this.resolveFinished();
  }

  /**
   * Shows the person the provider's own words for a failed start or turn, redacted and bounded,
   * as a note on their private run record. The run's reason, which agents and
   * orchestrators read, keeps the fixed message, and the diagnostic log records only the outcome.
   */
  private showProviderError(error: unknown): void {
    const detail = providerErrorDetail(error);
    if (detail !== undefined)
      this.emit({ type: "note", text: "The agent reported an error.", detail });
  }

  /**
   * Stops the turn's deadline and grace timer and the active clock, and forgets script calls the
   * turn left open. Every way a turn ends, cancellation included, passes through here.
   */
  private endTurnClock(): void {
    this.scriptCalls.endTurn();
    this.turnDeadline?.clear();
    this.turnDeadline = undefined;
    this.deps.clock.clearTimeout(this.graceTimer);
    this.turnActive = false;
    this.track();
  }

  /** Runs the active clock only while a turn is running, and re-arms the turn deadline. */
  private track(): void {
    this.active.set(this.turnActive && this.record.status === "running");
    this.turnDeadline?.sync();
  }

  private settlePauseWaiters(): void {
    const waiters = this.pauseWaiters;
    this.pauseWaiters = [];
    for (const settle of waiters) settle();
  }

  private setStatus(
    status: RunStatus,
    reason?: string,
    timing?: { turn: number; completedAt: string },
  ): Promise<void> {
    if (reason !== undefined) reason = diagnosticText(reason);
    if (status === "idle") {
      this.cancelCause = undefined;
      if (this.gate.pending().length) {
        this.waitingFromIdle = true;
        status = "waiting";
      }
    }
    this.record.status = status;
    this.track();
    if (reason === undefined) delete this.record.reason;
    else this.record.reason = reason;
    this.emit({ type: "status", status, ...(reason === undefined ? {} : { reason }), ...timing });
    return this.save();
  }

  private save(): Promise<void> {
    // Saved asks buy audit and an accurate status after a crash, never resumption.
    const asks = this.gate.pending();
    if (asks.length)
      this.record.pendingPermissions = asks.map(({ id, request, askedAt }) => ({
        id,
        toolCallId: request.toolCallId,
        title: request.title,
        kind: request.kind,
        askedAt,
      }));
    else delete this.record.pendingPermissions;
    const activeMs = Math.round(this.active.elapsed);
    if (activeMs > 0) this.record.activeMs = activeMs;
    return this.deps.store.save({ ...this.record }).catch((error) => {
      this.persistenceFailure(error);
      this.deps.warn(`could not write the record for run ${this.id}: ${message(error)}`);
    });
  }

  private persistenceFailure(error: unknown): void {
    if (this.persistenceReported) return;
    this.persistenceReported = true;
    this.log("persistence.failed", "failed", undefined, {
      errorCategory: "storage",
      errorCode: logErrorCode(error),
      persistenceStage: "write",
    });
  }

  private emit(body: RunEventBody | AgentUpdate): void {
    if (body.type === "sessionState") {
      // Only the live view carries command suggestions. The typed event and run record
      // share the durable state, so a stale provider cannot offer commands on reopen.
      const { availableCommands, ...state }: SessionState = body.state;
      const changed = JSON.stringify(this.sessionCommands) !== JSON.stringify(availableCommands);
      this.sessionCommands = availableCommands;
      if (JSON.stringify(this.record.sessionState) === JSON.stringify(state)) {
        if (changed) this.deps.onChange();
        return;
      }
      body = { ...body, state };
      this.record.sessionState = state;
      void this.save();
    }
    // The sequence number is part of the event, so live and saved copies serialize identically.
    const at = this.deps.clock.now().toISOString();
    const event = this.stream.emit((seq) => ({ runId: this.id, at, seq, ...body }) as RunEvent);
    try {
      this.telemetry.observe(event);
    } catch {
      /* Contributor telemetry is best effort. */
    }
    try {
      this.memory?.event(event);
    } catch {
      this.deps.warn("Memory capture is unavailable.");
    }
  }
}
