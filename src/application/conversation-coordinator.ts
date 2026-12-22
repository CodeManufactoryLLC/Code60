import { createHash, randomUUID } from "node:crypto";
import {
  type ChatIntegration,
  type ChatOpenedResult,
  isOwnerAddress,
  MCP_CONTROL_LIMITS,
  type OwnerAddress,
  type QueuedMessage,
  type SavedChat,
  type SequencedEvent,
  type TaskContext,
} from "../bridge/index.js";
import type { PromptSender } from "../core/index.js";
import { ACTIVE_STATUSES, type Orchestrator, type RunEvent, type RunView } from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import { ActivityDisplay } from "./activity-display.js";
import type { BrowserAutomation } from "./browser-automation.js";
import type { ChatCheckpoints } from "./chat-checkpoints.js";
import { ChatStateLog } from "./chat-state-store.js";
import { ConversationReplies } from "./conversation-replies.js";
import type { ConversationSchedules, ScheduleDelivery } from "./conversation-schedules.js";
import { postAutomatic, type SpecGateCheck, specGateCheck } from "./mail/post.js";
import { chatMailAddresses } from "./mailbox-chat-receiver.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import type { WorkerUpdate } from "./mcp-control.js";
import type { McpGateway } from "./mcp-gateway.js";
import type { PlanStore } from "./plans.js";
import type { SpecChats } from "./spec-chats.js";
import {
  systemTimerClock,
  type TimerClock,
  type WorkerStall,
  WorkerStallWatch,
} from "./worker-stall.js";

const message = diagnosticMessage;

/**
 * The memory conversation one project chat owns. Branching a chat (a new checkpoint revision)
 * starts a conversation of its own, so recall never crosses a rewind.
 */
export const chatMemoryKey = (directory: string, revision = 0) => `${directory}:branch:${revision}`;

/** A worker run dispatched by the orchestration chat. Ownership is held only in memory. */
export interface Worker {
  taskId?: string | undefined;
  planId?: string;
  planTaskId?: string;
  /** The chat generation that dispatched it; only that chat may control it. */
  generation: number;
  directory: string;
  provider: string;
  /** Role name the orchestrator gave the worker at dispatch. */
  label?: string;
  /** The last turn already reported to the chat, so each turn wakes it at most once. */
  reportedTurn: number;
  /** The tail of the reply in the current turn. */
  reply: string;
}

/** One worker turn a chat's saved task records. */
type SavedWorkerEntry = TaskContext["workers"][number];
/** What a saved entry cannot say: which chat generation, project and provider dispatched it. */
type WorkerOrigin = Pick<Worker, "generation" | "directory" | "provider">;

/** A decision of a spec's build that waits for its chat's answer. */
export interface PendingSpecDecision {
  id: string;
  workflowId: string;
  point: string;
  /** What to fix in a reply, or undefined when the point accepts it. */
  check(reply: unknown): string | undefined;
  /** Settles the decision with the chat's reply, or undefined for the point's default. */
  settle(reply: unknown): void;
  /** The chat turn the decision was delivered in, once its mail was. */
  turn?: number;
}

/** How the turn that carried a batch of mail ended. */
type MailTurnEnd = "ended" | { failed: string };

/** One batch of mail on its way into a chat: whether the turn started, and how it ended. */
export interface MailTurn {
  accepted: boolean;
  ended: Promise<MailTurnEnd>;
}

/** The mailboxes of a project's chats, as the update scheduler reaches them. */
export interface ChatMail {
  /** Whether mail waits for the chat that could be sent now. */
  due(session: ChatSession): boolean;
  /** Has the chat's mailbox looked at again: it sends its batch if the chat is free. */
  kick(session: ChatSession): void;
  /** The chat ended for good: its waiting mail is passed on instead of being discarded. */
  closed(session: ChatSession): void;
  /** Stores an automatic message in its receiver's mailbox, or throws why it was refused. */
  post(post: MailPost): MailRecord;
  /** The chat's open mail (waiting or in a turn) at each of its addresses, in acceptance order. */
  open(session: ChatSession): MailRecord[];
  /** One mailbox's messages in acceptance order, finished ones included until pruned. */
  list(address: OwnerAddress, states?: readonly MailRecord["state"][]): MailRecord[];
  /** Withdraws a message wherever it stands. */
  settle(target: string | { from: string; key: string }): void;
}

const MAIL_NOT_FREE = "The chat was not free for its mail";

/**
 * Resolves when the turn the chat is in, or starts next, is over. A turn that failed, timed out or
 * was cut short did not deliver its mail; neither did a session that ended.
 */
function watchTurn(chat: Orchestrator): { ended: Promise<MailTurnEnd>; dispose(): void } {
  let dispose = () => {};
  const ended = new Promise<MailTurnEnd>((resolve) => {
    dispose = chat.onEvent((event) => {
      if (event.type === "turnEnd") {
        const outcome = event.outcome ?? (event.stopReason === "cancelled" ? "cancelled" : "");
        resolve(
          outcome === "" || outcome === "finished" || outcome === "limited"
            ? "ended"
            : { failed: `The turn ended early: ${outcome.replace("_", " ")}` },
        );
      } else if (event.type === "status" && !ACTIVE_STATUSES.has(event.status))
        resolve({ failed: event.reason ?? `The chat's session ended: ${event.status}` });
    });
  });
  void ended.then(() => dispose());
  return { ended, dispose: () => dispose() };
}

/** A worker result or stall notice whose post the mailbox refused for now. */
interface UnpostedWorker {
  route: "worker.updates" | "worker.stall";
  update: WorkerUpdate;
  what: string;
}

/** Worker results kept per chat while the mailbox refuses them, at most. */
const UNPOSTED_LIMIT = 256;

/** All mutable state and capabilities belong to one orchestration conversation. */
export class ChatSession {
  checkpoints: ChatCheckpoints | undefined;
  /** A separate working tree from an earlier build, until its changes are landed in the project. */
  integration: ChatIntegration | undefined;
  rewinding = false;
  readonly writableReviews = new Set<string>();
  readonly replies = new ConversationReplies();
  reservations = 0;
  tasks: TaskContext[] = [];
  taskId: string | undefined;
  /** Set on a Work Owner; `id` is its spec once the chat created it or was started for it. */
  spec: { id?: string | undefined } | undefined;
  /** Set on a workflow's assistant chat: the workflow it is for. */
  workflow: { id: string } | undefined;
  /** Set on the Work Owner of a workstream. */
  workstream: { id: string } | undefined;
  /** What a person told this Work Owner's subagents directly; `turn` once a turn carries it. */
  directNotes: { runId: string; text: string; turn?: number | undefined }[] = [];
  /** Workers this chat dispatched and gave up by a rewind or restart. Presentation only. */
  readonly retiredWorkers = new Set<string>();
  saved: SavedChat | undefined;
  historyRun: RunView | undefined;
  historyLoaded = false;
  restored = false;
  selectedAt = 0;
  deliveryPending = false;
  /** While a batch of mail is being handed to the chat: nothing else may start a turn. */
  mailDelivering = false;
  /** The chat a `new` or `restart` made, so the window can show it; none before it has a run. */
  opened(projectId: string): ChatOpenedResult | undefined {
    const id = this.run?.id;
    return id ? { type: "chat-opened", projectId, id } : undefined;
  }
  get run(): RunView | undefined {
    return this.chat?.runs()[0] ?? this.historyRun;
  }
  title: string | undefined;
  archived = false;
  titleAttempted = false;
  /** Who set `title`. A `person` title is never replaced by an agent or fallback title. */
  titleSource: "person" | "agent" | "fallback" | undefined = undefined;
  titleTask: { abort: AbortController; done: Promise<void> } | undefined;
  plans: PlanStore | undefined;
  /** What the chat recorded with `code60_record_state`, once its folder is known. */
  workingState: ChatStateLog | undefined;
  /** Opens the working state saved in the chat's folder, beside its plans. */
  async openWorkingState(directory: string, clock: { now(): Date }): Promise<void> {
    const log = await ChatStateLog.open(directory, { now: () => clock.now() });
    if (this.chatDirectory === directory) this.workingState = log;
  }
  planScope: string | undefined;
  reviewTask: { title: string; turn: number; reviewId?: string } | undefined;
  revoked = false;
  chat: Orchestrator | undefined;
  chatDirectory: string | null = null;
  chatError: string | null = null;
  chatEvents: SequencedEvent[] = [];
  chatPending: SequencedEvent[] = [];
  /**
   * The newest revision views had seen when the transcript was released from memory. Reloaded
   * events carry it, so a view that kept the transcript does not append it a second time.
   */
  releasedRevision: number | undefined;
  chatDisposers: (() => void)[] = [];
  mcpGateway: McpGateway | undefined;
  browser: BrowserAutomation | undefined;
  browserChat: Orchestrator | undefined;
  browserTurn: number | undefined;
  dispatches = new Map<string, { key: string; result: Promise<unknown> }>();
  workerScope = randomUUID();
  /** Decisions of the spec's build that wait for this chat's answer, by id. */
  readonly specDecisions = new Map<string, PendingSpecDecision>();
  updatesPaused = false;
  /**
   * While a batch of mail is being sent: the task of the worker results it carries (the oldest
   * one's), so the turn runs under that task, as a worker's update always did.
   */
  mailTask: string | undefined;
  /** The turn count at which the chat's mailbox was last asked to send, so it is asked once. */
  mailAsked: number | undefined;
  /** Human messages sent while a turn ran, oldest first; each waits for its own turn. */
  queue: QueuedMessage[] = [];
  /** Set by Stop, a failed send or a restart: the queue waits for the user. */
  queueHeld = false;
  queueDraining = false;
  /** Send now is cancelling the turn; nothing else may take the next one. */
  interrupting = false;

  readonly activity: ActivityDisplay;
  /** The schedules the chat owns, once its folder, and so its id, is known. */
  schedules: ConversationSchedules | undefined;
  constructor(
    readonly chatGeneration: number,
    changed: () => void = () => {},
  ) {
    this.activity = new ActivityDisplay({ changed });
  }
}

interface CoordinationDeps {
  hasPendingFeedback?(session: ChatSession): boolean;
  /** Whether a review that still needs the worker (uncaptured or with feedback queued) is open. */
  openReview?(session: ChatSession, runId: string): boolean;
  directory(): string | undefined;
  view(id: string): RunView | undefined;
  closing(): boolean;
  changed(): void;
  /**
   * Renders worker results as their lines; the chat's turn frames the lines it carries with the
   * active `worker.updates.project` template (`mail/chat-mail.ts`).
   */
  formatUpdates(updates: WorkerUpdate[]): string;
  /** Resolves whether the prompt was dispatched; state errors throw synchronously. */
  deliver(
    session: ChatSession,
    text: string,
    origin?: "automatic" | PromptSender,
    deliveredText?: string,
  ): Promise<boolean>;
  /**
   * The project's Work Owners. Between turns they settle the decisions a finished turn left
   * unanswered; the chats' mailboxes open a spec's chat and send mail through them.
   */
  specChats?(): Pick<SpecChats, "idle" | "open" | "mail">;
  /** Sends the head of the session's message queue if it can go now. */
  drainQueue?(session: ChatSession): void;
  /** The mailboxes of the project's chats; read when used, since the host builds them later. */
  mail?(): ChatMail | undefined;
  /**
   * Whether a Factory line gate's request is still wanted: asked, from the data its mail was saved
   * with, just before the Work Owner's mail is taken into a turn. Without it, requests stay.
   */
  gateCurrent?(check: SpecGateCheck): boolean;
  /**
   * When the chat's next automatic turn may start: undefined for now, else the time its
   * workstream's daily limit starts again. A person's message never waits for it.
   */
  heldUntil?(session: ChatSession): number | undefined;
  /** Time for the stall watch and held turns; tests pass a fake one. */
  timerClock?: TimerClock;
}

/** In-memory conversation authority and delivery; process lifecycle stays in the controller. */
export class ConversationCoordinator {
  private generation = 0;
  current: ChatSession;
  sessions: ChatSession[];
  private readonly registry = new Map<string, Worker>();
  /**
   * Saved task entries recorded by this launch's chats. A released worker is rebuilt from them,
   * so its chat keeps owning it; entries restored from disk have no origin and grant nothing.
   * Weak keys: an entry dropped by a rewind or a removed task takes its origin with it.
   */
  private readonly origins = new WeakMap<SavedWorkerEntry, WorkerOrigin>();
  /**
   * Workers being resumed, with how many resumes are in flight: the run is not active yet, so
   * they must not be released meanwhile. A count, so one failed resume cannot unpin another.
   */
  private readonly resuming = new Map<string, number>();
  private updateTimer: ReturnType<typeof setTimeout> | undefined;
  /** Looks at the chats again when the first held one may take automatic turns. */
  private cancelHeld: (() => void) | undefined;
  /** Schedules whose due runs are being handed to the mailbox, so they are taken once. */
  private readonly posting = new WeakSet<ConversationSchedules>();
  /** The schedule message each chat's schedules have in a mailbox, until it is delivered. */
  private readonly scheduleMail = new WeakMap<
    ConversationSchedules,
    { to: OwnerAddress; key: string; delivery: ScheduleDelivery }
  >();
  /** Worker results the mailbox refused for now, posted again at the next pass. */
  private readonly unposted = new WeakMap<ChatSession, UnpostedWorker[]>();
  /** Notices workers that stop making progress in the middle of a turn. */
  private readonly stalls: WorkerStallWatch;
  /**
   * Checks asked again just before a waiting message is taken into a turn, by message id: an
   * offer, such as a Needs attention stop, the router may withdraw meanwhile. In memory only:
   * after a restart the router offers it again.
   */
  private readonly rechecks = new Map<string, () => boolean>();

  constructor(private readonly deps: CoordinationDeps) {
    this.stalls = new WorkerStallWatch(deps.timerClock ?? systemTimerClock, (stall) =>
      this.stalled(stall),
    );
    this.current = this.open(0);
    this.sessions = [this.current];
  }

  private open(generation: number): ChatSession {
    return new ChatSession(generation, this.deps.changed);
  }

  get workers(): ReadonlyMap<string, Worker> {
    return this.registry;
  }

  create(): ChatSession {
    const session = this.open(++this.generation);
    this.sessions.push(session);
    this.current = session;
    return session;
  }

  /** A restarted chat keeps the workers of the chat it replaces as retired, so they stay hidden. */
  replace(previous?: ChatSession, directory?: string): ChatSession {
    const session = this.open(++this.generation);
    if (previous) {
      // A restarted chat keeps the schedules it owns; their runs go to the new session.
      session.schedules = previous.schedules;
      this.retire(session, [
        ...previous.retiredWorkers,
        ...this.dispatchedWorkers(previous, directory).keys(),
      ]);
      this.sessions.splice(this.sessions.indexOf(previous), 1, session);
      // Its schedules go to the new session, so their waiting run is withdrawn, not passed on.
      this.withdrawScheduleMail(previous);
      // The replaced chat is gone for good: mail still waiting for it is passed on.
      this.deps.mail?.()?.closed(previous);
      // A restarted chat keeps its unsent messages, held until the user resumes them.
      session.queue = previous.queue.map((item) => ({
        ...item,
        state: item.state === "failed" ? item.state : "held",
      }));
      session.queueHeld = session.queue.length > 0;
    } else this.sessions = [session];
    this.current = session;
    return session;
  }

  /** Gives a chat its schedules; a run coming due wakes it as a worker's turn ending does. */
  bindSchedules(session: ChatSession, schedules: ConversationSchedules): void {
    session.schedules = schedules;
    schedules.currentDelivery = () => {
      const sent = this.scheduleMail.get(schedules);
      if (
        sent &&
        this.deps
          .mail?.()
          ?.list(sent.to, ["in_turn"])
          .some((row) => row.from === "code60" && row.key === sent.key)
      )
        return sent.delivery;
      return undefined;
    };
    schedules.onDue = () => {
      this.deps.changed();
      this.scheduleUpdates();
    };
    schedules.onChange = () => this.deps.changed();
  }

  /** Whether a run of the chat's schedules waits and may go: a person's Stop holds them. */
  private schedulesDue(session: ChatSession): boolean {
    return !!session.schedules?.due && !session.schedules.held;
  }

  /**
   * The mailbox address of the chat that owns a worker or schedule: a Work Owner's `spec:<id>`,
   * which opens its chat again, or else `chat:<runId>`.
   */
  private mailAddress(session: ChatSession): OwnerAddress | undefined {
    return chatMailAddresses(session).find(isOwnerAddress);
  }

  /** The key of one worker result or stall notice: posting it again gives the first back. */
  private static workerKey(runId: string, turn: number, what: string): string {
    return `worker:${runId}:${turn}:${what}`;
  }

  /**
   * Posts one worker result or stall notice to the chat's mailbox, rendered as before. The
   * mailbox delivers it at the chat's next free turn and retries or passes it on (KB-ARCH-009).
   */
  private postWorker(
    route: "worker.updates" | "worker.stall",
    session: ChatSession,
    update: WorkerUpdate,
    what: string,
  ): void {
    if (this.tryPostWorker({ route, update, what }, session)) return;
    // Refused (the mailbox has not started yet, is off or full): kept, and posted again on the
    // next pass, so a result is never lost because it ended at the wrong moment.
    const kept = this.unposted.get(session) ?? [];
    kept.push({ route, update, what });
    if (kept.length > UNPOSTED_LIMIT) kept.shift();
    this.unposted.set(session, kept);
  }

  private tryPostWorker(entry: UnpostedWorker, session: ChatSession): boolean {
    const mail = this.deps.mail?.();
    const to = this.mailAddress(session);
    if (!mail || !to) return false;
    const { update, what } = entry;
    const text = this.deps.formatUpdates([update]);
    const key = ConversationCoordinator.workerKey(update.runId, update.turn, what);
    try {
      if (entry.route === "worker.stall") postAutomatic("worker.stall", to, { text, key }, mail);
      else postAutomatic("worker.updates", to, { text, key }, mail);
      return true;
    } catch (cause) {
      process.emitWarning(`Could not post a worker result yet: ${message(cause)}`, {
        code: "CODE60_MAILBOX",
      });
      return false;
    }
  }

  /** Posts the worker results a refused post kept, oldest first, stopping at the first refusal. */
  private repostWorkers(session: ChatSession): void {
    const kept = this.unposted.get(session);
    while (kept?.length) {
      const head = kept[0];
      if (!head || !this.tryPostWorker(head, session)) return;
      kept.shift();
    }
    this.unposted.delete(session);
  }

  /** The key of a schedule delivery: its runs with how many merged, so a later merge is new. */
  private static scheduleKey(delivery: ScheduleDelivery): string {
    const runs = delivery.inbox.runs
      .map((run) => `${run.scheduleId}@${run.dueAt}#${run.merged}`)
      .join(",");
    return `schedule:${createHash("sha256").update(runs).digest("hex")}`;
  }

  /**
   * Hands the runs of the chat's schedules that came due to its mailbox as one `schedule.run`
   * message. The scheduler keeps them until the mailbox has delivered that message (KB-ARCH-009),
   * and is told only then, so runs coming due meanwhile merge there as before, and a restart
   * before it heard finds the delivered row by its key instead of posting again. A Stop, a
   * replaced chat or a rewind withdraws a message still waiting; the scheduler offers it again.
   */
  private async postSchedules(session: ChatSession): Promise<void> {
    const schedules = session.schedules;
    const mail = this.deps.mail?.();
    const to = this.mailAddress(session);
    if (!schedules || !mail || !to || this.posting.has(schedules)) return;
    this.posting.add(schedules);
    try {
      const sent = this.scheduleMail.get(schedules);
      if (sent) {
        const row = mail.list(sent.to).findLast((entry) => entry.key === sent.key);
        if (row?.state === "delivered") {
          this.scheduleMail.delete(schedules);
          await schedules.delivered(sent.delivery);
        } else if (row?.state === "waiting" || row?.state === "in_turn") {
          if (row.state === "waiting" && (schedules.held || sent.to !== to)) {
            mail.settle(row.id);
            this.scheduleMail.delete(schedules);
          }
          return;
        } else this.scheduleMail.delete(schedules);
      }
      if (!this.schedulesDue(session)) return;
      const delivery = await schedules.take();
      if (!delivery) return;
      const key = ConversationCoordinator.scheduleKey(delivery);
      // Escalation is terminal for this occurrence, including across restarts.
      // A later merged occurrence has a different key and can still wake the owner.
      const prior = mail
        .list(to, ["delivered", "escalated"])
        .findLast((entry) => entry.from === "code60" && entry.key === key);
      if (prior?.state === "escalated") return;
      if (prior?.state === "delivered") {
        // Delivered before a restart, and the scheduler had not heard yet.
        await schedules.delivered(delivery);
        return;
      }
      postAutomatic("schedule.run", to, { text: delivery.text, key }, mail);
      this.scheduleMail.set(schedules, { to, key, delivery });
    } catch (cause) {
      // The runs stay with the scheduler and are offered again at the next pass.
      process.emitWarning(`Could not post schedule runs: ${message(cause)}`, {
        code: "CODE60_MAILBOX",
      });
    } finally {
      this.posting.delete(schedules);
    }
  }

  /** Withdraws a schedule message still waiting for the chat; its runs stay with the scheduler. */
  private withdrawScheduleMail(session: ChatSession): void {
    const schedules = session.schedules;
    const sent = schedules && this.scheduleMail.get(schedules);
    if (!schedules || !sent) return;
    try {
      const mail = this.deps.mail?.();
      const row = mail?.list(sent.to, ["waiting"]).find((entry) => entry.key === sent.key);
      if (!row) return;
      mail?.settle(row.id);
      this.scheduleMail.delete(schedules);
    } catch {
      // The mailbox is off; nothing of it can be delivered either.
    }
  }

  /** Worker results and stall notices still open in the chat's mailbox. */
  waitingUpdates(session: ChatSession): number {
    return this.openWorkerMail(session).length;
  }

  private openWorkerMail(session: ChatSession, runId?: string) {
    const prefix = runId === undefined ? "worker:" : `worker:${runId}:`;
    try {
      return (this.deps.mail?.()?.open(session) ?? []).filter(
        (row) => row.from === "code60" && row.key?.startsWith(prefix),
      );
    } catch {
      return [];
    }
  }

  /** Withdraws the chat's open worker results: the workers are no longer its own (rewind). */
  private withdrawWorkerMail(session: ChatSession): void {
    const mail = this.deps.mail?.();
    for (const row of this.openWorkerMail(session))
      try {
        mail?.settle(row.id);
      } catch {
        // The mailbox is off; nothing of it can be delivered either.
      }
  }

  assertCurrent(session: ChatSession): void {
    if (session.revoked || session.rewinding || !this.sessions.includes(session))
      throw new Error("This orchestration chat is no longer current");
  }

  requireScope(scope: string, session: ChatSession): void {
    this.assertCurrent(session);
    if (!this.deps.directory())
      throw new Error("Open a project in Code60 before dispatching workers");
    if (scope !== session.workerScope)
      throw new Error("The scope token is stale; call code60_get_context again");
  }

  /**
   * A worker this chat dispatched in the open project: its live registration, or else a copy
   * rebuilt from the chat's saved tasks once the ended worker was released. Changes to a copy are
   * not kept; `reinstate` registers it again before it runs.
   */
  ownedWorker(id: string, session: ChatSession): Worker {
    this.assertCurrent(session);
    const worker = this.worker(id);
    if (
      !worker ||
      worker.generation !== session.chatGeneration ||
      worker.directory !== this.deps.directory()
    )
      throw new Error("No worker with this ID was dispatched by this chat in the open project");
    return worker;
  }

  /** A dispatched worker by ID: its registration, or the record its chat's saved tasks keep. */
  worker(id: string): Worker | undefined {
    return this.registry.get(id) ?? this.saved(id);
  }

  /**
   * Registers a released worker again, so a resumed run reports to its chat. It stays pinned
   * until `resumed`, because its run is not active until the resume has started it.
   */
  reinstate(id: string, worker: Worker): Worker {
    this.resuming.set(id, (this.resuming.get(id) ?? 0) + 1);
    const registered = this.registry.get(id);
    if (registered) return registered;
    this.registry.set(id, worker);
    return worker;
  }

  /** The resume started its run or failed, so ordinary release rules apply again. */
  resumed(id: string): void {
    const count = (this.resuming.get(id) ?? 0) - 1;
    if (count > 0) this.resuming.set(id, count);
    else this.resuming.delete(id);
  }

  /**
   * Every worker this chat generation owns, in any directory: registered ones and those rebuilt
   * from the saved tasks. Rewind and the snapshot read this, not the registry alone.
   */
  generationWorkers(session: ChatSession): Map<string, Worker> {
    const result = new Map<string, Worker>();
    for (const task of session.tasks)
      for (const entry of task.workers) {
        if (result.has(entry.runId) || this.registry.has(entry.runId)) continue;
        if (this.origins.get(entry)?.generation !== session.chatGeneration) continue;
        const worker = this.saved(entry.runId);
        if (worker) result.set(entry.runId, worker);
      }
    for (const [id, worker] of this.registry)
      if (worker.generation === session.chatGeneration) result.set(id, worker);
    return result;
  }

  /** Workers this chat dispatched in the directory and still owns, in dispatch order. */
  ownedWorkerIds(session: ChatSession, directory: string | undefined): string[] {
    const ids = new Set<string>();
    for (const task of session.tasks)
      for (const entry of task.workers) {
        const origin = this.origins.get(entry);
        if (
          origin?.generation === session.chatGeneration &&
          origin.directory === directory &&
          !this.registry.has(entry.runId)
        )
          ids.add(entry.runId);
      }
    for (const [id, worker] of this.registry)
      if (worker.generation === session.chatGeneration && worker.directory === directory)
        ids.add(id);
    return [...ids];
  }

  private saved(id: string): Worker | undefined {
    for (const session of this.sessions) {
      let found: { entry: SavedWorkerEntry; origin: WorkerOrigin; taskId: string } | undefined;
      for (const task of session.tasks)
        for (const entry of task.workers) {
          const origin = entry.runId === id ? this.origins.get(entry) : undefined;
          if (origin?.generation === session.chatGeneration)
            found = { entry, origin, taskId: task.id };
        }
      if (!found) continue;
      const { entry, origin, taskId } = found;
      const plan = session.plans?.active();
      const planned = entry.planTaskId
        ? plan?.tasks.some((task) => task.id === entry.planTaskId)
        : false;
      return {
        taskId,
        ...(planned && plan && entry.planTaskId
          ? { planId: plan.id, planTaskId: entry.planTaskId }
          : {}),
        ...origin,
        ...(entry.label === undefined ? {} : { label: entry.label }),
        // It ended after its last saved turn was reported, so only a later turn wakes the chat.
        reportedTurn: entry.turn,
        reply: "",
      };
    }
    return undefined;
  }

  /**
   * Releases ended workers once nothing still needs their registration: no queued update, no
   * active plan and no open review refers to them, and the chat's saved tasks record them, so
   * every reader can rebuild them from there.
   */
  releaseEnded(): void {
    for (const [id, worker] of this.registry) {
      if (this.resuming.has(id)) continue;
      const status = this.deps.view(id)?.status;
      if (status && ACTIVE_STATUSES.has(status)) continue;
      const session = this.sessions.find((item) => item.chatGeneration === worker.generation);
      if (!session || this.openWorkerMail(session, id).length > 0) continue;
      const plan = session.plans?.active();
      if (
        plan &&
        (worker.planId === plan.id || plan.tasks.some((task) => task.workerIds.includes(id)))
      )
        continue;
      if (this.deps.openReview?.(session, id)) continue;
      const saved = this.saved(id);
      if (saved?.generation !== worker.generation || saved.directory !== worker.directory) continue;
      this.registry.delete(id);
      this.stalls.forget(id);
    }
  }

  register(
    id: string,
    session: ChatSession,
    directory: string,
    provider: string,
    label?: string,
  ): void {
    this.registry.set(id, {
      ...(session.taskId ? { taskId: session.taskId } : {}),
      generation: session.chatGeneration,
      directory,
      provider,
      ...(label === undefined ? {} : { label }),
      reportedTurn: -1,
      reply: "",
    });
  }

  liveWorkerCount(session: ChatSession): number {
    return [...this.registry].filter(([id, worker]) => {
      const status = this.deps.view(id)?.status;
      return worker.generation === session.chatGeneration && status && ACTIVE_STATUSES.has(status);
    }).length;
  }

  assertCapacity(session: ChatSession, maxParallel: number, ownReservation = 0): void {
    this.assertCurrent(session);
    if (this.liveWorkerCount(session) + session.reservations - ownReservation >= maxParallel)
      throw new Error(
        `All ${maxParallel} worker slots are in use. Finish or stop an idle worker first.`,
      );
  }

  deduplicate(
    session: ChatSession,
    requestId: string,
    key: string,
    start: () => Promise<unknown>,
  ): Promise<unknown> {
    const previous = session.dispatches.get(requestId);
    if (previous)
      return previous.key === key
        ? previous.result
        : Promise.reject(new Error("This requestId was already used with other arguments"));
    if (session.dispatches.size >= 4096)
      return Promise.reject(
        new Error("This chat reached its lifetime dispatch limit. Start a new project chat."),
      );
    const result = start();
    session.dispatches.set(requestId, { key, result });
    void result.catch(() => {
      if (session.dispatches.get(requestId)?.result === result)
        session.dispatches.delete(requestId);
    });
    return result;
  }

  send(
    session: ChatSession,
    text: string,
    origin?: "automatic" | PromptSender,
    deliveredText?: string,
    taskId: string | null | undefined = session.taskId,
  ): Promise<boolean> {
    this.assertCurrent(session);
    const run = session.chat?.runs()[0];
    if (!run || !session.chat) throw new Error("No orchestration session is available");
    // The core retains the authoritative readiness checks and their existing errors.
    const task = session.tasks.find((task) => task.id === taskId);
    if (taskId && !task) throw new Error("The originating task context is unavailable");
    const previous = session.taskId;
    const previousReview = session.reviewTask;
    session.taskId = taskId ?? undefined;
    if (task)
      session.reviewTask = {
        title: task.title,
        turn: task.turn,
        ...(task.reviewId ? { reviewId: task.reviewId } : {}),
      };
    // Schedules the person changed since the chat's last message come first, so it stops on them.
    const notices = origin === undefined ? session.schedules?.pendingNotices() : undefined;
    let dispatched: Promise<boolean>;
    try {
      dispatched = this.deps.deliver(
        session,
        text,
        origin,
        notices
          ? `${notices.text}\n\n--- New human request ---\n${deliveredText ?? text}`
          : deliveredText,
      );
    } catch (cause) {
      session.taskId = previous;
      session.reviewTask = previousReview;
      throw cause;
    }
    if (origin === undefined) {
      session.updatesPaused = false;
      // The person wrote: runs their Stop held may go again.
      session.schedules?.hold(false);
      if (notices)
        void dispatched.then((sent) => {
          if (sent) void session.schedules?.delivered(notices).catch(() => {});
        });
    }
    return dispatched;
  }

  pause(session: ChatSession): void {
    session.updatesPaused = true;
    session.activity.stop();
  }
  resume(session: ChatSession): void {
    session.updatesPaused = false;
    session.schedules?.hold(false);
    this.scheduleUpdates();
  }

  /** Whether the chat still has queued messages, worker updates, timer wake-ups or plan or review feedback to send. */
  hasPendingDelivery(session: ChatSession): boolean {
    return (
      session.queue.length > 0 ||
      !!this.deps.mail?.()?.due(session) ||
      this.openWorkerMail(session).length > 0 ||
      !!this.unposted.get(session)?.length ||
      this.schedulesDue(session) ||
      session.deliveryPending ||
      session.mailDelivering ||
      session.queueDraining ||
      !!this.deps.hasPendingFeedback?.(session)
    );
  }

  rotateScopes(): void {
    for (const session of this.sessions) {
      session.workerScope = randomUUID();
      session.activity.invalidate();
    }
  }

  revoke(session: ChatSession): void {
    session.revoked = true;
    session.activity.invalidate();
    session.workerScope = randomUUID();
    this.unposted.delete(session);
    session.dispatches.clear();
  }
  /**
   * Workers this chat dispatched, in dispatch order, with their role labels. A live registration
   * wins; otherwise the chat's saved tasks keep ownership of workers dispatched in an earlier
   * launch, so they stay nested under it after a restart. This is for presentation only: control
   * still requires a live registration through `ownedWorker`.
   */
  dispatchedWorkers(
    session: ChatSession,
    directory: string | undefined,
  ): Map<string, string | undefined> {
    const result = new Map<string, string | undefined>();
    for (const task of session.tasks)
      for (const entry of task.workers)
        if (!this.registry.has(entry.runId))
          result.set(entry.runId, entry.label ?? result.get(entry.runId));
    for (const [id, worker] of this.registry)
      if (worker.generation === session.chatGeneration && worker.directory === directory)
        result.set(id, worker.label);
    return result;
  }

  /** The chat that dispatched a worker, by the same rules as `dispatchedWorkers`. */
  workerOwner(id: string, directory: string | undefined): ChatSession | undefined {
    const worker = this.registry.get(id);
    if (worker)
      return worker.directory === directory
        ? this.sessions.find((session) => session.chatGeneration === worker.generation)
        : undefined;
    return this.sessions.find((session) =>
      session.tasks.some((task) => task.workers.some((entry) => entry.runId === id)),
    );
  }

  /**
   * Record workers this chat no longer owns, skipping any it still does. Call after the chat's
   * tasks and registrations have been cut back.
   */
  retire(session: ChatSession, ids: Iterable<string>, directory?: string): void {
    const owned = this.dispatchedWorkers(session, directory);
    for (const id of ids) if (!owned.has(id)) session.retiredWorkers.add(id);
  }

  forgetWorkers(session: ChatSession): void {
    for (const [id, worker] of this.registry)
      if (worker.generation === session.chatGeneration) {
        this.registry.delete(id);
        this.stalls.forget(id);
        this.resuming.delete(id);
      }
    // Released workers lose their ownership too: no saved task entry grants it any more.
    for (const task of session.tasks) for (const entry of task.workers) this.origins.delete(entry);
    this.withdrawWorkerMail(session);
    this.unposted.delete(session);
    // A rewind may end schedules (`retain`): their waiting run is offered again if still due.
    this.withdrawScheduleMail(session);
    session.dispatches.clear();
    session.workerScope = randomUUID();
  }

  /** Tells a worker's chat that the worker is still in its turn but has stopped making progress. */
  private stalled(stall: WorkerStall): void {
    const worker = this.registry.get(stall.runId);
    const session = this.sessions.find((item) => item.chatGeneration === worker?.generation);
    const view = this.deps.view(stall.runId);
    if (
      !worker ||
      !session ||
      view?.status !== (stall.kind === "permission" ? "waiting" : "running")
    ) {
      this.stalls.forget(stall.runId);
      return;
    }
    const update: WorkerUpdate = {
      ...(worker.taskId ? { taskId: worker.taskId } : {}),
      runId: stall.runId,
      provider: worker.provider,
      status: view.status,
      turn: stall.turn,
      excerpt: worker.reply,
      stall: { kind: stall.kind, minutes: stall.minutes },
    };
    this.postWorker("worker.stall", session, update, `stall-${stall.kind}`);
    this.scheduleUpdates();
  }

  stop(): void {
    this.stalls.stop();
    if (this.updateTimer !== undefined) clearTimeout(this.updateTimer);
    this.updateTimer = undefined;
    this.cancelHeld?.();
    // Mail stays in the mailboxes: what waits is delivered after the next start.
    for (const session of this.sessions) session.activity.invalidate();
  }

  /** Queues one update per ended or failed worker turn; streamed chunks never wake the chat. */
  trackWorker(event: RunEvent): void {
    const worker = this.registry.get(event.runId);
    if (!worker) return;
    this.stalls.observe(event);
    if (event.type === "prompt") {
      worker.reply = "";
      const session = this.sessions.find((session) => session.chatGeneration === worker.generation);
      const task = session?.tasks.find((task) => task.id === worker.taskId);
      if (
        task &&
        !task.workers.some((entry) => entry.runId === event.runId && entry.turn === event.turn)
      ) {
        const entry: SavedWorkerEntry = {
          runId: event.runId,
          turn: event.turn,
          ...(worker.label ? { label: worker.label } : {}),
          ...(worker.planTaskId ? { planTaskId: worker.planTaskId } : {}),
        };
        task.workers.push(entry);
        this.origins.set(entry, {
          generation: worker.generation,
          directory: worker.directory,
          provider: worker.provider,
        });
      }
      return;
    }
    if (event.type === "message") {
      worker.reply = `${worker.reply}${event.text}`.slice(-MCP_CONTROL_LIMITS.excerpt);
      return;
    }
    const session = this.sessions.find((session) => session.chatGeneration === worker.generation);
    if (event.type !== "status" || !session) return;
    const view = this.deps.view(event.runId);
    const turn = view?.turns ?? worker.reportedTurn;
    const ended = !ACTIVE_STATUSES.has(event.status);
    const turnEnded = event.status === "idle" ? event.reason?.startsWith("turn ") === true : ended;
    const exited = ended && event.reason === "the agent exited while idle";
    if (!(turnEnded && turn > worker.reportedTurn) && !exited) {
      // An ended worker with nothing to report may already be released.
      if (ended) this.releaseEnded();
      return;
    }
    worker.reportedTurn = turn;
    const update: WorkerUpdate = {
      ...(worker.taskId ? { taskId: worker.taskId } : {}),
      runId: event.runId,
      provider: worker.provider,
      status: event.status,
      turn,
      ...(view?.lastStopReason === undefined ? {} : { stopReason: view.lastStopReason }),
      ...(ended && event.reason !== undefined ? { reason: event.reason } : {}),
      excerpt: worker.reply,
    };
    this.postWorker("worker.updates", session, update, event.status);
    if (ended) this.releaseEnded();
    // The person's queue goes first; the chat's mail follows at its next free turn.
    this.scheduleUpdates();
  }

  scheduleUpdates(): void {
    if (this.deps.closing()) return;
    // Queued human messages go first, ahead of plans, feedback and worker updates.
    for (const session of this.sessions)
      if (session.queue.length && !session.queueHeld) this.deps.drainQueue?.(session);
    if (this.updateTimer !== undefined) return;
    // A short delay coalesces several workers ending together into one prompt.
    this.updateTimer = setTimeout(() => {
      this.updateTimer = undefined;
      for (const session of this.sessions) {
        this.deps.specChats?.().idle(session);
        void this.deliverUpdates(session);
      }
    }, 50);
  }

  /**
   * Hands due schedule runs to the chat's mailbox, then, only between the chat's turns and never
   * overlapping a prompt, has the mailbox send what waits for the chat: worker results, schedule
   * runs, workflow questions and a Work Owner's items, in the order the mailbox accepted them.
   */
  private async deliverUpdates(session: ChatSession): Promise<void> {
    this.repostWorkers(session);
    await this.postSchedules(session);
    // Workers whose results the mailbox delivered since may be released now.
    this.releaseEnded();
    if (this.deps.hasPendingFeedback?.(session)) return;
    if (
      this.deps.closing() ||
      (session.queue.length > 0 && !session.queueHeld) ||
      session.deliveryPending ||
      session.mailDelivering ||
      session.updatesPaused ||
      !this.deps.mail?.()?.due(session) ||
      this.held(session)
    )
      return;
    const chat = session.chat;
    const run = chat?.runs()[0];
    if (!chat || !run || run.status !== "idle" || run.stopping || run.modeChanging) return;
    this.askMail(session, run.turns);
  }

  /** Whether the chat's automatic turns wait for its daily limit; they are tried again after it. */
  private held(session: ChatSession): boolean {
    const until = this.deps.heldUntil?.(session);
    if (until === undefined) return false;
    const clock = this.deps.timerClock ?? systemTimerClock;
    this.cancelHeld?.();
    this.cancelHeld = clock.schedule(
      () => {
        this.cancelHeld = undefined;
        this.scheduleUpdates();
      },
      Math.max(0, until - clock.now()) + 1_000,
    );
    return true;
  }

  /** When the turns of the chat and its workers that run now began. */
  runningTurns(session: ChatSession): number[] {
    const workers = [...this.registry]
      .filter(([, worker]) => worker.generation === session.chatGeneration)
      .map(([id]) => this.deps.view(id));
    return [session.chat?.runs()[0], ...workers].flatMap((run) =>
      run?.turnStartedAt ? [Date.parse(run.turnStartedAt)] : [],
    );
  }

  /** The mailboxes of the project's chats, or throws when the project has none. */
  chatMail(): ChatMail {
    const mail = this.deps.mail?.();
    if (!mail) throw new Error("This project's chats cannot take mail");
    return mail;
  }

  /**
   * Whether a Factory line gate's request is still wanted, from the data saved with its mail. A
   * check that throws counts as no longer wanted; without a check every request stays.
   */
  gateCurrent(check: SpecGateCheck): boolean {
    if (!this.deps.gateCurrent) return true;
    try {
      return this.deps.gateCurrent(check) === true;
    } catch {
      return false;
    }
  }

  /** Has a waiting message ask `current` again just before its turn; false withdraws it. */
  recheck(id: string, current: () => boolean): void {
    this.rechecks.set(id, current);
  }

  /** The project's Work Owners, for the code that reaches a chat through its project. */
  specChats(): Pick<SpecChats, "open" | "mail"> {
    const chats = this.deps.specChats?.();
    if (!chats) throw new Error("This project's chats cannot take mail");
    return chats;
  }

  /**
   * The mail lane of a free turn. The mailbox sends its own batch, so it is asked once per turn:
   * if it takes the turn the other lanes wait for the next one, and if it does not (the mail was
   * passed on, or could not be sent) they go on at the next look.
   */
  private askMail(session: ChatSession, turns: number): boolean {
    const mail = this.deps.mail?.();
    if (!mail || session.mailAsked === turns || !mail.due(session)) return false;
    session.mailAsked = turns;
    mail.kick(session);
    this.scheduleUpdates();
    return true;
  }

  /**
   * Whether the chat's mail may take the turn now: nothing is being sent, no human message waits,
   * and the chat is idle. A saved chat with no live session is free, since it is taken up again
   * for its mail. A running turn is never cancelled or steered. When it is free, the gate requests
   * waiting for a Work Owner that are no longer wanted are withdrawn first, so they take no turn.
   */
  mailFree(session: ChatSession): boolean {
    if (!this.chatFree(session)) return false;
    this.dropStaleMail(session);
    return true;
  }

  /**
   * Withdraws each message waiting for the chat that is no longer wanted: a gate request whose
   * saved re-check says its step was written or its gate is no longer the system's, or an offer
   * whose check says so. An offer's check is forgotten once its message is withdrawn or taken.
   */
  private dropStaleMail(session: ChatSession): void {
    const mail = this.deps.mail?.();
    if (!mail) return;
    try {
      for (const row of mail.open(session)) {
        const offer = this.rechecks.get(row.id);
        if (row.state !== "waiting") {
          this.rechecks.delete(row.id);
          continue;
        }
        const check = specGateCheck(row);
        if ((check && !this.gateCurrent(check)) || (offer && !wanted(offer))) {
          mail.settle(row.id);
          this.rechecks.delete(row.id);
        }
      }
    } catch {
      // A mailbox that cannot be read sends nothing either; it reports its own failure.
    }
  }

  private chatFree(session: ChatSession): boolean {
    if (this.deps.closing() || session.revoked || session.rewinding) return false;
    if (!this.sessions.includes(session)) return false;
    if (session.deliveryPending || session.mailDelivering) return false;
    if (session.queueDraining || session.interrupting) return false;
    if (session.queue.length > 0 && !session.queueHeld) return false;
    if (this.held(session)) return false;
    if (!session.chat || session.restored) return true;
    if (session.updatesPaused || this.deps.hasPendingFeedback?.(session)) return false;
    const run = session.chat.runs()[0];
    // A session that ended is tried, so the failed try is counted and the mail moves on in time.
    if (run && !ACTIVE_STATUSES.has(run.status)) return true;
    return !!run && run.status === "idle" && !run.stopping && !run.modeChanging;
  }

  /**
   * Gives the chat one batch of its mail as an automatic turn, through `send`, which resolves
   * whether the turn started. `ended` settles only when that turn is over, so the mailbox marks
   * the batch delivered then and not when it was sent.
   */
  async deliverMail(session: ChatSession, send: () => Promise<boolean>): Promise<MailTurn> {
    const refused = (failed: string): MailTurn => ({
      accepted: false,
      ended: Promise.resolve({ failed }),
    });
    if (!this.mailFree(session)) return refused(MAIL_NOT_FREE);
    session.mailDelivering = true;
    session.mailTask = this.mailTask(session);
    // A live session is watched from before the send, so a turn that ends at once is not missed.
    let watch = session.chat && !session.restored ? watchTurn(session.chat) : undefined;
    try {
      if (!(await send())) {
        watch?.dispose();
        return refused(MAIL_NOT_FREE);
      }
      session.activity.received();
      if (!watch && session.chat) watch = watchTurn(session.chat);
      const mail = this.deps.mail?.();
      const ended = (
        watch?.ended ?? Promise.resolve<MailTurnEnd>({ failed: "The chat has no session" })
      ).then((end) => {
        // The turn is over: a decision it left unanswered takes its default before the next
        // mail goes, and mail that arrived during it is looked at now.
        this.deps.specChats?.().idle(session);
        mail?.kick(session);
        return end;
      });
      return { accepted: true, ended };
    } catch (cause) {
      watch?.dispose();
      throw cause;
    } finally {
      session.mailDelivering = false;
      session.mailTask = undefined;
      this.deps.changed();
    }
  }

  /** The task of the oldest worker result in the batch the chat's mailbox took into a turn. */
  private mailTask(session: ChatSession): string | undefined {
    const rows = this.openWorkerMail(session).sort((a, b) => a.seq - b.seq);
    for (const row of rows) {
      if (row.state !== "in_turn") continue;
      const runId = row.key?.split(":")[1];
      const taskId = runId ? this.worker(runId)?.taskId : undefined;
      if (taskId && session.tasks.some((task) => task.id === taskId)) return taskId;
    }
    return undefined;
  }
}

/** Whether an offer is still wanted; a check that throws says no. */
function wanted(current: () => boolean): boolean {
  try {
    return current() === true;
  } catch {
    return false;
  }
}

/** The folder of the project whose chats these are, in whichever scope it is asked. */
export const projectOfChats = (
  owners: readonly {
    state: { conversations: ConversationCoordinator; workspace?: { dir: string } | undefined };
  }[],
  chats: ConversationCoordinator,
) => owners.find(({ state }) => state.conversations === chats)?.state.workspace?.dir;
