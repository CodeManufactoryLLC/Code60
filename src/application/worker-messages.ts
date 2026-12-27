import type { Action, ChatDelivery, ChatQueueEditResult, QueuedMessage } from "../bridge/index.js";
import {
  ACTIVE_STATUSES,
  type Orchestrator,
  type PromptSender,
  type RunEvent,
  type RunView,
} from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";
import type { MailReceiver } from "./mailbox.js";
import {
  beginInterrupt,
  busy,
  clearQueue,
  emptyQueue,
  enqueue,
  failQueued,
  holdQueue,
  type MessageQueueState,
  requireQueued,
  resumeQueue,
  takeQueued,
  turnSettled,
} from "./message-queue.js";

type QueueAction = Extract<
  Action,
  { type: "remove-queued" | "edit-queued" | "send-queued-now" | "clear-queue" | "resume-queue" }
>;

/** What a delivery of mail resolves to: whether its turn started, and how that turn ended. */
export type MailTurn = Awaited<ReturnType<MailReceiver["deliver"]>>;
type MailTurnEnd = Awaited<MailTurn["ended"]>;

/** What the mailbox wiring is told about an owner's workers. */
export interface WorkerMailHooks {
  /** The worker's turn ended and it is idle: its mailbox is looked at again. */
  turnEnded?(runId: string): void;
  /** The worker finished for good: its mailbox is closed and its waiting mail passed on. */
  finished?(runId: string): void;
}

/** One batch of a worker's mail, from the moment it is taken until its turn is over. */
interface WorkerMail {
  text: string;
  sender: PromptSender;
  /** Waiting for the worker's free turn, being sent, or carried by a running turn. */
  phase: "waiting" | "sending" | "running";
  /** The turn's end, when it came before the send returned. */
  outcome?: MailTurnEnd | undefined;
  accept(accepted: boolean): void;
  end(outcome: MailTurnEnd): void;
}

const WORKER_FINISHED = "The worker finished";
const WORKER_NOT_FREE = "The worker is not free";

/** A run that ended for good. A paused one may be resumed, so it only holds its mail. */
const finished = (run: RunView | undefined): boolean =>
  !run || (!ACTIVE_STATUSES.has(run.status) && run.status !== "paused");

export interface WorkerMessagesPorts {
  /** Every worker's queue, by run ID, for the owner (one project, or Relay). */
  queues(): Map<string, MessageQueueState>;
  /** Serializes with the owner's other control actions for this worker. */
  exclusive<T>(runId: string, operation: () => Promise<T>): Promise<T>;
  /** The live orchestrator controlling this worker, if any. */
  orchestrator(runId: string): Orchestrator | undefined;
  /**
   * Sends a human reply through the owner's checks. Called inside `exclusive`. `button` is the
   * sender of words Code60 wrote for a button the person pressed.
   */
  send(runId: string, text: string, button?: PromptSender): Promise<void>;
  /**
   * Sends a batch of mail as one automatic turn from `sender`, through the owner's checks. Called
   * inside `exclusive`. An owner without it takes no mail for its workers.
   */
  sendMail?(runId: string, text: string, sender: PromptSender): Promise<void>;
  /** The mailbox wiring's hooks, once attached. */
  mail?(): WorkerMailHooks | undefined;
  /** Saves the owner's queues; failures are the owner's to report. */
  save(): void;
  changed(): void;
  closing(): boolean;
  interruptTimeoutMs?: number;
}

/**
 * Human replies to worker runs (project workers and Relay workers): a reply sent while the worker's
 * turn runs waits in its queue and is sent when the worker is idle again, one per turn. Send now
 * cancels the turn first. Worker replies create no Undo checkpoint, as before. Only human actions
 * use this; the orchestrator's code60_send_agent still requires an idle worker and never queues.
 *
 * A worker's mail (its `worker:<runId>` mailbox) goes the same way, ahead of the human queue: one
 * batch per free turn, never into a running turn. Mail is kept by the mailbox, not here.
 */
export class WorkerMessages {
  /** The batch of mail each worker has taken and not yet finished a turn with. */
  private readonly mail = new Map<string, WorkerMail>();

  constructor(private readonly ports: WorkerMessagesPorts) {}

  private view(runId: string): RunView | undefined {
    return this.ports
      .orchestrator(runId)
      ?.runs()
      .find((run) => run.id === runId);
  }

  private state(runId: string): MessageQueueState {
    const queues = this.ports.queues();
    let state = queues.get(runId);
    if (!state) {
      state = emptyQueue();
      queues.set(runId, state);
    }
    return state;
  }

  private settle(runId: string): void {
    const state = this.ports.queues().get(runId);
    if (state && !state.queue.length && !state.interrupting && !state.queueDraining)
      this.ports.queues().delete(runId);
    this.ports.save();
    this.ports.changed();
  }

  /** A human reply: queued while the worker's turn runs, unless it is Send now. */
  async reply(
    runId: string,
    text: string,
    delivery?: ChatDelivery,
    button?: PromptSender,
  ): Promise<void> {
    if (delivery === "interrupt") return this.interrupt(runId, undefined, text);
    await this.ports.exclusive(runId, async () => {
      const state = this.state(runId);
      if (busy(this.view(runId))) {
        enqueue(state, { text });
        return;
      }
      await this.ports.send(runId, text, button);
      resumeQueue(state);
    });
    this.settle(runId);
  }

  async queueAction(request: QueueAction): Promise<ChatQueueEditResult | undefined> {
    if (request.type === "send-queued-now") {
      await this.interrupt(request.id, request.itemId);
      return undefined;
    }
    const result = await this.ports.exclusive(request.id, async () => {
      const state = this.state(request.id);
      if (!("itemId" in request)) {
        if (request.type === "clear-queue") clearQueue(state);
        else resumeQueue(state);
        return undefined;
      }
      const item = takeQueued(state, request.itemId);
      return request.type === "edit-queued" ? { type: "queue-edited" as const, item } : undefined;
    });
    this.settle(request.id);
    this.drain(request.id);
    return result;
  }

  /** Stop and cancel hold the worker's queue until the user resumes it. */
  hold(runId: string): void {
    const state = this.ports.queues().get(runId);
    if (!state?.queue.length) return;
    holdQueue(state);
    this.ports.save();
  }

  /** Send now: cancel the worker's turn, wait for it to stop, then send. */
  async interrupt(runId: string, itemId?: string, text?: string): Promise<void> {
    const started = await this.ports.exclusive(runId, async () => {
      const state = this.state(runId);
      if (itemId !== undefined) requireQueued(state, itemId);
      beginInterrupt(state);
      const orchestrator = this.ports.orchestrator(runId);
      if (orchestrator && busy(this.view(runId))) {
        orchestrator.cancelTurn(runId);
        return { state, orchestrator };
      }
      return { state };
    });
    const { state } = started;
    try {
      if (started.orchestrator)
        await turnSettled(
          started.orchestrator,
          () => this.view(runId),
          this.ports.interruptTimeoutMs,
          () => this.ports.orchestrator(runId) !== started.orchestrator,
        );
      await this.ports.exclusive(runId, async () => {
        state.interrupting = false;
        const item = itemId === undefined ? undefined : takeQueued(state, itemId);
        const message = item?.text ?? text;
        if (message === undefined) throw new Error("The message is empty");
        try {
          await this.ports.send(runId, message);
        } catch (cause) {
          if (item) failQueued(state, item, cause);
          throw cause;
        }
        if (!item) resumeQueue(state);
      });
    } finally {
      state.interrupting = false;
      this.settle(runId);
      this.drain(runId);
    }
  }

  private drainable(runId: string, state: MessageQueueState | undefined): boolean {
    const run = this.view(runId);
    return (
      !!state?.queue.length &&
      !state.queueHeld &&
      !state.interrupting &&
      !this.ports.closing() &&
      run?.status === "idle" &&
      !run.stopping &&
      !run.modeChanging
    );
  }

  /**
   * Where a worker stands for its mailbox: `gone` once its run ended for good, `unreachable` while
   * the person's Stop holds its queue, `busy` in a turn (the mail waits, nothing is interrupted).
   */
  mailState(runId: string): "free" | "busy" | "gone" | { unreachable: string } {
    const run = this.view(runId);
    if (finished(run)) return "gone";
    const state = this.ports.queues().get(runId);
    if (state?.queueHeld)
      return { unreachable: "The person stopped this worker; its messages are held" };
    return this.ports.sendMail &&
      !this.ports.closing() &&
      !this.mail.has(runId) &&
      !state?.interrupting &&
      run?.status === "idle" &&
      !run.stopping &&
      !run.modeChanging
      ? "free"
      : "busy";
  }

  /**
   * Takes one batch of mail for the worker's next free turn, ahead of its human queue. `accepted`
   * is false when the turn could not start; `ended` settles when the turn carrying it is over.
   */
  deliverMail(runId: string, text: string, sender: PromptSender): Promise<MailTurn> {
    if (this.mailState(runId) !== "free")
      return Promise.resolve({
        accepted: false,
        ended: Promise.resolve({ failed: WORKER_NOT_FREE }),
      });
    return new Promise((accept) => {
      let end: (outcome: MailTurnEnd) => void = () => {};
      const ended = new Promise<MailTurnEnd>((resolve) => {
        end = resolve;
      });
      this.mail.set(runId, {
        text,
        sender,
        phase: "waiting",
        accept: (accepted) => accept({ accepted, ended }),
        end,
      });
      this.drain(runId);
    });
  }

  /**
   * Every event of a worker's run, from its owner: a turn's end settles the mail it carried, an
   * idle worker gets its waiting mail and then its queue, and a finished one closes its mailbox.
   */
  event(runId: string, event: RunEvent): void {
    if (event.type === "turnEnd")
      this.mailOver(runId, event.stopReason === "cancelled" ? "interrupted" : "ended");
    if (event.type !== "status") return;
    if (event.status === "idle") {
      const hooks = this.ports.mail?.();
      hooks?.turnEnded?.(runId);
      // The mailbox answers in a later microtask. A waiting human message is sent one task later,
      // so mail that waits for this free turn is taken first and goes ahead of it.
      if (hooks?.turnEnded && this.ports.queues().get(runId)?.queue.length)
        setTimeout(() => this.drain(runId), 0);
      else this.drain(runId);
    } else if (!ACTIVE_STATUSES.has(event.status) && event.status !== "paused") {
      this.refuseMail(runId, WORKER_FINISHED);
      this.ports.mail?.()?.finished?.(runId);
    }
  }

  /** The turn that carried the worker's mail is over. */
  private mailOver(runId: string, outcome: MailTurnEnd): void {
    const mail = this.mail.get(runId);
    if (!mail || mail.phase === "waiting") return;
    if (mail.phase === "sending") {
      mail.outcome ??= outcome;
      return;
    }
    this.mail.delete(runId);
    mail.end(outcome);
  }

  /** Gives the worker's batch back to its mailbox: it was not delivered. */
  private refuseMail(runId: string, reason: string): void {
    const mail = this.mail.get(runId);
    if (!mail) return;
    this.mail.delete(runId);
    if (mail.phase !== "running") mail.accept(false);
    mail.end({ failed: reason });
  }

  private mailReady(runId: string): WorkerMail | undefined {
    const mail = this.mail.get(runId);
    const run = this.view(runId);
    return mail?.phase === "waiting" &&
      !this.ports.closing() &&
      !this.ports.queues().get(runId)?.interrupting &&
      run?.status === "idle" &&
      !run.stopping &&
      !run.modeChanging
      ? mail
      : undefined;
  }

  /** Starts the turn that carries the worker's waiting mail. */
  private drainMail(runId: string, mail: WorkerMail): void {
    mail.phase = "sending";
    void this.ports
      .exclusive(runId, async () => {
        if (this.mail.get(runId) !== mail) return;
        const send = this.ports.sendMail;
        if (!send || this.view(runId)?.status !== "idle") throw new Error(WORKER_NOT_FREE);
        await send(runId, mail.text, mail.sender);
      })
      .then(
        () => {
          if (this.mail.get(runId) !== mail) return;
          mail.phase = "running";
          mail.accept(true);
          if (mail.outcome) this.mailOver(runId, mail.outcome);
        },
        (cause: unknown) => {
          if (this.mail.get(runId) !== mail) return;
          // Someone else (the orchestrator) took the turn first: the mail goes when it ends.
          if (busy(this.view(runId))) {
            mail.phase = "waiting";
            mail.outcome = undefined;
          } else this.refuseMail(runId, diagnosticMessage(cause));
        },
      )
      .finally(() => this.ports.changed());
  }

  /** Sends the worker's waiting mail, or else the head of its queue, when its turn ended. */
  drain(runId: string): void {
    const mail = this.mailReady(runId);
    if (mail) {
      this.drainMail(runId, mail);
      return;
    }
    const state = this.ports.queues().get(runId);
    if (!state || state.queueDraining || !this.drainable(runId, state)) return;
    state.queueDraining = true;
    void this.ports
      .exclusive(runId, async () => {
        if (!this.drainable(runId, state)) return;
        const item = state.queue.shift() as QueuedMessage;
        try {
          await this.ports.send(runId, item.text);
        } catch (cause) {
          // Someone else (the orchestrator) took the turn first: try again when it ends.
          if (busy(this.view(runId))) state.queue.unshift(item);
          else failQueued(state, item, cause);
        }
      })
      .catch(() => {})
      .finally(() => {
        state.queueDraining = false;
        this.settle(runId);
      });
  }
}
