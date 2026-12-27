import {
  type ChatQueueEditResult,
  type Command,
  type DecisionRef,
  expandCommand,
  MAIL_CUT_SHORT_NOTE,
  type OrchestrationChatAction,
} from "../bridge/index.js";
import type { PromptSender } from "../core/index.js";
import { ACTIVE_STATUSES, decisionAnswerSender, type RunView } from "../core/index.js";
import type { ChatCheckpoints } from "./chat-checkpoints.js";
import { validateImages } from "./chat-images.js";
import { attachedChatFiles, displayedChatText } from "./chat-reference.js";
import {
  type ChatSession,
  type ConversationCoordinator,
  chatMemoryKey,
} from "./conversation-coordinator.js";
import {
  beginInterrupt,
  busy,
  claimQueued,
  clearQueue,
  contentOf,
  enqueue,
  failQueued,
  holdQueue,
  type ImageDelivery,
  keepUnsent,
  type QueuedContent,
  requireDelivery,
  requireQueued,
  resumeAfterSend,
  resumeQueue,
  takeQueued,
  trackImage,
  turnSettled,
  withdrawQueued,
} from "./message-queue.js";
import { trackAnswer } from "./option-card-actions.js";
import { captureTask } from "./task-context.js";

export { holdQueue, queueView, restoreQueue } from "./message-queue.js";

/** What a human message carries, whether it is sent now or waits in the queue. */
export type ChatMessage = QueuedContent;

type SendAction = Extract<OrchestrationChatAction, { type: "send" }>;
type QueueAction = Extract<
  OrchestrationChatAction,
  { type: "remove-queued" | "edit-queued" | "send-queued-now" | "clear-queue" | "resume-queue" }
>;

export interface ChatMessagesPorts {
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Finishes a dispatched image and saves the chat's final state, even during shutdown. */
  settleImage(session: ChatSession, operation: () => Promise<void>): Promise<void>;
  conversations(): ConversationCoordinator;
  /** The current project's chat with this run ID; throws when it is no longer current. */
  session(id: string): ChatSession;
  /** A saved or built-in command by name. */
  command(name: string): Command | undefined;
  /** The text saved-code references add to a message; rejects another chat's references. */
  references(references: NonNullable<ChatMessage["references"]>, runId: string): Promise<string>;
  /** Worker turns the checkpoint records, so Undo can tell later worker work apart. */
  checkpointWorkers(session: ChatSession): { runId: string; turn: number }[];
  workspaceDir(): string | null;
  ensureChatHistory(session: ChatSession): Promise<void>;
  chatCheckpoints(session: ChatSession): Promise<ChatCheckpoints>;
  saveChat(session: ChatSession): Promise<void>;
  persistChatSoon(session: ChatSession): void;
  /** Continues a restored or ended chat in a fresh provider session. */
  continueChat(
    session: ChatSession,
    text: string,
    origin: "automatic" | PromptSender | undefined,
    deliveredText: string | undefined,
    taskId: string,
    images?: ChatMessage["images"],
  ): Promise<undefined | { dispatched: Promise<boolean>; rollback(): Promise<void> }>;
  imageReplied(id: string, text: string, at: string): void;
  /** The decision a Work Owner's message answers, when Code60 wrote its text from a card. */
  cardAnswer(text: string): DecisionRef | undefined;
  /** Gives back an answer `cardAnswer` took, when its message was neither sent nor queued. */
  cardAnswerUnsent(text: string, decision: DecisionRef): void;
  /** The words and sender of Continue after a turn stopped at a limit. */
  continueButton(reason: NonNullable<SendAction["continueAfter"]>): {
    text: string;
    sender: PromptSender;
  };
  closing(): boolean;
  changed(): void;
  /** Overrides INTERRUPT_IDLE_TIMEOUT_MS. */
  interruptTimeoutMs?: number;
}

/** A live turn is in progress, so a new message must wait or interrupt it. */
function turnInProgress(session: ChatSession, run: RunView | undefined): boolean {
  return !session.restored && !!session.chat && busy(run);
}

/**
 * Human messages for project chats: sending, the per-chat queue that waits for the running turn,
 * and Send now, which cancels the turn first. Each message creates its Undo checkpoint only when
 * it is dispatched, never when it is queued.
 */
export class ChatMessages {
  constructor(private readonly ports: ChatMessagesPorts) {}

  /**
   * A send from a page or from one of Code60's card handlers. An answer to a Work Owner's
   * question or confirmation is known by the text Code60 wrote for it a moment ago; any other
   * message answers and closes no question. Continue after a limit sends the words Code60 wrote
   * for that button, for the person.
   */
  sendPerson(
    session: ChatSession,
    request: SendAction,
    decision?: DecisionRef,
  ): Promise<ImageDelivery | undefined> {
    const text = request.text ?? "";
    const fromCard = !decision && session.campaign ? this.ports.cardAnswer(text) : undefined;
    const button = request.continueAfter
      ? this.ports.continueButton(request.continueAfter)
      : undefined;
    return this.send(
      session,
      button ? { ...request, text: button.text } : request,
      decision ?? fromCard,
      button?.sender,
    ).catch((cause) => {
      // Neither sent nor queued: Send Again sends the same text, and it is still the answer.
      if (fromCard) this.ports.cardAnswerUnsent(text, fromCard);
      throw cause;
    });
  }

  /**
   * Sends a message, or queues it while a turn runs. Call inside the action queue. `decision`
   * marks an answer the person gave on a card; only Code60's own card handlers pass it.
   */
  async send(
    session: ChatSession,
    request: SendAction,
    decision?: DecisionRef,
    button?: PromptSender,
  ): Promise<ImageDelivery | undefined> {
    const message = contentOf(decision ? { ...request, decision } : request);
    if (turnInProgress(session, session.run) || session.imageDelivery || session.interrupting) {
      if (message.command !== undefined) this.command(message.command);
      if (message.images?.length) {
        await validateImages(message.images, session.run);
        const item = enqueue(session, message);
        try {
          await this.ports.saveChat(session);
        } catch (cause) {
          takeQueued(session, item.id);
          throw cause;
        }
        this.ports.changed();
        this.ports.conversations().scheduleUpdates();
        return;
      }
      enqueue(session, message);
      this.ports.persistChatSoon(session);
      this.ports.changed();
      return;
    }
    // `button` is the sender of words Code60 wrote for a button the person pressed. It is not
    // kept with a queued message; a button is only offered while the chat is idle.
    const delivery = await this.dispatch(session, message, undefined, false, button);
    if (!delivery) resumeAfterSend(session);
    this.ports.changed();
    return delivery;
  }

  /** Queue management and Send now for a queued item. */
  async queueAction(request: QueueAction): Promise<ChatQueueEditResult | undefined> {
    if (request.type === "send-queued-now") {
      await this.interrupt(request.id, request.itemId);
      return undefined;
    }
    return this.ports.exclusive(async () => {
      const session = this.ports.session(request.id);
      let result: ChatQueueEditResult | undefined;
      if (!("itemId" in request)) {
        if (request.type === "clear-queue") clearQueue(session);
        else resumeQueue(session);
      } else {
        const item = withdrawQueued(
          session,
          request.itemId,
          request.type === "edit-queued" ? "edit" : "remove",
        );
        if (request.type === "edit-queued") result = { type: "queue-edited", item };
      }
      if (!session.queue.length) session.queueHeld = false;
      this.ports.persistChatSoon(session);
      this.ports.conversations().scheduleUpdates();
      this.ports.changed();
      return result;
    });
  }

  /**
   * Send now: cancels the running turn like Stop (pausing browser work), waits
   * for the run to return to idle, then sends. Unlike Stop it leaves worker updates running and
   * keeps the rest of the queue, which continues after this message. A second Send now while one
   * is in progress is rejected.
   */
  async interrupt(id: string, itemId?: string, request?: SendAction): Promise<void> {
    const started = await this.ports.exclusive(async () => {
      const session = this.ports.session(id);
      if (itemId !== undefined) requireQueued(session, itemId);
      if (request?.command !== undefined) this.command(request.command);
      const images = request?.images ?? session.queue.find((item) => item.id === itemId)?.images;
      if (images?.length && turnInProgress(session, session.run))
        await validateImages(images, session.run);
      // Nothing else may take the next turn until this message is sent.
      beginInterrupt(session);
      const run = session.run;
      if (!session.chat || !run || !turnInProgress(session, run)) return { session };
      const cutMail = this.ports.conversations().mailInTurn(session);
      // Automatic work waits too; the send below resumes it, as any human send does.
      const updatesPaused = session.updatesPaused;
      session.updatesPaused = true;
      try {
        session.browserTurn = undefined;
        session.chat.cancelTurn(run.id);
        await session.browser?.cancel();
      } catch (cause) {
        session.interrupting = false;
        session.updatesPaused = updatesPaused;
        throw cause;
      }
      this.ports.changed();
      return { session, runId: run.id, updatesPaused, cutMail };
    });
    const { session } = started;
    let delivery: ImageDelivery | undefined;
    try {
      if (started.runId !== undefined) await this.settled(session, started.runId);
      await session.imageDelivery?.settled;
      delivery = await this.ports.exclusive(async () => {
        session.interrupting = false;
        const item = itemId === undefined ? undefined : claimQueued(session, itemId);
        const message = item ?? (request && contentOf(request));
        if (!message) throw new Error("The message is empty");
        let pending: ImageDelivery | undefined;
        try {
          pending = await this.dispatch(session, message, item?.queuedAt, started.cutMail);
        } catch (cause) {
          if (item) {
            failQueued(session, item, cause);
            this.ports.persistChatSoon(session);
          }
          throw cause;
        }
        session.updatesPaused = false;
        if (item) this.ports.persistChatSoon(session);
        else if (!pending) resumeAfterSend(session);
        return pending;
      });
    } catch (cause) {
      // Unlike Stop, a failed Send now leaves worker updates as they were before it.
      if (started.updatesPaused !== undefined) session.updatesPaused = started.updatesPaused;
      throw cause;
    } finally {
      session.interrupting = false;
      this.ports.conversations().scheduleUpdates();
      this.ports.changed();
    }
    await requireDelivery(delivery);
  }

  /** Holds the queue for Stop; schedule runs wait too, across restarts, until the person writes. */
  hold(session: ChatSession): void {
    holdQueue(session);
    session.schedules?.hold(true);
    this.ports.persistChatSoon(session);
  }

  /**
   * Whether the queue's head can be sent now. A restored chat has no live session; its head
   * continues the saved run, as a typed message would, and the rest follow turn by turn.
   */
  drainable(session: ChatSession): boolean {
    const run = session.chat?.runs()[0];
    return (
      session.queue.length > 0 &&
      !session.queueHeld &&
      !session.interrupting &&
      !session.revoked &&
      !session.rewinding &&
      !session.deliveryPending &&
      !session.mailDelivering &&
      session.checkpoints?.latest?.phase !== "undoing" &&
      !session.checkpoints?.pendingRewind &&
      !this.ports.closing() &&
      (session.restored
        ? !session.chat && !!session.run
        : run?.status === "idle" && !run.stopping && !run.modeChanging) &&
      this.ports.conversations().sessions.includes(session)
    );
  }

  /** Sends the queue's head between turns, one message per turn. */
  drain(session: ChatSession): void {
    if (session.queueDraining || !this.drainable(session)) return;
    session.queueDraining = true;
    void this.ports
      .exclusive(async () => {
        if (!this.drainable(session)) return;
        const head = session.queue[0];
        if (!head) return;
        const item = claimQueued(session, head.id);
        try {
          await this.dispatch(session, item, item.queuedAt);
        } catch (cause) {
          failQueued(session, item, cause);
          this.ports.persistChatSoon(session);
        }
      })
      .catch(() => {})
      .finally(() => {
        session.queueDraining = false;
        this.ports.changed();
      });
  }

  /**
   * Closes an answered card once its answer is delivered. An answer that is already recorded and
   * was refused goes back to the head of the queue as failed, so it is never lost.
   */
  private settleDecision(
    session: ChatSession,
    message: ChatMessage,
    scope: string,
    receipt: Promise<boolean> | undefined,
  ): void {
    const decision = message.decision;
    if (!decision) return;
    trackAnswer(
      session.workingState,
      decision,
      scope,
      receipt ?? Promise.resolve(true),
      () => {
        if (decision.reopens) return;
        keepUnsent(session, message);
        this.ports.persistChatSoon(session);
      },
      () => this.ports.changed(),
    );
  }

  private command(name: string): Command {
    const command = this.ports.command(name);
    if (!command) throw new Error(`Command $${name} no longer exists`);
    return command;
  }

  /** Resolves once the cancelled turn is over: idle again, ended, or replaced. */
  private settled(session: ChatSession, runId: string): Promise<void> {
    const chat = session.chat;
    if (!chat) return Promise.resolve();
    return turnSettled(
      chat,
      () => chat.runs().find((run) => run.id === runId),
      this.ports.interruptTimeoutMs,
      () => session.chat !== chat,
    );
  }

  /** Records the Undo checkpoint and task, then delivers the message. Call inside the action queue. */
  private async dispatch(
    session: ChatSession,
    message: ChatMessage,
    submittedAt = Date.now(),
    cutMail = false,
    button?: PromptSender,
  ): Promise<ImageDelivery | undefined> {
    const conversations = this.ports.conversations();
    let deliveredText: string | undefined;
    if (message.command !== undefined)
      deliveredText = expandCommand(this.command(message.command), message.text);
    const run = session.run;
    if (!run) throw new Error("No orchestration session is available");
    if (turnInProgress(session, run))
      throw new Error("Wait for the current turn to end before sending");
    if (message.images?.length) {
      await validateImages(
        message.images,
        session.restored || !ACTIVE_STATUSES.has(run.status) ? undefined : run,
      );
      deliveredText ??= message.text;
    }
    // The checkpoint records the history this request starts from. A restored chat
    // that was never opened has not loaded it yet, and recording that empty state would let
    // Undo of this one message wipe every earlier turn.
    await this.ports.ensureChatHistory(session);
    const checkpoints = await this.ports.chatCheckpoints(session);
    if (message.references?.length)
      deliveredText =
        (deliveredText ?? message.text) + (await this.ports.references(message.references, run.id));
    if (message.files?.length)
      deliveredText = (deliveredText ?? message.text) + attachedChatFiles(message.files);
    // The turn this message cut short carried an update: it counts as delivered, so say so.
    if (cutMail) deliveredText = `${deliveredText ?? message.text}\n\n${MAIL_CUT_SHORT_NOTE}`;
    const shownText = displayedChatText(
      message.text,
      message.files,
      message.references?.length,
      message.images,
    );
    const before = session.chatEvents.length;
    const checkpointId = await checkpoints.begin({
      runId: run.id,
      turn: run.turns + 1,
      text: message.text,
      references: message.references ?? [],
      files: message.files ?? [],
      ...(message.images?.length ? { images: message.images } : {}),
      before,
      taskCount: session.tasks.length,
      title: session.title ?? null,
      ...(session.title && session.titleSource ? { titleSource: session.titleSource } : {}),
      continuityKey: chatMemoryKey(session.chatDirectory ?? "", checkpoints.revision),
      workers: this.ports.checkpointWorkers(session),
    });
    const task = captureTask(shownText, run.turns + 1, this.ports.workspaceDir());
    const previous = session.taskId;
    const previousReview = session.reviewTask;
    session.tasks.push(task);
    session.taskId = task.id;
    session.deliveryPending = true;
    const rollback = async () => {
      session.tasks = session.tasks.filter((entry) => entry !== task);
      session.taskId = previous;
      session.reviewTask = previousReview;
      // Building the prompt marked these notes as heard. A refused turn never carried them.
      if (message.images?.length && session.campaign)
        for (const note of session.directNotes) if (note.turn === task.turn) delete note.turn;
      // Nothing reached the chat, so the request's checkpoint must not remain as an Undo target.
      if (message.images?.length || session.chatEvents.length === before)
        await checkpoints.abandon(checkpointId).catch((cause) => {
          // Shutdown must not report success while the unsent image is still the Undo target.
          if (this.ports.closing() && message.images?.length) throw cause;
        });
      // An image settlement saves the chat itself, even while the app is stopping.
      if (!session.imageDelivery) this.ports.persistChatSoon(session);
    };
    const finish = () => {
      session.deliveryPending = false;
      conversations.scheduleUpdates();
    };
    try {
      await this.ports.saveChat(session);
      // An answer given on a card is the person's turn, sent by Code60 on their behalf.
      const sender = message.decision ? decisionAnswerSender() : button;
      const args = [session, shownText, sender, deliveredText, task.id] as const;
      const recovering = session.restored || !ACTIVE_STATUSES.has(run.status);
      const recovery = recovering
        ? await this.ports.continueChat(...args, message.images)
        : undefined;
      const receipt = recovering
        ? recovery?.dispatched
        : conversations.send(...args, message.images);
      if (message.decision) this.settleDecision(session, message, checkpointId, receipt);
      if (message.images?.length) {
        if (!receipt) throw new Error("Could not start image delivery.");
        const chat = session.chat;
        return trackImage(
          session,
          receipt,
          (operation) => this.ports.settleImage(session, operation),
          async (accepted) => {
            if (session.chat !== chat) return;
            if (!accepted) {
              await recovery?.rollback();
              await rollback();
              return;
            }
            if (session.campaign)
              this.ports.imageReplied(
                session.campaign.id,
                message.text,
                new Date(submittedAt).toISOString(),
              );
            if (checkpoints.rewound) {
              await checkpoints.continued().catch(() => {
                session.chatError = "Images sent. The continuation could not be saved.";
              });
            }
          },
          () => {
            finish();
            this.ports.changed();
          },
        );
      }
    } catch (cause) {
      await rollback();
      throw cause;
    } finally {
      if (!session.imageDelivery) finish();
    }
  }
}
