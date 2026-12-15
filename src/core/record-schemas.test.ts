import { describe, expect, it } from "vitest";
import { runEventSchema, runRecordSchema } from "./record-schemas.js";

/** A run record as saved before `autoContinues` existed. */
const legacyRecord = {
  id: "r1",
  agent: "claude",
  status: "finished",
  firstPrompt: "fixture",
  turns: 2,
  base: null,
  branch: null,
  worktree: "/repo",
  ownerPid: 1,
  startedAt: "2026-01-01T00:00:00Z",
};
const turnEnd = { runId: "r1", at: "2026-01-01T00:00:01Z", type: "turnEnd", turn: 1 };

describe("limit stop record fields", () => {
  it("parses a record saved without autoContinues", () => {
    expect(runRecordSchema.parse(legacyRecord)).not.toHaveProperty("autoContinues");
  });

  it("keeps an autoContinues count and rejects a negative one", () => {
    expect(runRecordSchema.parse({ ...legacyRecord, autoContinues: 2 }).autoContinues).toBe(2);
    expect(runRecordSchema.safeParse({ ...legacyRecord, autoContinues: -1 }).success).toBe(false);
  });

  it("accepts a limited turn outcome", () => {
    const event = runEventSchema.parse({
      ...turnEnd,
      stopReason: "max_tokens",
      outcome: "limited",
    });
    expect(event).toMatchObject({ outcome: "limited" });
  });

  it("reads older turnEnd events unchanged", () => {
    // Before this change a max_tokens turn was saved as failed, and early events had no outcome.
    expect(
      runEventSchema.parse({ ...turnEnd, stopReason: "max_tokens", outcome: "failed" }),
    ).toMatchObject({ outcome: "failed" });
    expect(runEventSchema.parse({ ...turnEnd, stopReason: "end_turn" })).not.toHaveProperty(
      "outcome",
    );
  });
});
