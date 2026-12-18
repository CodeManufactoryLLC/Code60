import { describe, expect, it } from "vitest";
import type { RunEvent } from "../core/index.js";
import { attentionOrder, describeAttention, sessionAttention } from "./session-presentation.js";

const T0 = Date.parse("2026-12-17T10:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const status = (minutes: number, value: "running" | "waiting"): RunEvent => ({
  runId: "r",
  at: at(minutes),
  type: "status",
  status: value,
});
const message = (minutes: number): RunEvent => ({
  runId: "r",
  at: at(minutes),
  type: "message",
  text: "working",
});
const now = (minutes: number) => T0 + minutes * 60_000;

describe("sessionAttention", () => {
  it("calls a run quiet only after 10 minutes without an event in its turn", () => {
    const events = [status(0, "running"), message(2)];
    expect(sessionAttention("running", events, now(11))).toBeUndefined();
    expect(sessionAttention("running", events, now(12))).toEqual({ kind: "quiet", minutes: 10 });
    expect(sessionAttention("running", undefined, now(60))).toBeUndefined();
    expect(sessionAttention("idle", events, now(60))).toBeUndefined();
  });

  it("counts a permission wait from when the run started waiting", () => {
    const events = [status(0, "running"), message(1), status(3, "waiting"), message(4)];
    expect(sessionAttention("waiting", events, now(9))).toEqual({ kind: "needs-you", minutes: 6 });
    expect(sessionAttention("waiting", [], now(9))).toEqual({ kind: "needs-you" });
    // A wait that ended and began again counts from the latest start.
    const again = [...events, status(5, "running"), status(7, "waiting")];
    expect(sessionAttention("waiting", again, now(9))).toEqual({ kind: "needs-you", minutes: 2 });
  });

  it("labels and orders runs: needs you, then quiet, then the rest, newest first", () => {
    expect(describeAttention(undefined)).toBe("");
    expect(describeAttention({ kind: "quiet", minutes: 14 })).toBe("Quiet for 14 min");
    expect(describeAttention({ kind: "needs-you", minutes: 6 })).toBe("Needs you, 6 min");
    expect(describeAttention({ kind: "needs-you" })).toBe("Needs you");
    const rows = [
      { id: "old-quiet", order: attentionOrder({ kind: "quiet", minutes: 20 }, at(0)) },
      { id: "new-plain", order: attentionOrder(undefined, at(50)) },
      { id: "old-needs", order: attentionOrder({ kind: "needs-you" }, at(1)) },
      { id: "new-quiet", order: attentionOrder({ kind: "quiet", minutes: 12 }, at(30)) },
      { id: "bad-date", order: attentionOrder(undefined, "not a date") },
    ];
    expect(rows.toSorted((a, b) => b.order - a.order).map(({ id }) => id)).toEqual([
      "old-needs",
      "new-quiet",
      "old-quiet",
      "new-plain",
      "bad-date",
    ]);
  });
});
