import { randomUUID } from "node:crypto";
import {
  type AgentHandle,
  type ChatImage,
  type ChatIntegration,
  type ChatOpenedResult,
  isOwnerAddress,
  MCP_CONTROL_LIMITS,
  type OwnerAddress,
  type QueuedMessage,
  type SavedChat,
  type SequencedEvent,
  type TaskContext,
  WORKER_REFUSAL_MEMORY_MS,
  type WorkerRefusalReason,
  workerSlotStatus,
} from "../bridge/index.js";
import type { PromptSender } from "../core/index.js";
import {
  ACTIVE_STATUSES,
  isPersonTurn,
  type Orchestrator,
  type RunEvent,
  type RunView,
} from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import { ActivityDisplay } from "./activity-display.js";
import { BriefReader } from "./brief-reader.js";
import type { BrowserAutomation } from "./browser-automation.js";
import type { ChatCheckpoints } from "./chat-checkpoints.js";
import { ChatStateLog } from "./chat-state-store.js";
import { ConversationReplies } from "./conversation-replies.js";
import {
  type ConversationSchedules,
  legacyScheduleMailKey,
  type ScheduleDelivery,
  scheduleMailKey,
} from "./conversation-schedules.js";
import type { HeldMail, HeldPost } from "./mail/held-mail.js";
import { postAutomatic } from "./mail/post.js";
import type { MailTurnEnd } from "./mailbox.js";
import { chatMailAddresses } from "./mailbox-chat-receiver.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import type { WorkerUpdate } from "./mcp-control.js";
import type { McpGateway } from "./mcp-gateway.js";
import { type ImageDelivery, restoreQueue, savedQueue } from "./message-queue.js";
import type { GatheredSlotHolder } from "./worker-slots.js";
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
  /** The chat generation that dispatched it; only that chat may control it. */
  generation: number;
  directory: string;
  provider: string;
  /** Role name the orchestrator gave the worker at dispatch. */
  label?: string;
  /** When the chat's dispatch registered it (epoch milliseconds), for the worker slots view. */
  acceptedAt?: number;
  /** The last turn already reported to the chat, so each turn wakes it at most once. */
  reportedTurn: number;
  /** The tail of the reply in the current turn. */
  reply: string;
  /**
   * Set once its end has released the tasks it owned, so later final statuses do not repeat it.
   * Cleared when it runs again, so the end of a resumed run releases them too.
   */
  ownerReleased?: boolean;
}

/** One worker turn a chat's saved task records. */
type SavedWorkerEntry = TaskContext["workers"][number];
/** What a saved entry cannot say: which chat generation, project and provider dispatched it. */
type WorkerOrigin = Pick<Worker, "generation" | "directory" | "provider">;

/** One batch of mail on its way into a chat: whether the turn started, and how it ended. */
export interface MailTurn {
  accepted: boolean;
  ended: Promise<MailTurnEnd>;
}

/** The mailboxes of a project's chats, as the update scheduler reaches them. */
export interface ChatMail {
  /** Whether mail waits for the chat that could be sent now. */
  due(session: ChatSession): boolean;
  /** Whether that mail holds something the person asked for, which no limit or pause holds back. */
  asked(session: ChatSession): boolean;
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
 * Resolves when the turn the chat is in, or starts next, is over. A turn that failed or timed out
 * did not deliver its mail; neither did a session that ended. A cancelled turn was interrupted.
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
            : outcome === "cancelled"
              ? "interrupted"
              : { failed: `The turn ended early: ${outcome.replace("_", " ")}` },
        );
      } else if (event.type === "status" && !ACTIVE_STATUSES.has(event.status))
        resolve({ failed: event.reason ?? `The chat's session ended: ${event.status}` });
    });
  });
  void ended.then(() => dispose());
  return { ended, dispose: () => dispose() };
}

/** All mutable state and capabilities belong to one orchestration conversation. */
export class ChatSession {
  checkpoints: ChatCheckpoints | undefined;
  /** A separate working tree from an earlier build, until its changes are landed in the project. */
  integration: ChatIntegration | undefined;
  rewinding = false;
  readonly writableReviews = new Set<string>();
  readonly replies = new ConversationReplies();
  readonly brief = new BriefReader();
  reservations = 0;
  tasks: TaskContext[] = [];
  taskId: string | undefined;
  /** Set on the Work Owner of a campaign. */
  campaign: { id: string } | undefined;
  /** What a person told this Work Owner's subagents directly; `turn` once a turn carries it. */
  directNotes: { runId: string; text: string; turn?: number | undefined }[] = [];
  /** Workers this chat dispatched and gave up by a rewind or restart. Presentation only. */
  readonly retiredWorkers = new Set<string>();
  saved: SavedChat | undefined;
  /**
   * The provider this chat fell back to when its own could not connect. While the chat is still
   * on it, workers it dispatches without naming a provider use it too, not the primary.
   */
  fallbackProvider: string | undefined;
  historyRun: RunView | undefined;
  historyLoaded = false;
  restored = false;
  selectedAt = 0;
  deliveryPending = false;
  /** While a batch of mail is being handed to the chat: nothing else may start a turn. */
  mailDelivering = false;
  /** The provider a worker this chat dispatches without naming one starts on. */
  workerProvider(primary: string | null): string | null {
    const current = this.run?.agent;
    return current && this.fallbackProvider === current ? current : primary;
  }
  /** The chat a `new` or `restart` made, so the window can show it; none before it has a run. */
  opened(projectId: string): ChatOpenedResult | undefined {
    const id = this.run?.id;
    return id ? { type: "chat-opened", projectId, id } : undefined;
  }
  get run(): RunView | undefined {
    return this.chat?.runs()[0] ?? this.historyRun;
  }
  title: string | undefined;
  /** Randomly generated origami handle for project chats; absent for workflow and spec chats. */
  handle: AgentHandle | undefined;
  archived = false;
  /** When it was archived, in milliseconds since the epoch; absent while it is not archived. */
  archivedAt: number | undefined;
  titleAttempted = false;
  /** Who set `title`. A `person` title is never replaced by an agent or fallback title. */
  titleSource: "person" | "agent" | "fallback" | undefined = undefined;
  titleTask: { abort: AbortController; done: Promise<void> } | undefined;
  /** What the chat recorded with `code60_record_state`, once its folder is known. */
  workingState: ChatStateLog | undefined;
  /** Opens the working state saved in the chat's folder. */
  async openWorkingState(directory: string, clock: { now(): Date }): Promise<void> {
    const log = await ChatStateLog.open(directory, { now: () => clock.now() });
    if (this.chatDirectory === directory) this.workingState = log;
  }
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
  sendingImage: QueuedMessage | undefined;
  imageDelivery: ImageDelivery | undefined;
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
    images?: ChatImage[],
  ): Promise<boolean>;
  /**
   * Sends a chat one batch of its mail as an automatic turn: `label` and the batch are what the
   * transcript shows, the batch is what the agent is sent. False when the chat did not take it.
   */
  sendMail?(session: ChatSession, label: string, batch: string): Promise<boolean>;
  /** Sends the head of the session's message queue if it can go now. */
  drainQueue?(session: ChatSession): void;
  /** The mailboxes of the project's chats; read when used, since the host builds them later. */
  mail?(): ChatMail | undefined;
  /**
   * When the chat's next automatic turn may start: undefined for now, else the time its
   * campaign's daily limit starts again. A person's message never waits for it.
   */
  heldUntil?(session: ChatSession): number | undefined;
  /** A worker the chat started has ended, so whatever it owned is let go. */
  workerEnded?(session: ChatSession, runId: string): void;
  /** Time for the stall watch and held turns; tests pass a fake one. */
  timerClock?: TimerClock;
  /**
   * Where worker results the mailbox refused for now wait, in order and on disk, until a later
   * pass posts them; read when used, since the host builds the mailbox later. Without it they
   * wait in this process only.
   */
  held?(): HeldMail | undefined;
}

/** In-memory conversation authority and delivery; process lifecycle stays in the controller. */
export class ConversationCoordinator {
  private generation = 0;
  current: ChatSession;
  sessions: ChatSession[];
  private readonly registry = new Map<string, Worker>();
  /** Each chat generation's last refused dispatch, kept for `WORKER_REFUSAL_MEMORY_MS`. */
  private readonly refusals = new Map<number, { at: number; reason: WorkerRefusalReason }>();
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
  /**
   * The schedules the person paused or ended, with a run waiting, while the chat read its due
   * runs: a delivery read across a pause or end of one of its runs is stale and is not posted.
   */
  private readonly withdrawnWhileReading = new WeakMap<ConversationSchedules, Set<string>>();
  /**
   * Worker results the mailbox refused for now while the chat has no address or nothing holds
   * them, posted again at the next pass. With an address they wait in `held` instead.
   */
  private readonly unposted = new WeakMap<ChatSession, HeldPost[]>();
  /** Notices workers that stop making progress in the middle of a turn. */
  private readonly stalls: WorkerStallWatch;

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
      // A restarted Work Owner still leads its campaign, and hears what it was not told yet.
      if (previous.campaign) session.campaign = { ...previous.campaign };
      session.directNotes = previous.directNotes;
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
      restoreQueue(session, savedQueue(previous));
    } else this.sessions = [session];
    this.current = session;
    return session;
  }

  /** A deleted chat leaves for good: its mail is passed on and its schedules' mail withdrawn. */
  forget(session: ChatSession): void {
    const index = this.sessions.indexOf(session);
    if (index < 0) return;
    this.sessions.splice(index, 1);
    this.withdrawScheduleMail(session);
    this.deps.mail?.()?.closed(session);
    if (this.current === session)
      this.current =
        this.sessions.find((entry) => !entry.archived) ?? this.sessions[0] ?? this.create();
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
    // A paused or ended schedule's run must not go: the message carrying it is withdrawn, and the
    // runs still due are posted again.
    schedules.address = () => {
      const owner = this.sessions.find((entry) => entry.schedules === schedules);
      return owner && this.mailAddress(owner);
    };
    schedules.onWithdraw = (scheduleId) => {
      this.withdrawnWhileReading.get(schedules)?.add(scheduleId);
      const sent = this.scheduleMail.get(schedules);
      if (!sent?.delivery.inbox.runs.some((run) => run.scheduleId === scheduleId)) return;
      this.withdrawMail(schedules);
      this.scheduleUpdates();
    };
  }

  /** Whether a run of the chat's schedules waits and may go: a person's Stop holds them. */
  private schedulesDue(session: ChatSession): boolean {
    return !!session.schedules?.due && !session.schedules.held;
  }

  /** The mailbox address of the chat that owns a worker or schedule. */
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
    const entry: HeldPost = {
      route,
      text: this.deps.formatUpdates([update]),
      key: ConversationCoordinator.workerKey(update.runId, update.turn, what),
    };
    // Whatever waits from before goes first, so results keep their order.
    this.repostWorkers(session);
    if (!this.waitingToPost(session) && this.tryPostWorker(entry, session)) return;
    // Refused (the mailbox has not started yet, is off or full): kept, on disk once the chat has
    // an address, and posted again on the next pass, so a result is never lost because it ended
    // at the wrong moment, however many wait.
    const to = this.mailAddress(session);
    const held = this.deps.held?.();
    if (to && held) held.hold(to, entry);
    else this.unposted.set(session, [...(this.unposted.get(session) ?? []), entry]);
  }

  /** Whether results refused earlier still wait to be posted for the chat. */
  private waitingToPost(session: ChatSession): boolean {
    const to = this.mailAddress(session);
    return (
      !!this.unposted.get(session)?.length || (!!to && !!this.deps.held?.()?.has(to, "worker:"))
    );
  }

  private tryPostWorker(entry: HeldPost, session: ChatSession): boolean {
    const mail = this.deps.mail?.();
    const to = this.mailAddress(session);
    if (!mail || !to) return false;
    const { key, text } = entry;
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
    const to = this.mailAddress(session);
    if (to) this.deps.held?.()?.flush(to, (entry) => this.tryPostWorker(entry, session));
  }

  /** The chat's held worker results are withdrawn: a rewind made them stale. */
  private dropUnposted(session: ChatSession): void {
    this.unposted.delete(session);
    const to = this.mailAddress(session);
    if (to) this.deps.held?.()?.drop(to, (entry) => entry.key.startsWith("worker:"));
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
      const withdrawn = new Set<string>();
      this.withdrawnWhileReading.set(schedules, withdrawn);
      const delivery = await schedules.take().finally(() => {
        this.withdrawnWhileReading.delete(schedules);
      });
      if (!delivery) return;
      // One of its runs was paused or ended while they were read: it is stale, so it is read again.
      if (delivery.inbox.runs.some((run) => withdrawn.has(run.scheduleId))) {
        this.scheduleUpdates();
        return;
      }
      const key = scheduleMailKey(delivery.inbox.runs);
      const legacy = legacyScheduleMailKey(delivery.inbox.runs);
      // Escalation is terminal for this occurrence, including across restarts and under the key
      // an earlier Code60 gave it.
      // A later merged occurrence has a different key and can still wake the owner.
      const prior = mail
        .list(to, ["delivered", "escalated"])
        .findLast(
          (entry) => entry.from === "code60" && (entry.key === key || entry.key === legacy),
        );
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
    if (session.schedules) this.withdrawMail(session.schedules);
  }

  private withdrawMail(schedules: ConversationSchedules): void {
    const sent = this.scheduleMail.get(schedules);
    if (!sent) return;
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

  /**
   * The chat read this worker to the end or acted on it itself, so a result still waiting to be
   * delivered would only tell it what it already knows. One already in a turn is left alone.
   */
  heard(session: ChatSession, runId: string): void {
    const mail = this.deps.mail?.();
    for (const row of this.openWorkerMail(session, runId))
      if (row.state !== "in_turn")
        try {
          mail?.settle(row.id);
        } catch {
          // The mailbox is off; nothing of it can be delivered either.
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

  /**
   * A chat loaded from its file owns the workers its tasks record. Without this a restart left
   * every earlier worker unknown to its chat, so it could not be read, resumed or stopped.
   */
  adopt(session: ChatSession): void {
    for (const task of session.tasks) {
      if (!task.project) continue;
      for (const entry of task.workers)
        if (!session.retiredWorkers.has(entry.runId) && !this.origins.has(entry))
          this.origins.set(entry, {
            generation: session.chatGeneration,
            directory: task.project,
            // The saved entry does not say; readers fall back to the run's own record.
            provider: "",
          });
    }
  }

  /** A new worker whose provider could not connect started on `provider` instead. */
  providerChanged(id: string, provider: string): void {
    const worker = this.registry.get(id);
    if (worker) this.registry.set(id, { ...worker, provider });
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
    // A resumed run that ends must release its tasks again.
    if (registered) {
      registered.ownerReleased = false;
      return registered;
    }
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
      return {
        taskId,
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
   * Releases ended workers once nothing still needs their registration: no queued update
   * and no open review refers to them, and the chat's saved tasks record them, so
   * every reader can rebuild them from there.
   */
  releaseEnded(): void {
    for (const [id, worker] of this.registry) {
      if (this.resuming.has(id)) continue;
      const view = this.deps.view(id);
      // Polling can see a terminal view while the final status is still being persisted.
      // Keep the registration so trackWorker can post that turn's result to the chat.
      if (view && (ACTIVE_STATUSES.has(view.status) || view.turns > worker.reportedTurn)) continue;
      const session = this.sessions.find((item) => item.chatGeneration === worker.generation);
      if (!session || this.openWorkerMail(session, id).length > 0) continue;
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
      acceptedAt: Date.now(),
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

  assertCapacity(
    session: ChatSession,
    maxParallel: number,
    action: "dispatch" | "resume",
    ownReservation = 0,
  ): void {
    this.assertCurrent(session);
    if (this.liveWorkerCount(session) + session.reservations - ownReservation >= maxParallel) {
      if (action === "dispatch") this.refused(session, "owner_slots_full");
      throw new Error(
        `All ${maxParallel} worker slots are in use. Finish or stop an idle worker first.`,
      );
    }
  }

  private refused(session: ChatSession, reason: WorkerRefusalReason): void {
    this.refusals.delete(session.chatGeneration);
    if (this.refusals.size >= 256) {
      const oldest = this.refusals.keys().next().value;
      if (oldest !== undefined) this.refusals.delete(oldest);
    }
    this.refusals.set(session.chatGeneration, { at: Date.now(), reason });
  }

  /**
   * The chat's slot use exactly as `assertCapacity` counts it (live workers plus reservations),
   * each worker it holds, and its last refusal in the past ten minutes. It changes no slot; it
   * only drops the chat's refusal entry once that has expired. `handle` names a worker by its run
   * ID; reservations are dispatches not yet registered, so they are listed as preparing without
   * a name, provider or start time.
   */
  slots(
    session: ChatSession,
    handle: (id: string) => string | undefined,
    now = Date.now(),
  ): {
    used: number;
    holders: GatheredSlotHolder[];
    lastRefusal: { at: number; reason: WorkerRefusalReason } | null;
  } {
    const holders: GatheredSlotHolder[] = [];
    for (let index = 0; index < session.reservations; index++)
      holders.push({
        handle: null,
        label: null,
        provider: null,
        status: "preparing",
        holdsSlot: true,
        heldSince: null,
        waiting: null,
      });
    for (const [id, worker] of this.registry) {
      if (worker.generation !== session.chatGeneration) continue;
      const status = this.deps.view(id)?.status;
      if (!status || (!ACTIVE_STATUSES.has(status) && status !== "paused")) continue;
      holders.push({
        handle: handle(id) ?? null,
        label: worker.label?.trim() || null,
        provider: worker.provider,
        status: workerSlotStatus(status),
        holdsSlot: status !== "paused",
        heldSince:
          worker.acceptedAt === undefined ? null : new Date(worker.acceptedAt).toISOString(),
        waiting: status === "paused" ? "paused_by_user" : null,
      });
    }
    const refusal = this.refusals.get(session.chatGeneration);
    if (refusal && now - refusal.at >= WORKER_REFUSAL_MEMORY_MS)
      this.refusals.delete(session.chatGeneration);
    return {
      used: this.liveWorkerCount(session) + session.reservations,
      holders,
      lastRefusal: this.refusals.get(session.chatGeneration) ?? null,
    };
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
    images?: ChatImage[],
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
    const person = isPersonTurn(origin);
    const notices = person ? session.schedules?.pendingNotices() : undefined;
    let dispatched: Promise<boolean>;
    try {
      dispatched = this.deps.deliver(
        session,
        text,
        origin,
        notices
          ? `${notices.text}\n\n--- New human request ---\n${deliveredText ?? text}`
          : deliveredText,
        ...(images?.length ? ([images] as const) : []),
      );
    } catch (cause) {
      session.taskId = previous;
      session.reviewTask = previousReview;
      throw cause;
    }
    if (person) {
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

  /** Whether the chat still has queued messages, worker updates, timer wake-ups or review feedback to send. */
  hasPendingDelivery(session: ChatSession): boolean {
    return (
      session.queue.length > 0 ||
      !!this.deps.mail?.()?.due(session) ||
      this.openWorkerMail(session).length > 0 ||
      this.waitingToPost(session) ||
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
    // Held results stay on disk: a project switch revokes its chats, and the mailbox posts them.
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
    this.dropUnposted(session);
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
    if (!ended) worker.ownerReleased = false;
    else if (!worker.ownerReleased) {
      worker.ownerReleased = true;
      this.deps.workerEnded?.(session, event.runId);
    }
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
    // Queued human messages go first, ahead of feedback and worker updates.
    for (const session of this.sessions)
      if (session.queue.length && !session.queueHeld) this.deps.drainQueue?.(session);
    if (this.updateTimer !== undefined) return;
    // A short delay coalesces several workers ending together into one prompt.
    this.updateTimer = setTimeout(() => {
      this.updateTimer = undefined;
      for (const session of this.sessions) {
        void this.deliverUpdates(session);
      }
    }, 50);
  }

  /**
   * Hands due schedule runs to the chat's mailbox, then, only between the chat's turns and never
   * overlapping a prompt, has the mailbox send what waits for the chat: worker results, schedule
   * runs and messages from other agents, in the order the mailbox accepted them.
   */
  private async deliverUpdates(session: ChatSession): Promise<void> {
    this.repostWorkers(session);
    await this.postSchedules(session);
    // Workers whose results the mailbox delivered since may be released now.
    this.releaseEnded();
    if (this.deps.hasPendingFeedback?.(session)) return;
    const mail = this.deps.mail?.();
    if (
      this.deps.closing() ||
      (session.queue.length > 0 && !session.queueHeld) ||
      session.deliveryPending ||
      session.mailDelivering ||
      !mail?.due(session) ||
      (!mail.asked(session) && (session.updatesPaused || this.held(session)))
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

  /** Sends a chat its mail, for the code that reaches a chat through its project. */
  sendMail(session: ChatSession, label: string, batch: string): Promise<boolean> {
    if (!this.deps.sendMail) throw new Error("This project's chats cannot take mail");
    return this.deps.sendMail(session, label, batch);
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
   * for its mail. A running turn is never cancelled or steered.
   */
  mailFree(session: ChatSession): boolean {
    if (this.deps.closing() || session.revoked || session.rewinding) return false;
    if (!this.sessions.includes(session)) return false;
    if (session.deliveryPending || session.mailDelivering) return false;
    if (session.queueDraining || session.interrupting) return false;
    if (session.queue.length > 0 && !session.queueHeld) return false;
    const asked = this.deps.mail?.()?.asked(session) ?? false;
    if (!asked && this.held(session)) return false;
    if (!session.chat || session.restored) return true;
    if ((session.updatesPaused && !asked) || this.deps.hasPendingFeedback?.(session)) return false;
    const run = session.chat.runs()[0];
    // A session that ended is tried, so the failed try is counted and the mail moves on in time.
    if (run && !ACTIVE_STATUSES.has(run.status)) return true;
    return !!run && run.status === "idle" && !run.stopping && !run.modeChanging;
  }

  /** Whether the chat's current turn carries mail: a message that cuts it short says so. */
  mailInTurn(session: ChatSession): boolean {
    try {
      return !!this.deps
        .mail?.()
        ?.open(session)
        .some((row) => row.state === "in_turn");
    } catch {
      return false;
    }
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
        // The turn is over: mail that arrived during it is looked at now.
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
