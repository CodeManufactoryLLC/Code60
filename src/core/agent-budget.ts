import type { Clock } from "./kernel/index.js";

export type BudgetRole = "worker" | "verifier" | "coordinator" | "owner" | "delegate" | "reviewer";
export type Spending = Partial<Record<BudgetRole, number>>;

/** One clock edge settles every active turn, including overlapping turns of the same role.
 * Only cumulative milliseconds are saved. Reopening a run never bills the intervening time. */
export class AgentBudget {
  private readonly turns = new Map<AbortController, BudgetRole>();
  private since = 0;
  private timer: unknown;
  constructor(
    private readonly clock: Clock,
    readonly spent: Spending,
    private readonly allowance: () => number,
    private readonly checkpoint: () => void,
    private readonly exhausted: () => void,
  ) {}

  get used(): number {
    return Object.values(this.spent).reduce((a, b) => a + b, 0);
  }

  sample(): void {
    if (this.turns.size) this.settle();
  }

  private settle(): void {
    const now = this.clock.now().getTime();
    const duration = Math.max(0, now - this.since);
    this.since = now;
    let left = Math.max(0, this.allowance() - this.used);
    let count = this.turns.size;
    for (const role of this.turns.values()) {
      const share = Math.min(duration, Math.floor(left / count--));
      this.spent[role] = (this.spent[role] ?? 0) + share;
      left -= share;
    }
  }

  private arm(): void {
    this.clock.clearTimeout(this.timer);
    if (!this.turns.size) return;
    const left = this.allowance() - this.used;
    if (left <= 0) {
      this.stop();
      this.exhausted();
      return;
    }
    this.timer = this.clock.setTimeout(
      () => {
        this.settle();
        this.arm();
        this.checkpoint();
      },
      Math.min(1000, Math.ceil(left / this.turns.size)),
    );
  }

  start(role: BudgetRole) {
    this.settle();
    const control = new AbortController();
    this.turns.set(control, role);
    this.arm();
    return {
      signal: control.signal,
      finish: () => {
        if (!this.turns.has(control)) return;
        this.settle();
        if (this.used >= this.allowance()) this.arm();
        else {
          this.turns.delete(control);
          this.arm();
        }
        this.checkpoint();
      },
    };
  }

  stop(keepOwner = false): void {
    this.settle();
    this.clock.clearTimeout(this.timer);
    for (const [turn, role] of [...this.turns]) {
      if (keepOwner && role === "owner") continue;
      this.turns.delete(turn);
      turn.abort(new Error("Factory agent time stopped."));
    }
    if (this.turns.size) this.arm();
  }
}
