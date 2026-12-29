import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type {
  AgentMcpServer,
  Agents,
  PermissionAnswer,
  PermissionRequest,
  PromptImage,
} from "../agents/index.js";
import {
  type Actor,
  type AgentHandle,
  DEFAULT_PROMPT_TEMPLATES,
  type DescribedText,
  type LogSink,
  type MessageTrace,
  type ModeChange,
  type OwnerAddress,
  type PromptSender,
  type PromptTemplates,
  type UsageAttribution,
  type UsageSink,
} from "../contracts/index.js";
import type { Git } from "../git/index.js";
import { diagnosticText } from "../platform/index.js";
import {
  type Clock,
  createAdmission,
  createFanout,
  type EventDelivery,
  type PauseAt,
  type PermissionChoice,
  type PermissionPolicyLink,
  changedFiles as workspaceChangedFiles,
} from "./kernel/index.js";
import { basePolicy, type PolicyOverrides } from "./policy.js";
import type { Processes } from "./processes.js";
import type { RecordStore } from "./records.js";
import {
  type ProviderFallback,
  Run,
  type SessionSelection,
  type SwitchProviderOptions,
} from "./run.js";
import type { SessionResourceFactory } from "./session-resources.js";
import type {
  AgentConfig,
  FinalRunStatus,
  Mode,
  PermissionPolicy,
  RecoveryResult,
  ResumeResult,
  RunEvent,
  RunEventBody,
  RunRecord,
  RunResult,
  RunView,
} from "./types.js";

const CANCEL_GRACE_MS = 10_000;
const KILL_GRACE_MS = 5_000;

export interface OrchestratorDeps {
  memory?: import("./agent-memory.js").MemoryFactory;
  /** The user's saved global rules, sent at the start of each turn; absent for the CLI. */
  globalRules?: () => string;
  log?: LogSink;
  usage?: UsageSink;
  agents: Agents;
  git: Git;
  store: RecordStore;
  clock: Clock;
  processes: Processes;
  ownerPid: number;
  newRunId?: () => string;
  images?: import("./run-images.js").ShownImageStore;
}

export interface OrchestratorOptions {
  mode: Mode;
  /** The first prompt. Without one (desktop app only), each run starts idle and waits for a reply. */
  prompt?: string;
  /** Who wrote `prompt` when an orchestrating agent dispatched these runs. Absent for a person. */
  promptSender?: { from: Actor; onBehalfOf?: Actor };
  /** One entry per run, in order. The same agent may appear more than once. */
  agents: readonly { name: string; config: AgentConfig }[];
  /** Existing ended run to recover instead of creating new run records. */
  recovery?: RunRecord;
  /** Full commit hash the worktrees start from. Ignored when `directory` is set. */
  base: string;
  /** Run every agent directly in this directory, without creating worktrees. */
  directory?: string;
  /** Directory to run `git worktree` commands in. */
  repoDir: string;
  /** Parent directory of the run worktrees. */
  worktreeRoot: string;
  turnTimeoutMs: number;
  /** Headless automatic continues after turns that stop at a limit; config `autoContinue`. */
  autoContinue?: number;
  maxParallel: number;
  policy: PermissionPolicy;
  overrides?: PolicyOverrides;
  allowPermission?: (request: import("../agents/index.js").PermissionRequest) => boolean;
  /**
   * Restricting policies, evaluated after the base policy built from `policy`, `overrides` and
   * `allowPermission`. The strictest verdict wins, and a policy that throws denies.
   */
  restrict?: readonly PermissionPolicyLink[];
  env?: Readonly<Record<string, string>>;
  cancelGraceMs?: number;
  killGraceMs?: number;
  /** Prompt templates; defaults to the built-in ones. */
  prompts?: Readonly<PromptTemplates>;
  /** Client-provided MCP servers for a scoped session such as the Code60 orchestrator. */
  mcpServers?: readonly AgentMcpServer[];
  sessionResources?: SessionResourceFactory;
  /** Dynamic context prepended to each user turn without changing recorded user text. */
  promptContext?: (promptId?: string) => string | DescribedText;
  /** The rules of the campaign its runs belong to, as sent at the start of each turn. */
  campaignRules?: () => string | undefined;
  /** What this orchestrator's agent is, as the receiver of its prompts. */
  identity?: Actor;
  /** The work its runs belong to: the chat or conversation they serve. */
  trace?: () => Partial<MessageTrace>;
  /** Recorded on new runs so project history readers can exclude Relay-owned workers. */
  owner?: "relay";
  /** Recorded on new runs: the conversation that dispatched them (REQ-1.4). */
  ownerAddress?: OwnerAddress;
  /** Assigns a unique origami handle to each newly created run record. */
  assignHandle?: () => AgentHandle;
  /** Interactive only: saved session-option defaults for each provider's new sessions. */
  initialSettings?: (agent: string) => readonly SessionSelection[] | undefined;
  /** Internal usage attribution for runs started by this orchestrator. */
  usageAttribution?: UsageAttribution;
  /** Where a run's fresh session goes when its provider cannot connect; see `ProviderFallback`. */
  providerFallback?: ProviderFallback;
}

/** Drives a set of runs. The CLI renders it; nothing here needs a terminal. */
export interface Orchestrator {
  readonly mode: Mode;
  /** Starts runs up to the parallel limit. Idle runs keep their slot. */
  start(): void;
  runs(): RunView[];
  /**
   * Run events, in each run's emit order. An event is delivered after its ledger append settles;
   * `delivery.persisted` is false when that append failed or was still pending after a short
   * grace period. Consumers that must not miss events read `store.eventsAfter(runId, after)` instead.
   * Every asynchronous method below resolves only after the events it caused were delivered.
   */
  onEvent(listener: (event: RunEvent, delivery: EventDelivery) => void): () => void;
  /** Resolves once subscribers have received all events already emitted by this run. */
  eventsDelivered(runId: string): Promise<void>;
  /** Any change to what `runs()` returns, including every event. */
  onChange(listener: () => void): () => void;
  /** Problems that do not change a run's outcome, such as a failed record write. */
  onWarning(listener: (message: string) => void): () => void;
  /** `origin` marks a prompt Code60 generated instead of the user. */
  /** Throws on state errors; resolves whether the prompt was actually dispatched. */
  reply(
    runId: string,
    text: string,
    origin?: "automatic" | PromptSender,
    deliveredText?: string,
    images?: readonly PromptImage[],
  ): Promise<boolean>;
  /** Attempts ACP restoration; a handoff offer does not mutate the ended run. */
  restore(runId: string): Promise<RecoveryResult>;
  /** Starts a fresh ACP session whose first turn sends the summary and the user's message. */
  handoff(
    runId: string,
    summary: string,
    text: string,
    reason: string,
    deliveredText?: string,
    origin?: "automatic" | PromptSender,
    images?: readonly PromptImage[],
  ): Promise<undefined | { dispatched: Promise<boolean> }>;
  setMode(runId: string, change: ModeChange): Promise<void>;
  /** Starts and verifies a new provider session before retiring the previous one. */
  switchProvider(runId: string, options: SwitchProviderOptions): Promise<void>;
  finish(runId: string): void;
  /** Resolves after this run's cleanup and final record write, independently of other runs. */
  settled(runId: string): Promise<void>;
  /** Stop just this owned run, without interrupting other conversations' workers. */
  stop(runId: string): Promise<void>;
  cancelTurn(runId: string): boolean;
  /**
   * Pauses a started interactive run: at the end of its current turn, or now by cancelling it.
   * Pending asks are withdrawn, the agent is stopped and the workspace is kept. A paused run keeps
   * its slot and never starts again on its own. Resolves once the run is paused or has ended.
   */
  pause(runId: string, options: { at: PauseAt }): Promise<void>;
  /**
   * Resumes a paused run without sending a prompt: in its restored ACP session where the provider
   * supports that, otherwise in a fresh session whose next turn carries a handoff summary.
   */
  resume(runId: string): Promise<ResumeResult>;
  /** Answers an ask, or with "revoke" ends a session rule. */
  answerPermission(permissionId: string, answer: PermissionChoice): boolean;
  /**
   * Asks the user, in this run's pending approvals, about something Code60 itself does for the
   * agent. Only the user answers it; denied when headless or when `signal` aborts first.
   */
  askUser(
    runId: string,
    request: PermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionAnswer>;
  /** Records a Code60 tool call a run's agent made through the gateway. */
  toolCalled(
    runId: string,
    call: Omit<Extract<RunEventBody, { type: "code60Tool" }>, "type">,
  ): void;
  /** Cancels every active turn and ends every run. With `force`, skips the grace periods. */
  shutdown(force?: boolean): Promise<void>;
  /** Resolves when every run has a final status. */
  readonly done: Promise<void>;
  /** Final results, with changed-file counts. Call after `done`. */
  results(): Promise<RunResult[]>;
}

function newRunId(clock: Clock): string {
  const iso = clock.now().toISOString();
  const stamp = `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}`;
  return `${stamp}-${randomBytes(3).toString("hex")}`;
}

export async function createOrchestrator(
  deps: OrchestratorDeps,
  options: OrchestratorOptions,
): Promise<Orchestrator> {
  const warned = new Set<string>();
  // A warning listener's own failure is ignored, so reporting can never recurse.
  const warnings = createFanout<[string]>(() => {});
  const warn = (message: string) => {
    message = diagnosticText(message);
    if (warned.has(message)) return;
    warned.add(message);
    warnings.publish(message);
  };
  // Subscribers never change execution: a failing one is reported once and skipped.
  const subscriberFailed = () => warn("An event subscriber failed.");
  const events = createFanout<[RunEvent, EventDelivery]>(subscriberFailed);
  const changes = createFanout<[]>(subscriberFailed);
  const notifyChange = () => changes.publish();
  const runDeps = {
    ...(options.mode === "interactive" && deps.memory ? { memory: deps.memory } : {}),
    ...(deps.globalRules ? { globalRules: deps.globalRules } : {}),
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.usage ? { usage: deps.usage } : {}),
    ...(deps.images ? { images: deps.images } : {}),
    agents: deps.agents,
    git: deps.git,
    store: deps.store,
    clock: deps.clock,
    processes: deps.processes,
    ownerPid: deps.ownerPid,
    onEvent(event: RunEvent, delivery: EventDelivery) {
      events.publish(event, delivery);
      notifyChange();
    },
    onChange: notifyChange,
    warn,
  };

  const ids = new Set<string>();
  const makeId = () => {
    for (;;) {
      const id = deps.newRunId?.() ?? newRunId(deps.clock);
      if (!ids.has(id)) {
        ids.add(id);
        return id;
      }
    }
  };

  const runSettings = (name: string, config: AgentConfig) => {
    const initialSettings =
      options.mode === "interactive" ? options.initialSettings?.(name) : undefined;
    return {
      ...baseSettings(config),
      ...(initialSettings?.length ? { initialSettings } : {}),
    };
  };
  const baseSettings = (config: AgentConfig) => ({
    mode: options.mode,
    repoDir: options.repoDir,
    command: config.command,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.mcpServers === undefined ? {} : { mcpServers: options.mcpServers }),
    ...(options.sessionResources ? { sessionResources: options.sessionResources } : {}),
    ...(options.promptContext === undefined ? {} : { promptContext: options.promptContext }),
    ...(options.campaignRules === undefined ? {} : { campaignRules: options.campaignRules }),
    ...(options.identity === undefined ? {} : { identity: options.identity }),
    ...(options.trace === undefined ? {} : { trace: options.trace }),
    turnTimeoutMs: options.turnTimeoutMs,
    ...(options.autoContinue === undefined ? {} : { autoContinueLimit: options.autoContinue }),
    cancelGraceMs: options.cancelGraceMs ?? CANCEL_GRACE_MS,
    killGraceMs: options.killGraceMs ?? KILL_GRACE_MS,
    policies: [
      basePolicy(options.policy, options.mode, options.overrides, options.allowPermission),
      ...(options.restrict ?? []),
    ],
    prompts: options.prompts ?? DEFAULT_PROMPT_TEMPLATES,
    ...(options.usageAttribution === undefined
      ? {}
      : { usageAttribution: options.usageAttribution }),
    ...(options.providerFallback ? { providerFallback: options.providerFallback } : {}),
  });
  const startedAt = deps.clock.now().toISOString();
  // A recovered run keeps its ID, so its sequence numbers continue after the saved events.
  const lastSeq = options.recovery
    ? await deps.store.eventsAfter(options.recovery.id, 0).then(
        (page) => page.cursor,
        () => 0,
      )
    : 0;
  const runs = options.recovery
    ? [
        (() => {
          const agent = options.agents.find(({ name }) => name === options.recovery?.agent);
          if (!agent) throw new Error(`agent '${options.recovery.agent}' is not configured`);
          return new Run(options.recovery, runDeps, runSettings(agent.name, agent.config), lastSeq);
        })(),
      ]
    : options.agents.map(({ name, config }) => {
        const id = makeId();
        const record: RunRecord = {
          id,
          agent: name,
          status: "queued",
          firstPrompt: options.prompt ?? "",
          ...(options.promptSender === undefined || options.prompt === undefined
            ? {}
            : { firstPromptSender: options.promptSender }),
          turns: 0,
          ...(options.directory === undefined
            ? {
                base: options.base,
                branch: `code60/${id}`,
                worktree: join(options.worktreeRoot, id),
              }
            : { base: null, branch: null, worktree: options.directory }),
          ownerPid: deps.ownerPid,
          ...(options.owner === undefined ? {} : { owner: options.owner }),
          ...(options.ownerAddress === undefined ? {} : { ownerAddress: options.ownerAddress }),
          ...(options.assignHandle ? { handle: options.assignHandle() } : {}),
          startedAt,
        };
        return new Run(record, runDeps, runSettings(name, config));
      });
  if (!options.recovery) await Promise.all(runs.map((run) => run.queue()));

  // K6 admission: at most `maxParallel` runs of this call are started at the same time.
  const admission = createAdmission(options.maxParallel);
  const withdraw = new Map<Run, () => void>();
  if (!options.recovery)
    for (const run of runs)
      withdraw.set(
        run,
        admission.add({
          ready: () => run.status === "queued",
          run: () => {
            void run.start();
            return run.finished;
          },
        }),
      );

  const find = (runId: string): Run => {
    const run = runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error(`no run with ID '${runId}'`);
    return run;
  };

  /** Resolves or rejects like `work`, but only after the run's events so far were delivered. */
  const delivered = <T>(run: Run, work: Promise<T>): Promise<T> =>
    work.finally(() => run.delivered());

  return {
    mode: options.mode,
    start: admission.pump,
    runs: () => runs.map((run) => run.view()),
    settled(runId) {
      const run = find(runId);
      return delivered(run, run.finished);
    },
    onEvent: (listener) => events.add(listener),
    eventsDelivered: (runId) => find(runId).delivered(),
    onChange: (listener) => changes.add(listener),
    onWarning: (listener) => warnings.add(listener),
    reply(runId, text, origin, deliveredText, images) {
      const run = find(runId);
      // State errors still throw synchronously.
      return delivered(run, run.reply(text, origin, deliveredText, images));
    },
    restore(runId) {
      const run = find(runId);
      return delivered(run, run.restore());
    },
    handoff(runId, summary, text, reason, deliveredText, origin, images) {
      const run = find(runId);
      return delivered(run, run.handoff(summary, text, reason, deliveredText, origin, images)).then(
        (receipt) => receipt && { dispatched: delivered(run, receipt.dispatched) },
      );
    },
    setMode(runId, change) {
      const run = find(runId);
      return delivered(run, run.setMode(change));
    },
    switchProvider(runId, options) {
      const run = find(runId);
      return delivered(run, run.switchProvider(options));
    },
    finish: (runId) => find(runId).finish(),
    stop(runId) {
      const run = find(runId);
      withdraw.get(run)?.();
      return delivered(run, run.shutdown(false));
    },
    cancelTurn: (runId) => find(runId).cancelTurn("user"),
    pause(runId, { at }) {
      const run = find(runId);
      return delivered(run, run.pause(at));
    },
    resume(runId) {
      const run = find(runId);
      return delivered(run, run.resume());
    },
    answerPermission(permissionId, answer) {
      return runs.some((run) => run.answerPermission(permissionId, answer));
    },
    askUser(runId, request, signal) {
      const run = find(runId);
      return delivered(run, run.askUser(request, signal));
    },
    toolCalled(runId, call) {
      find(runId).toolCalled(call);
    },
    async shutdown(force = false) {
      admission.close();
      await Promise.all(runs.map((run) => delivered(run, run.shutdown(force))));
    },
    done: Promise.all(runs.map((run) => delivered(run, run.finished))).then(() => {}),
    async results() {
      return Promise.all(
        runs.map(async (run): Promise<RunResult> => {
          const r = run.record;
          let changedFiles: number | null = null;
          if (run.hasWorktree && r.base !== null) {
            changedFiles = await workspaceChangedFiles(deps.git, r.worktree, r.base)
              .then((files) => files.length)
              .catch(() => null);
          }
          return {
            id: r.id,
            agent: r.agent,
            status: r.status as FinalRunStatus | "paused",
            reason: r.reason ?? null,
            branch: r.branch,
            worktree: r.worktree,
            changedFiles,
            ...(r.autoContinues === undefined ? {} : { autoContinues: r.autoContinues }),
          };
        }),
      );
    },
  };
}
