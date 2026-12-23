/**
 * Holds shown system notifications so their click still arrives after garbage collection.
 *
 * A notification is released when it is clicked or closed, but Electron does not promise a
 * `close` event for every notification: on macOS one moved to Notification Center may never
 * report it. The holder therefore keeps only the newest `limit` notifications and lets the
 * oldest go, so an unanswered pile of alerts cannot grow the shell's memory without end (#685).
 */
export class HeldNotifications<T> {
  readonly #held = new Set<T>();
  readonly #limit: number;

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("The limit must be at least 1.");
    this.#limit = limit;
  }

  /** How many notifications are held now. */
  get size(): number {
    return this.#held.size;
  }

  /** Holds `item`, releasing the oldest held ones over the limit; returns its release. */
  hold(item: T): () => void {
    this.#held.delete(item);
    this.#held.add(item);
    for (const oldest of this.#held) {
      if (this.#held.size <= this.#limit) break;
      this.#held.delete(oldest);
    }
    return () => {
      this.#held.delete(item);
    };
  }

  /** Whether `item` is still held. */
  has(item: T): boolean {
    return this.#held.has(item);
  }
}
