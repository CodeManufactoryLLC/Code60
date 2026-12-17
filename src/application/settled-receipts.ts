const DEFAULT_EXPIRY_MS = 300_000;

interface Receipt<T> {
  fingerprint: string;
  result: Promise<T>;
  /** Set once the result settles; the receipt is dropped at this time. */
  expiresAt?: number;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Request receipts keyed by request id. A repeat of a request gets the first result while that
 * request is in flight or within `expiryMs` of settling; after that the receipt is dropped, so
 * finished requests never count toward `limit`.
 */
export class SettledReceipts<T> {
  private readonly receipts = new Map<string, Receipt<T>>();
  private readonly limit: number;
  private readonly expiryMs: number;
  private readonly limitMessage: string;
  private readonly now: () => number;

  constructor(options: {
    limit: number;
    expiryMs?: number;
    limitMessage: string;
    now?: () => number;
  }) {
    this.limit = options.limit;
    this.expiryMs = options.expiryMs ?? DEFAULT_EXPIRY_MS;
    this.limitMessage = options.limitMessage;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Returns the live receipt's result for a matching fingerprint, throws on a conflicting one,
   * else starts `run` and records it. Refusals arrive as a rejected promise, never a sync throw.
   */
  run(
    id: string,
    fingerprint: string,
    start: () => Promise<T>,
    conflictMessage: string,
  ): Promise<T> {
    try {
      return this.runOrThrow(id, fingerprint, start, conflictMessage);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /**
   * Like `run`, but a conflicting fingerprint and a full map are thrown synchronously, for callers
   * whose contract is a sync throw. A sync throw from `start` is still recorded as a rejection.
   */
  runOrThrow(
    id: string,
    fingerprint: string,
    start: () => Promise<T>,
    conflictMessage: string,
  ): Promise<T> {
    this.sweep();
    const prior = this.receipts.get(id);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error(conflictMessage);
      return prior.result;
    }
    if (this.receipts.size >= this.limit) throw new Error(this.limitMessage);
    let result: Promise<T>;
    try {
      result = start();
    } catch (error) {
      result = Promise.reject(error);
    }
    const receipt: Receipt<T> = { fingerprint, result };
    this.receipts.set(id, receipt);
    const settle = () => this.settled(id, receipt);
    result.then(settle, settle);
    return result;
  }

  /** Drops one receipt now, in flight or settled, so its id starts fresh on the next `run`. */
  delete(id: string): void {
    clearTimeout(this.receipts.get(id)?.timer);
    this.receipts.delete(id);
  }

  /** Drops every receipt and cancels its timer, for shutdown and reset paths. */
  clear(): void {
    for (const receipt of this.receipts.values()) clearTimeout(receipt.timer);
    this.receipts.clear();
  }

  private settled(id: string, receipt: Receipt<T>): void {
    if (this.receipts.get(id) !== receipt) return; // Cleared while in flight.
    receipt.expiresAt = this.now() + this.expiryMs;
    receipt.timer = setTimeout(() => {
      if (this.receipts.get(id) === receipt) this.receipts.delete(id);
    }, this.expiryMs);
    receipt.timer.unref();
  }

  /** The timer follows the real clock; this follows `now`, so an injected clock expires too. */
  private sweep(): void {
    const now = this.now();
    for (const [id, receipt] of this.receipts) {
      if (receipt.expiresAt === undefined || receipt.expiresAt > now) continue;
      clearTimeout(receipt.timer);
      this.receipts.delete(id);
    }
  }
}
