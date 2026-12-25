import type { RunEvent } from "../core/index.js";

/** Turn outcomes that mean the turn failed, as opposed to finishing or being stopped by the person. */
const FAILED = new Set<string>(["failed", "timed_out"]);

/** Run states that close the turn in progress. */
const ENDED = new Set<string>(["idle", "finished"]);

/** Constant-space presentation summary. Live and saved event order is per turn. */
export class ConversationReplies {
  private turn = 1;
  private count = 0;
  private lastTurn = 0;
  /** The last turn that ended with a reply in it; a reply still streaming has not finished. */
  private finishedTurn = 0;
  /** The last turn that failed or timed out. */
  private failedTurn = 0;

  event(event: RunEvent): void {
    if (event.type === "prompt") this.turn = event.turn;
    else if (event.type === "status") {
      if (event.turn !== undefined) this.turn = event.turn;
      if (FAILED.has(event.status)) this.failedTurn = this.turn;
      // Idle or finished closes the turn, for records that have no turnEnd for it.
      else if (ENDED.has(event.status) && this.lastTurn === this.turn) this.finish(this.turn);
    } else if (event.type === "turnEnd") {
      if (event.outcome !== undefined && FAILED.has(event.outcome)) this.failedTurn = event.turn;
      else if (this.lastTurn === event.turn) this.finish(event.turn);
      this.turn = event.turn + 1;
    } else if (event.type === "message" && event.text.trim() && this.turn > this.lastTurn) {
      this.count++;
      this.lastTurn = this.turn;
    }
  }

  private finish(turn: number) {
    if (turn > this.finishedTurn) this.finishedTurn = turn;
  }

  reset(events: readonly RunEvent[] = []): void {
    this.turn = 1;
    this.count = 0;
    this.lastTurn = 0;
    this.finishedTurn = 0;
    this.failedTurn = 0;
    for (const event of events) this.event(event);
  }

  snapshot(): { count: number; lastTurn: number; finishedTurn?: number; failedTurn?: number } {
    return {
      count: this.count,
      lastTurn: this.lastTurn,
      ...(this.finishedTurn ? { finishedTurn: this.finishedTurn } : {}),
      ...(this.failedTurn ? { failedTurn: this.failedTurn } : {}),
    };
  }
}
