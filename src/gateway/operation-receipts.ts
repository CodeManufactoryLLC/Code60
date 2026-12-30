interface Receipt {
  fingerprint: string;
  result: Promise<unknown>;
  settled: boolean;
}

/**
 * Request-ID receipts for browser operations and the per-session pending-operation limit.
 *
 * A request ID reused with identical arguments receives the original result instead of running
 * again; reused with different arguments it is refused. Receipts are memory-only, keyed by
 * `${owner}:${id}`, bounded, and dropped when their owner detaches or sessions reset.
 */
export class OperationReceipts {
  readonly #receipts = new Map<string, Receipt>();
  readonly #pending = new Map<string, number>();

  get pendingCount() {
    return [...this.#pending.values()].reduce((sum, n) => sum + n, 0);
  }

  constructor(
    private readonly limits: { readonly receipts: number; readonly perSession: number },
  ) {}

  /** The original result for a reused request ID, if this operation replays and one exists. */
  replay(key: string, fingerprint: string, replays: boolean): Promise<unknown> | undefined {
    const existing = replays ? this.#receipts.get(key) : undefined;
    if (!existing) return undefined;
    if (existing.fingerprint !== fingerprint)
      throw new Error("Request ID was reused with different arguments.");
    return existing.result;
  }

  /**
   * Runs a new operation for `session`: makes room in the receipt history, enforces the
   * per-session limit, and records a receipt when the operation replays.
   */
  start(
    key: string,
    fingerprint: string,
    session: string,
    replays: boolean,
    run: () => unknown,
  ): Promise<unknown> {
    if (!this.#makeRoom()) throw new Error("Request history is busy. Wait for pending operations.");
    if ((this.#pending.get(session) ?? 0) >= this.limits.perSession)
      throw new Error("Too many pending operations.");
    this.#pending.set(session, (this.#pending.get(session) ?? 0) + 1);
    const task = Promise.resolve()
      .then(run)
      .finally(() => {
        const remaining = (this.#pending.get(session) ?? 1) - 1;
        if (remaining > 0) this.#pending.set(session, remaining);
        else this.#pending.delete(session);
      });
    const receipt: Receipt = { fingerprint, result: task, settled: false };
    if (replays) this.#receipts.set(key, receipt);
    void task
      .finally(() => {
        receipt.settled = true;
      })
      .catch(() => {});
    void task.catch(() => {});
    return task;
  }

  /**
   * Settles a request whose response the browser lost, without ever running it. A known request
   * yields its original result. An unknown one is fenced with a receipt no request matches, so
   * the original cannot run later and the caller may treat it as never sent. Undefined means the
   * history is full of pending work and no answer is possible yet.
   */
  lookup(key: string): { result: Promise<unknown> } | { missing: true } | undefined {
    const existing = this.#receipts.get(key);
    if (existing) return { result: existing.result };
    if (!this.#makeRoom()) return undefined;
    const fenced = Promise.reject(new Error("Request was not received."));
    void fenced.catch(() => {});
    this.#receipts.set(key, { fingerprint: "", result: fenced, settled: true });
    return { missing: true };
  }

  #makeRoom(): boolean {
    if (this.#receipts.size < this.limits.receipts) return true;
    const disposable = [...this.#receipts].find(([, entry]) => entry.settled);
    if (!disposable) return false;
    this.#receipts.delete(disposable[0]);
    return true;
  }

  /** Drops every receipt of one page owner. */
  forgetOwner(owner: string): void {
    const prefix = `${owner}:`;
    for (const key of this.#receipts.keys()) if (key.startsWith(prefix)) this.#receipts.delete(key);
  }

  clear(): void {
    this.#receipts.clear();
  }
}
