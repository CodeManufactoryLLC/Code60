import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  MAX_QUEUED_MESSAGES,
  type OrchestrationChatResult,
  type QueuedMessage,
  queuedMessageSchema,
} from "../bridge/index.js";
import { ACTIVE_STATUSES, type RunView } from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";

/**
 * The generic part of message queues shared by project chats, Relay and worker replies: a FIFO of
 * human messages that waits for the running turn, hold flags, and the wait Send now uses after
 * cancelling a turn. Owners decide when to drain and how a message is actually sent.
 */
export interface MessageQueueState {
  queue: QueuedMessage[];
  /** Private until the provider settles. Still saved, never offered for a second dispatch. */
  sendingImage?: QueuedMessage | undefined;
  imageDelivery?: ImageDelivery | undefined;
  /** Set by Stop, a failed send or a restart: the queue waits for the user. */
  queueHeld: boolean;
  queueDraining: boolean;
  /** Send now is cancelling the turn; nothing else may take the next one. */
  interrupting: boolean;
}

/** A boxed receipt lets the action return it without making the action queue await it. */
export interface ImageDelivery {
  settled: Promise<boolean>;
  stopped?: boolean;
}

const imageFailure = "Could not send images. Check the provider and model and try again.";

export async function requireDelivery(delivery: ImageDelivery | undefined): Promise<undefined> {
  if (delivery && !(await delivery.settled)) throw new Error(imageFailure);
}

/** Only the caller waits for acceptance, outside the owner's serialized action. */
export async function completeChatAction(
  result: OrchestrationChatResult | ImageDelivery,
): Promise<OrchestrationChatResult> {
  return result && "settled" in result ? requireDelivery(result) : result;
}

export function trackImage(
  state: MessageQueueState,
  receipt: Promise<boolean>,
  serialize: (operation: () => Promise<void>) => Promise<void>,
  finish: (accepted: boolean) => Promise<void>,
  publish: () => void,
): ImageDelivery {
  const settled = receipt
    .catch(() => false)
    .then(async (accepted) => {
      await serialize(async () => {
        try {
          await finish(accepted);
        } finally {
          const item = state.sendingImage;
          if (accepted && !item && !state.imageDelivery?.stopped) resumeAfterSend(state);
          state.sendingImage = undefined;
          state.imageDelivery = undefined;
          if (item && !accepted) failQueued(state, item, new Error(imageFailure));
          publish();
        }
      });
      return accepted;
    });
  // Automatic draining has no action caller. A closing owner may reject serialization.
  void settled.catch(() => {});
  state.imageDelivery = { settled };
  return state.imageDelivery;
}

export function savedQueue(state: MessageQueueState): QueuedMessage[] {
  if (!state.sendingImage) return state.queue;
  // On restart the outcome is unknown. Only an explicit retry may resend these bytes.
  return [
    {
      ...state.sendingImage,
      state: "failed",
      error: "Delivery was interrupted. Check the conversation before retrying.",
    },
    ...state.queue,
  ];
}

export function claimQueued(state: MessageQueueState, id: string): QueuedMessage {
  const item = takeQueued(state, id);
  if (item.images?.length) state.sendingImage = item;
  return item;
}

export type QueuedContent = Pick<
  QueuedMessage,
  "text" | "command" | "references" | "files" | "images" | "page" | "decision"
>;

/**
 * How long Send now waits for a cancelled turn to return to idle. It covers the run's own cancel
 * grace and kill escalation (10 s and 5 s by default) with room to spare.
 */
const INTERRUPT_IDLE_TIMEOUT_MS = 30_000;

export const emptyQueue = (): MessageQueueState => ({
  queue: [],
  queueHeld: false,
  queueDraining: false,
  interrupting: false,
});

/** A turn is in progress (or about to start), so a new message must wait or interrupt it. */
export function busy(run: RunView | undefined): boolean {
  return !!run && run.status !== "idle" && ACTIVE_STATUSES.has(run.status);
}

/** Saved messages come back held: nothing is sent after a restart until the user says so. */
export function restoreQueue(state: MessageQueueState, saved: readonly QueuedMessage[] = []): void {
  state.queue = saved.map((item) => ({
    ...item,
    state: item.state === "failed" ? item.state : "held",
  }));
  state.queueHeld = state.queue.length > 0;
}

/** Holds the queue (Stop, a failed send, a restart) without losing a failed item's error. */
export function holdQueue(state: MessageQueueState): void {
  if (state.imageDelivery) state.imageDelivery.stopped = true;
  if (!state.queue.length) return;
  state.queueHeld = true;
  for (const item of state.queue) if (item.state === "waiting") item.state = "held";
}

/** Lets the queue send again; a failed head is retried. */
export function resumeQueue(state: MessageQueueState): void {
  state.queueHeld = false;
  for (const item of state.queue) {
    item.state = "waiting";
    delete item.error;
  }
}

/** Never replay a failed image when an unrelated follow-up or interrupt succeeds. */
export function resumeAfterSend(state: MessageQueueState): void {
  if (!state.queue.some((item) => item.state === "failed" && item.images?.length))
    resumeQueue(state);
}

export function enqueue(state: MessageQueueState, message: QueuedContent): QueuedMessage {
  if (state.queue.length + Number(!!state.sendingImage) >= MAX_QUEUED_MESSAGES)
    throw new Error(
      `At most ${MAX_QUEUED_MESSAGES} messages can wait in the queue. Remove one or wait for the current turn to end.`,
    );
  const item: QueuedMessage = {
    id: randomUUID(),
    ...contentOf(message),
    queuedAt: Date.now(),
    state: state.queueHeld ? "held" : "waiting",
  };
  state.queue.push(item);
  return item;
}

export function takeQueued(state: MessageQueueState, itemId: string): QueuedMessage {
  const index = state.queue.findIndex((item) => item.id === itemId);
  const item = state.queue[index];
  if (!item) throw new Error("This queued message is no longer in the queue");
  state.queue.splice(index, 1);
  if (!state.queue.length) state.queueHeld = false;
  return item;
}

/**
 * An answer whose decision is already recorded (a change made, a file approved) must reach the
 * agent, so the message that reports it stays in the queue until it is sent.
 */
export const queueLocked = (item: Pick<QueuedMessage, "decision">): boolean =>
  !!item.decision && !item.decision.reopens;

/**
 * Remove or Edit from the queue. An answer given on a card is never edited as text: one whose
 * card is still open is removed, which leaves the card to be answered again, and one that is
 * already recorded stays.
 */
export function withdrawQueued(
  state: MessageQueueState,
  itemId: string,
  mode: "remove" | "edit",
): QueuedMessage {
  const item = state.queue.find((entry) => entry.id === itemId);
  if (item && queueLocked(item))
    throw new Error("This answer is already recorded, so it stays in the queue until it is sent.");
  if (item?.decision && mode === "edit")
    throw new Error("Remove this answer from the queue, then answer again on its card.");
  return takeQueued(state, itemId);
}

export function requireQueued(state: MessageQueueState, itemId: string): void {
  if (!state.queue.some((item) => item.id === itemId))
    throw new Error("This queued message is no longer in the queue");
}

/** A message that could not be sent goes back to the head, marked failed, and holds the queue. */
export function failQueued(state: MessageQueueState, item: QueuedMessage, cause: unknown): void {
  if (state.sendingImage === item) state.sendingImage = undefined;
  state.queue.unshift({
    ...item,
    state: "failed",
    error: diagnosticMessage(cause).slice(0, 2000),
  });
  holdQueue(state);
}

/**
 * An answer that is already recorded was refused on its way: it goes back to the head as failed,
 * so the person can send it again and the agent still learns what they decided.
 */
export function keepUnsent(state: MessageQueueState, message: QueuedContent): void {
  const id = message.decision?.id;
  if (!id || state.queue.some((item) => item.decision?.id === id)) return;
  failQueued(
    state,
    { id: randomUUID(), ...contentOf(message), queuedAt: Date.now(), state: "failed" },
    new Error("The answer was not sent."),
  );
}

/** Clears what the person typed. Answers that are already recorded stay to be sent. */
export function clearQueue(state: MessageQueueState): void {
  state.queue = state.queue.filter(queueLocked);
  if (!state.queue.length) state.queueHeld = false;
}

/** Claims the interrupt slot; a second Send now while one runs is rejected. */
export function beginInterrupt(state: MessageQueueState): void {
  if (state.interrupting)
    throw new Error("Send now is already stopping the current turn. Wait for it to finish.");
  state.interrupting = true;
}

/**
 * The queue as views show it. Summary frames carry a bounded text preview and attached file names
 * (so the tray can count them) but never file text; Edit returns the full message.
 */
export function queueView(
  state: MessageQueueState | undefined,
  summary: boolean,
): { queued?: QueuedMessage[]; queueHeld?: boolean } {
  if (!state?.queue.length) return {};
  return {
    queued: state.queue.map((item) => {
      const { images, files, ...rest } = item;
      const metadata = images?.map(({ name, mimeType }) => ({ name, mimeType, data: "" }));
      return {
        ...structuredClone(rest),
        text: summary ? item.text.slice(0, 500) : item.text,
        ...(metadata ? { images: metadata } : {}),
        ...(files
          ? {
              files: summary
                ? files.map(({ name }) => ({ name, text: "" }))
                : structuredClone(files),
            }
          : {}),
      };
    }),
    queueHeld: state.queueHeld,
  };
}

export function contentOf(message: QueuedContent): QueuedContent {
  return {
    text: message.text,
    ...(message.command === undefined ? {} : { command: message.command }),
    ...(message.references?.length ? { references: message.references } : {}),
    ...(message.images?.length ? { images: message.images } : {}),
    ...(message.files?.length ? { files: message.files } : {}),
    ...(message.page ? { page: message.page } : {}),
    ...(message.decision ? { decision: message.decision } : {}),
  };
}

/**
 * Resolves once a cancelled turn is over: the run is idle again, has ended, or `gone` reports it
 * was replaced. Rejects after `limitMs` with an error that says the message was not sent.
 */
export function turnSettled(
  source: { onChange(listener: () => void): () => void },
  view: () => RunView | undefined,
  limitMs = INTERRUPT_IDLE_TIMEOUT_MS,
  gone: () => boolean = () => false,
): Promise<void> {
  const done = () => {
    const run = view();
    return (
      gone() ||
      !run ||
      !ACTIVE_STATUSES.has(run.status) ||
      (run.status === "idle" && !run.cancelling)
    );
  };
  if (done()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      dispose();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(
      () =>
        finish(
          new Error(
            `The current turn did not stop within ${Math.round(limitMs / 1000)} seconds. Your message was not sent; stop the chat and try again.`,
          ),
        ),
      limitMs,
    );
    const dispose = source.onChange(() => {
      if (done()) finish();
    });
    if (done()) finish();
  });
}

const MAX_SAVED_QUEUES = 1_000;
/** Twenty messages of up to a million characters, with attachments, for a few queues at once. */
export const MAX_QUEUE_FILE_BYTES = 64 * 1_048_576;

const savedQueuesSchema = z.strictObject({
  format: z.literal([1, 2, 3]),
  queues: z
    .record(z.string().min(1).max(128), z.array(queuedMessageSchema).max(MAX_QUEUED_MESSAGES))
    .refine((queues) => Object.keys(queues).length <= MAX_SAVED_QUEUES, "Too many saved queues"),
});

/**
 * A private file of unsent messages by owner key (worker run ID, or Relay's conversation). Writes
 * are serialized and compare against the last value read or written, so an outside change is
 * reported instead of overwritten. Missing files read as empty.
 */
export class QueueFile {
  private previous: unknown;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(
    readonly path: string,
    private readonly io: {
      read(path: string): Promise<unknown>;
      write(path: string, value: unknown, previous: unknown): Promise<void>;
    },
  ) {}

  async load(): Promise<Map<string, QueuedMessage[]>> {
    let raw: unknown;
    try {
      raw = await this.io.read(this.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw error;
    }
    const saved = savedQueuesSchema.parse(raw);
    this.previous = raw;
    return new Map(Object.entries(saved.queues));
  }

  /** Saves every non-empty queue; resolves once this write (and earlier ones) finished. */
  save(queues: ReadonlyMap<string, MessageQueueState>): Promise<void> {
    const next = {
      // The lowest format that holds the queues: 3 with an answer to a card, 2 with images.
      format: [...queues.values()].some((state) => savedQueue(state).some((item) => item.decision))
        ? 3
        : [...queues.values()].some((state) =>
              savedQueue(state).some((item) => item.images?.length),
            )
          ? 2
          : 1,
      queues: Object.fromEntries(
        [...queues]
          .filter(([, state]) => savedQueue(state).length)
          .slice(-MAX_SAVED_QUEUES)
          .map(([key, state]) => [key, structuredClone(savedQueue(state))]),
      ),
    };
    const write = this.tail.then(async () => {
      if (this.previous === undefined && !Object.keys(next.queues).length) return;
      await this.io.write(this.path, next, this.previous);
      this.previous = next;
    });
    this.tail = write.catch(() => {});
    return write;
  }

  /** Resolves once every save started so far has finished, whether or not it failed. */
  settled(): Promise<void> {
    return this.tail.then(() => {});
  }
}
