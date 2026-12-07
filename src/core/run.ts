import { createHash, randomUUID } from "node:crypto";
import {
  type AgentMcpServer,
  type AgentSession,
  AgentStartError,
  type Agents,
  type AgentUpdate,
  type PermissionAnswer,
  type PermissionRequest,
} from "../agents/index.js";
import {
  emitLog,
  emptySessionState,
  type LogInput,
  type LogSink,
  logInputSchema,
  type ModeChange,
  modeChangeSchema,
  type PromptTemplates,
  parseValue,
  renderGlobalRules,
  renderPrompt,
  supportsModeChange,
  type UsageAttribution,
  type UsageSink,
} from "../contracts/index.js";
import type { Git } from "../git/index.js";
import { diagnosticMessage, diagnosticText } from "../platform/index.js";
import type { MemoryFactory, MemoryPreparation, RunMemory } from "./agent-memory.js";
import type { Clock } from "./clock.js";
import { type Processes, recordedAgentAlive } from "./processes.js";
import type { RecordStore } from "./records.js";
import { buildHandoffPrompt, HANDOFF_PROMPT_LIMIT } from "./recovery.js";
import { RunTelemetry } from "./run-telemetry.js";
import { type SessionResourceFactory, sessionResourceAgents } from "./session-resources.js";
import type {
  FinalRunStatus,
  Mode,
  PendingPermission,
  PermissionRule,
  RecoveryResult,
  RunEvent,
  RunEventBody,
  RunRecord,
  RunStatus,
  RunView,
  StopReason,
  ToolKind,
} from "./types.js";
import { ACTIVE_STATUSES, RefusedError } from "./types.js";

export interface RunDeps {
  memory?: MemoryFactory;
  /** The user's saved global rules, sent at the start of each turn; absent for the CLI. */
  globalRules?: () => string;
  log?: LogSink;
  usage?: UsageSink;
  agents: Agents;
  git: Git;
  store: RecordStore;
  clock: Clock;
  processes: Processes;
  ownerPid?: number;
  onEvent(event: RunEvent): void;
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
  /** Additional context sent with each user turn, but not recorded as user-authored text. */
  promptContext?: () => string;
  turnTimeoutMs: number;
  /** How long a cancelled turn may take to end before the agent is killed. */
  cancelGraceMs: number;
  /** Time between SIGTERM and SIGKILL when stopping the agent. */
  killGraceMs: number;
  decide(kind: ToolKind): PermissionRule;
  /** Optional narrowly scoped structured override (e.g. built-in read-only search tools). */
  allowPermission?: (request: PermissionRequest) => boolean;
  prompts: Readonly<PromptTemplates>;
  /**
   * Interactive only: saved session-option defaults applied to each newly created ACP session
   * before its first prompt, model first. Restored sessions keep their own reported options.
   */
  initialSettings?: readonly SessionSelection[];
  /** Internal usage attribution for turns started by this run. */
  usageAttribution?: UsageAttribution;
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

type CancelCause = "user" | "timeout" | "shutdown";

interface Outcome {
  status: FinalRunStatus;
  reason?: string;
}

interface Pending {
  view: PendingPermission;
  resolve(answer: PermissionAnswer): void;
}

function formatDuration(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms % 1_000 === 0) return `${ms / 1_000}s`;
  return `${ms}ms`;
}

function outcomeOf(reason: StopReason): Outcome {
  switch (reason) {
    case "end_turn":
      return { status: "finished" };
    case "cancelled":
      return { status: "cancelled", reason: "the turn was cancelled" };
    default:
      return { status: "failed", reason: `the turn stopped: ${reason}` };
  }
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
  private readonly agents: Agents;
  private readonly lifecycleOperation = randomUUID();
  private turnOperation = this.lifecycleOperation;
  private turnStarted = 0;
  private persistenceReported = false;
  readonly finished: Promise<void>;
  private resolveFinished!: () => void;
  private session: AgentSession | undefined;
  private sessionExited = false;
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
  private turnTimer: unknown;
  private graceTimer: unknown;
  private cancelCause: CancelCause | undefined;
  private lastOutcome: Outcome | undefined;
  private waitingFromIdle = false;
  private readonly pending = new Map<string, Pending>();
  private shutdownRequested = false;
  private forced = false;
  private ending = false;
  private readonly startAbort = new AbortController();
  private preparationAbort: AbortController | undefined;
  private dispatchSettle: ((sent: boolean) => void) | undefined;

  constructor(
    readonly record: RunRecord,
    private readonly deps: RunDeps,
    private readonly settings: RunSettings,
  ) {
    this.agents = sessionResourceAgents(
      deps.agents,
      settings.sessionResources,
      record.id,
      settings.turnTimeoutMs,
      {
        idle: () =>
          this.status === "idle" &&
          !this.turnActive &&
          !this.ending &&
          !this.modeChanging &&
          !this.switching &&
          !this.shutdownRequested,
        canRestore: () =>
          this.session?.restoreSupported === true && this.agents.restore !== undefined,
        reconnect: () => this.reconnect(),
      },
    );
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

  private log(event: LogInput["event"], outcome: LogInput["outcome"], durationMs?: number): void {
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

  get status(): RunStatus {
    return this.record.status;
  }

  get hasWorktree(): boolean {
    return this.worktreeCreated;
  }

  view(): RunView {
    const r = this.record;
    return {
      id: r.id,
      agent: r.agent,
      status: r.status,
      ...(r.reason === undefined ? {} : { reason: r.reason }),
      turns: r.turns,
      branch: r.branch,
      worktree: r.worktree,
      ...(r.lastStopReason === undefined ? {} : { lastStopReason: r.lastStopReason }),
      ...(this.lastOutcome ? { lastOutcome: this.lastOutcome.status } : {}),
      ...(r.sessionState === undefined ? {} : { sessionState: r.sessionState }),
      modeChanging: this.modeChanging || this.switching,
      pending: [...this.pending.values()].map((p) => p.view),
      stopping: this.ending && !this.isFinal(),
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
      if (!this.agents.restore) {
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
        session = await this.startRecoveryAgent((signal) =>
          (this.agents.restore as NonNullable<Agents["restore"]>)(
            {
              name: this.record.agent,
              ...this.diagnostic(),
              ...this.usageSpec(),
              command: this.settings.command,
              cwd: this.record.worktree,
              ...(this.settings.env === undefined ? {} : { env: this.settings.env }),
              ...(this.settings.mcpServers === undefined
                ? {}
                : { mcpServers: this.settings.mcpServers }),
            },
            sessionId,
            signal,
          ),
        );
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
        void this.end(this.lastOutcome ?? { status: "finished" });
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
    origin?: "automatic",
  ): Promise<void> {
    await this.assertRecoverableAndSafe();
    if (summary.trim() === "") throw new Error("the recovery handoff is empty");
    if (summary.length > HANDOFF_PROMPT_LIMIT)
      throw new Error("the recovery handoff exceeds its size limit");
    if (text.trim() === "") throw new Error("the message is empty");
    this.recovering = true;
    try {
      this.memory?.restore?.(summary);
      const context = this.settings.promptContext?.();
      const heading =
        origin === "automatic"
          ? "--- Automatic Code60 update (not written by the user) ---"
          : "--- User request ---";
      const sent = renderPrompt("handoff.first-turn", this.settings.prompts["handoff.first-turn"], {
        summary,
        message: context ? `${context}\n\n${heading}\n${deliveredText}` : deliveredText,
      });
      this.log("recovery.start", "started");
      let session: AgentSession;
      try {
        session = await this.startRecoveryAgent((signal) =>
          this.agents.start(
            {
              name: this.record.agent,
              ...this.diagnostic(),
              ...this.usageSpec(),
              command: this.settings.command,
              cwd: this.record.worktree,
              ...(this.settings.env === undefined ? {} : { env: this.settings.env }),
              ...(this.settings.mcpServers === undefined
                ? {}
                : { mcpServers: this.settings.mcpServers }),
            },
            signal,
          ),
        );
      } catch (error) {
        this.log("recovery.end", "failed");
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
      void this.runTurn(text, true, true, sent, origin);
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
      this.ending ||
      this.shutdownRequested ||
      !previous?.restoreSupported ||
      !this.agents.restore
    )
      throw new RefusedError("Reconnect requires an idle session with ACP restoration support");
    this.modeChanging = true;
    this.reconnecting = true;
    this.deps.onChange();
    this.session = undefined;
    let previousStopped = false;
    try {
      await previous.stop(this.settings.killGraceMs);
      previousStopped = true;
      if (this.shutdownRequested || this.ending) {
        throw new Error("cancelled during shutdown");
      }
      const session = await this.startRecoveryAgent((signal) =>
        (this.agents.restore as NonNullable<Agents["restore"]>)(
          {
            name: this.record.agent,
            ...this.usageSpec(),
            command: this.settings.command,
            cwd: this.record.worktree,
            ...(this.settings.env === undefined ? {} : { env: this.settings.env }),
            ...(this.settings.mcpServers === undefined
              ? {}
              : { mcpServers: this.settings.mcpServers }),
          },
          previous.sessionId,
          signal,
        ),
      );
      await this.installSession(session);
      this.emit({
        type: "note",
        text: "Reconnected MCP resources in a fresh ACP session. No prompt was replayed.",
      });
    } catch {
      if (!previousStopped) this.session ??= previous;
      if (this.shutdownRequested || this.ending) {
        await this.end(this.lastOutcome ?? { status: "finished" });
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
    if (wasEnded && (await recordedAgentAlive(this.deps.processes, this.record))) {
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
        nextSession = await this.startRecoveryAgent((signal) =>
          this.agents.start(
            {
              name: options.provider,
              ...this.diagnostic(),
              ...this.usageSpec(),
              command: options.command,
              cwd: this.record.worktree,
              ...(this.settings.env === undefined ? {} : { env: this.settings.env }),
              ...(this.settings.mcpServers === undefined
                ? {}
                : { mcpServers: this.settings.mcpServers }),
            },
            signal,
          ),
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
        await previous.stop(this.settings.killGraceMs).catch((error) => {
          this.deps.warn(`could not stop previous provider session: ${message(error)}`);
        });
      }
      if (this.shutdownRequested && !this.ending) {
        void this.end(this.lastOutcome ?? { status: "finished" });
      } else if (this.sessionExited && !this.ending) {
        void this.end({ status: "failed", reason: "the agent exited while idle" });
      }
    } finally {
      this.switching = false;
      if (wasEnded) this.recovering = false;
      this.deps.onChange();
      if (this.shutdownRequested && !this.ending) {
        if (ACTIVE_STATUSES.has(this.status))
          void this.end(this.lastOutcome ?? { status: "finished" });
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
  reply(text: string, origin?: "automatic", deliveredText = text): Promise<boolean> {
    if (this.settings.mode !== "interactive")
      throw new Error("follow-up prompts are only available in the desktop app");
    if (this.status !== "idle" || this.ending || this.modeChanging || this.switching) {
      throw new Error(`run ${this.id} is ${this.status}; you can reply only to an idle run`);
    }
    if (text.trim() === "") throw new Error("the reply is empty");
    const context = this.settings.promptContext?.();
    const heading =
      origin === "automatic"
        ? "--- Automatic Code60 update (not written by the user) ---"
        : "--- User request ---";
    const baseSent = context ? `${context}\n\n${heading}\n${deliveredText}` : deliveredText;
    const pendingHandoff = this.pendingHandoffSummary;
    const sent = pendingHandoff
      ? renderPrompt("handoff.first-turn", this.settings.prompts["handoff.first-turn"], {
          summary: pendingHandoff,
          message: baseSent,
        })
      : baseSent;
    this.settleDispatch(false);
    const dispatched = new Promise<boolean>((resolve) => {
      this.dispatchSettle = resolve;
    });
    const receipt = this.dispatchSettle;
    this.runTurn(text, true, false, sent, origin, Boolean(pendingHandoff))
      .catch((error) => this.end({ status: "failed", reason: message(error) }))
      .finally(() => {
        if (this.dispatchSettle === receipt) this.settleDispatch(false);
      });
    return dispatched;
  }

  /** Ends an idle run. Its final status comes from the last turn. */
  finish(): void {
    if (this.status !== "idle" || this.ending || this.modeChanging || this.switching) {
      throw new Error(`run ${this.id} is ${this.status}; you can finish only an idle run`);
    }
    void this.end(this.lastOutcome ?? { status: "finished" });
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

  answerPermission(id: string, answer: PermissionAnswer): boolean {
    const entry = this.pending.get(id);
    if (entry === undefined) return false;
    this.pending.delete(id);
    this.emitPermission(entry.view, answer, "user");
    this.permissionSettled();
    entry.resolve(answer);
    return true;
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
    switch (this.status) {
      case "queued":
        void this.end({ status: "cancelled", reason: "cancelled before it started" });
        break;
      case "idle":
        if (!this.ending) void this.end(this.lastOutcome ?? { status: "finished" });
        break;
      case "running":
      case "waiting":
        if (this.status === "waiting" && this.waitingFromIdle)
          void this.end(this.lastOutcome ?? { status: "finished" });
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

  private isFinal(): boolean {
    return !ACTIVE_STATUSES.has(this.status);
  }

  private async startAndRun(): Promise<void> {
    if (this.ending || this.shutdownRequested) {
      return this.end({ status: "cancelled", reason: "cancelled before it started" });
    }
    const { git, clock } = this.deps;
    const agents = this.agents;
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
        if (settings.mode === "interactive") await git.addWorktree(spec, this.startAbort.signal);
        else await git.addWorktree(spec);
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

    let startTimedOut = false;
    const timer = clock.setTimeout(() => {
      startTimedOut = true;
      this.startAbort.abort();
    }, settings.turnTimeoutMs);
    let session: AgentSession;
    try {
      session = await agents.start(
        {
          name: record.agent,
          ...this.diagnostic(),
          ...this.usageSpec(),
          command: settings.command,
          cwd: record.worktree,
          ...(settings.env === undefined ? {} : { env: settings.env }),
          ...(settings.mcpServers === undefined ? {} : { mcpServers: settings.mcpServers }),
        },
        this.startAbort.signal,
      );
    } catch (error) {
      clock.clearTimeout(timer);
      if (error instanceof AgentStartError && error.stderrTail !== "") {
        this.emit({ type: "stderr", text: diagnosticText(error.stderrTail, 64 * 1024) });
      }
      if (startTimedOut) {
        return this.end({
          status: "timed_out",
          reason: `the agent did not start within ${formatDuration(settings.turnTimeoutMs)}`,
        });
      }
      if (this.shutdownRequested) {
        return this.end({ status: "cancelled", reason: "cancelled before the agent started" });
      }
      return this.end({ status: "failed", reason: message(error) });
    }
    clock.clearTimeout(timer);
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
    await this.runTurn(record.firstPrompt);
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
            await session.stop(this.forced ? 0 : this.settings.killGraceMs);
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
    session.onUpdate((update) => {
      if (
        this.session === session &&
        (update.type !== "sessionState" || (!this.sessionExited && !this.ending))
      )
        this.emit(update);
    });
    session.onPermission((request, signal) => this.onPermission(request, signal));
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
    if (await recordedAgentAlive(this.deps.processes, this.record)) {
      throw new RefusedError(
        `the leftover agent for run ${this.id} is still alive (process group ${this.record.agentPid}); stop it before retrying`,
      );
    }
  }

  private async startRecoveryAgent(
    start: (signal: AbortSignal) => Promise<AgentSession>,
    cancel: AbortSignal = this.startAbort.signal,
  ): Promise<AgentSession> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    cancel.addEventListener("abort", abort, { once: true });
    if (cancel.aborted) abort();
    let timedOut = false;
    const timer = this.deps.clock.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.settings.turnTimeoutMs);
    try {
      const session = await start(controller.signal);
      if (timedOut) {
        await session.stop(0);
        throw new Error(
          `the agent did not start within ${formatDuration(this.settings.turnTimeoutMs)}`,
        );
      }
      if (cancel.aborted) {
        await session.stop(0);
        throw new Error("cancelled during shutdown");
      }
      return session;
    } catch (error) {
      if (timedOut) {
        throw new Error(
          `the agent did not start within ${formatDuration(this.settings.turnTimeoutMs)}`,
        );
      }
      throw error;
    } finally {
      this.deps.clock.clearTimeout(timer);
      cancel.removeEventListener("abort", abort);
    }
  }

  /** Ends a turn whose request was never dispatched, keeping its text visible. */
  private async notSent(statusSaved: Promise<void>, note: string, text: string): Promise<void> {
    const { clock } = this.deps;
    clock.clearTimeout(this.turnTimer);
    clock.clearTimeout(this.graceTimer);
    this.turnActive = false;
    this.withdrawPending();
    this.settleDispatch(false);
    await statusSaved;
    this.emit({ type: "note", text: note, detail: text });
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
    await this.setStatus("idle", "Message not sent.");
  }

  private settleDispatch(sent: boolean): void {
    const settle = this.dispatchSettle;
    this.dispatchSettle = undefined;
    settle?.(sent);
  }

  private async runTurn(
    text: string,
    setInitialPrompt = true,
    preserveInterruptedOnFailure = false,
    sent = text,
    origin?: "automatic",
    consumePendingHandoff = false,
  ): Promise<void> {
    let session = this.session as AgentSession;
    const { clock } = this.deps;
    const { settings } = this;
    this.record.turns += 1;
    this.turnOperation = randomUUID();
    this.turnStarted = clock.now().getTime();
    this.log("turn.start", "started");
    const turn = this.record.turns;
    if (setInitialPrompt && this.record.firstPrompt === "") this.record.firstPrompt = text;
    this.cancelCause = undefined;
    this.turnActive = true;
    const statusSaved = this.status === "running" ? Promise.resolve() : this.setStatus("running");
    this.turnTimer = clock.setTimeout(() => this.cancelTurn("timeout"), settings.turnTimeoutMs);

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
      // User-authored rules lead every delivered turn; the recorded prompt keeps the typed text.
      const rules = this.deps.globalRules?.() ?? "";
      if (rules.trim() !== "") sent = `${renderGlobalRules(rules)}\n\n${sent}`;
      if (this.memory) {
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
          } catch {
            return await this.notSent(
              statusSaved,
              "Memory preparation failed. This message was not sent. Open Apps → Memory, resolve the warning and try again. Unsent request:",
              text,
            );
          }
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
              await session.stop(this.settings.killGraceMs);
              session = await this.startRecoveryAgent(
                (start) =>
                  this.agents.start(
                    {
                      name: this.record.agent,
                      ...this.usageSpec(),
                      command: settings.command,
                      cwd: this.record.worktree,
                      ...(settings.env === undefined ? {} : { env: settings.env }),
                      ...(settings.mcpServers === undefined
                        ? {}
                        : { mcpServers: settings.mcpServers }),
                    },
                    start,
                  ),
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
          if (preparation.context) sent = `${preparation.context}\n\n${sent}`;
          memoryUsed = preparation.used;
        } finally {
          this.preparationAbort = undefined;
        }
      }
      this.emit({ type: "prompt", turn, text, ...(origin === undefined ? {} : { origin }) });
      if (consumePendingHandoff) {
        this.pendingHandoffSummary = undefined;
        if (session.sessionId) {
          this.record.acpSessionId = session.sessionId;
          void this.save();
        }
      }
      this.settleDispatch(true);
      if (memoryUsed.length)
        this.emit({
          type: "note",
          text: `Memory used (${memoryUsed.length}). Inspect Data Viewer → Memories for sources.`,
          detail: JSON.stringify(memoryUsed),
        });
      stopReason = await session.prompt(sent);
    } catch (error) {
      failure = error;
    }
    const completedAt = clock.now().toISOString();
    clock.clearTimeout(this.turnTimer);
    clock.clearTimeout(this.graceTimer);
    this.turnActive = false;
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
            reason: c === "user" ? "the turn was cancelled" : "cancelled during shutdown",
          };

    if (stopReason === undefined) {
      this.log(
        "turn.end",
        cause === "timeout" ? "timed_out" : cause ? "cancelled" : "failed",
        clock.now().getTime() - this.turnStarted,
      );
      if (preserveInterruptedOnFailure) {
        return this.end(
          {
            status: "interrupted",
            reason: `the handoff session could not complete: ${message(failure)}`,
          },
          { turn, completedAt },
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
        : outcomeOf(stopReason);
    this.log(
      "turn.end",
      outcome.status === "finished" ? "succeeded" : outcome.status,
      clock.now().getTime() - this.turnStarted,
    );
    this.emit({ type: "turnEnd", turn, stopReason, completedAt, outcome: outcome.status });
    if (settings.mode === "headless" || this.shutdownRequested) return this.end(outcome);

    this.lastOutcome = outcome;
    const note = cause === "timeout" ? " (turn timed out)" : "";
    await this.setStatus("idle", `turn ${turn} ended: ${stopReason}${note}`);
    if (this.sessionExited && !this.ending) {
      return this.end(
        outcome.status === "finished"
          ? { status: "failed", reason: "the agent exited while idle" }
          : outcome,
      );
    }
  }

  private onPermission(request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    const rule = this.settings.allowPermission?.(request)
      ? "allow"
      : this.settings.decide(request.kind);
    if (rule !== "ask" || this.settings.mode === "headless") {
      const answer: PermissionAnswer = rule === "allow" ? "allow" : "deny";
      this.emitPermission(request, answer, "policy");
      return Promise.resolve(answer);
    }
    return this.waitForUser(request, signal);
  }

  /**
   * Asks the user about something Code60 itself does for the agent, such as a GitHub change made
   * with Code60's own token. No rule, `allowPermission` or auto-approval answers it: only the
   * user, through the same pending approvals as a provider's request. Denied when nobody can
   * answer (headless), when the turn is ending, or when `signal` aborts first; the decision is
   * recorded either way.
   */
  askUser(request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    if (this.settings.mode === "headless") {
      this.emitPermission(request, "deny", "policy");
      return Promise.resolve("deny");
    }
    return this.waitForUser(request, signal);
  }

  private waitForUser(request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    if (signal.aborted || this.cancelCause !== undefined || this.ending) {
      return Promise.resolve("deny");
    }
    const id = `${this.id}#${++permissionSequence}`;
    return new Promise((resolve) => {
      if (!this.pending.size) this.waitingFromIdle = this.status === "idle";
      this.pending.set(id, { view: { id, runId: this.id, ...request }, resolve });
      signal.addEventListener(
        "abort",
        () => {
          if (!this.pending.delete(id)) return;
          resolve("deny");
          this.permissionSettled();
        },
        { once: true },
      );
      void this.setStatus("waiting");
    });
  }

  private permissionSettled(): void {
    if (!this.pending.size && this.status === "waiting" && !this.ending)
      void this.setStatus(this.waitingFromIdle ? "idle" : "running");
    else this.deps.onChange();
  }

  private withdrawPending(): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) entry.resolve("deny");
  }

  private emitPermission(
    request: PermissionRequest,
    answer: PermissionAnswer,
    by: "policy" | "user",
  ): void {
    this.log("permission.decided", answer === "allow" ? "allowed" : "denied");
    this.emit({
      type: "permission",
      toolCallId: request.toolCallId,
      title: request.title,
      kind: request.kind,
      decision: answer === "allow" ? "allowed" : "denied",
      by,
      ...(request.options === undefined
        ? {}
        : { options: request.options.map((option) => ({ ...option })) }),
    });
  }

  private async end(
    outcome: Outcome,
    timing?: { turn: number; completedAt: string },
  ): Promise<void> {
    if (this.ending) return this.finished;
    this.ending = true;
    const { clock } = this.deps;
    clock.clearTimeout(this.turnTimer);
    clock.clearTimeout(this.graceTimer);
    this.withdrawPending();
    this.deps.onChange();
    const session = this.session;
    if (session !== undefined) {
      try {
        await session.stop(this.forced ? 0 : this.settings.killGraceMs);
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
      const tail = session.stderrTail();
      if (tail !== "") this.emit({ type: "stderr", text: diagnosticText(tail, 64 * 1024) });
    }
    if (outcome.status === "interrupted") delete this.record.endedAt;
    else this.record.endedAt = clock.now().toISOString();
    await this.setStatus(outcome.status, outcome.reason, timing);
    this.memory?.dispose();
    this.resolveFinished();
  }

  private setStatus(
    status: RunStatus,
    reason?: string,
    timing?: { turn: number; completedAt: string },
  ): Promise<void> {
    if (reason !== undefined) reason = diagnosticText(reason);
    if (status === "idle") {
      this.cancelCause = undefined;
      if (this.pending.size) {
        this.waitingFromIdle = true;
        status = "waiting";
      }
    }
    this.record.status = status;
    if (reason === undefined) delete this.record.reason;
    else this.record.reason = reason;
    this.emit({ type: "status", status, ...(reason === undefined ? {} : { reason }), ...timing });
    return this.save();
  }

  private save(): Promise<void> {
    return this.deps.store.save({ ...this.record }).catch((error) => {
      this.persistenceFailure();
      this.deps.warn(`could not write the record for run ${this.id}: ${message(error)}`);
    });
  }

  private persistenceFailure(): void {
    if (this.persistenceReported) return;
    this.persistenceReported = true;
    this.log("persistence.failed", "failed");
  }

  private emit(body: RunEventBody | AgentUpdate): void {
    if (body.type === "sessionState") {
      if (JSON.stringify(this.record.sessionState) === JSON.stringify(body.state)) return;
      this.record.sessionState = body.state;
      void this.save();
    }
    const event = { runId: this.id, at: this.deps.clock.now().toISOString(), ...body } as RunEvent;
    this.deps.store.appendEvent(event).catch((error) => {
      this.persistenceFailure();
      this.deps.warn(`could not write events for run ${this.id}: ${message(error)}`);
    });
    this.deps.onEvent(event);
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
