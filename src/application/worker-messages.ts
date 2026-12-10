import type { Action, ChatDelivery, ChatQueueEditResult, QueuedMessage } from "../bridge/index.js";
import type { Orchestrator, RunView } from "../core/index.js";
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

export interface WorkerMessagesPorts {
  /** Every worker's queue, by run ID, for the owner (one project, or Relay). */
  queues(): Map<string, MessageQueueState>;
  /** Serializes with the owner's other control actions for this worker. */
  exclusive<T>(runId: string, operation: () => Promise<T>): Promise<T>;
  /** The live orchestrator controlling this worker, if any. */
  orchestrator(runId: string): Orchestrator | undefined;
  /** Sends a human reply through the owner's checks. Called inside `exclusive`. */
  send(runId: string, text: string): Promise<void>;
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
 */
export class WorkerMessages {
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
  async reply(runId: string, text: string, delivery?: ChatDelivery): Promise<void> {
    if (delivery === "interrupt") return this.interrupt(runId, undefined, text);
    await this.ports.exclusive(runId, async () => {
      const state = this.state(runId);
      if (busy(this.view(runId))) {
        enqueue(state, { text });
        return;
      }
      await this.ports.send(runId, text);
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

  /** Sends the head of the worker's queue when its turn ended. */
  drain(runId: string): void {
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
