import { describe, expect, it } from "vitest";
import { runEventSchema, runRecordSchema } from "./record-schemas.js";

const at = "2026-11-07T12:00:00.000Z";
const record = {
  id: "run-1",
  agent: "claude",
  status: "idle",
  firstPrompt: "hello",
  turns: 1,
  base: null,
  branch: null,
  worktree: "/tmp/project",
  ownerPid: 1,
  startedAt: at,
};
/** The session state as it was saved before session info was kept. */
const saved = { model: null, usage: null, modes: null };
const info = { title: "Fix login", updatedAt: null, reportedAt: at };

describe("run record schemas and session info", () => {
  it("still parses a run record saved without session info", () => {
    const parsed = runRecordSchema.safeParse({ ...record, sessionState: saved });
    expect(parsed.error).toBeUndefined();
    expect(parsed.data?.sessionState).toEqual(saved);
  });

  it("keeps session info in a run record", () => {
    const parsed = runRecordSchema.parse({ ...record, sessionState: { ...saved, info } });
    expect(parsed.sessionState?.info).toEqual(info);
  });

  it("keeps a worker's owner address and reads a record saved without one (REQ-1.4, REQ-2.3)", () => {
    expect(runRecordSchema.parse({ ...record, owner: "relay" }).ownerAddress).toBeUndefined();
    const owned = runRecordSchema.parse({
      ...record,
      owner: "relay",
      ownerAddress: "assistant:a1",
    });
    expect(owned.ownerAddress).toBe("assistant:a1");
    expect(runRecordSchema.safeParse({ ...record, ownerAddress: "person" }).success).toBe(false);
  });

  it("parses a sessionState event with and without session info", () => {
    const event = { runId: "run-1", seq: 1, at, type: "sessionState" };
    for (const state of [saved, { ...saved, info }, { ...saved, info: null }]) {
      const parsed = runEventSchema.safeParse({ ...event, state });
      expect(parsed.error).toBeUndefined();
    }
  });
});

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

  it("keeps a prompt's envelope and drops one it cannot read", () => {
    const prompt = { runId: "run-1", at, type: "prompt", turn: 1, text: "hello" };
    const message = {
      v: 1,
      id: "m1",
      channel: "request",
      intent: "instruct",
      from: { kind: "person" },
      to: { kind: "agent", role: "chat", id: "run-1" },
      trace: { traceId: "run-1", runId: "run-1" },
      parts: [
        { kind: "instruction", author: { kind: "person" }, authority: "may-instruct", chars: 5 },
      ],
      delivered: { sha256: "b".repeat(64), chars: 5 },
    };
    expect(runEventSchema.parse({ ...prompt, message })).toMatchObject({ message });
    // A newer envelope version must not make the prompt, or the run's history, unreadable.
    const newer = runEventSchema.parse({ ...prompt, message: { ...message, v: 2 } });
    expect(newer).toMatchObject({ text: "hello" });
    expect((newer as { message?: unknown }).message).toBeUndefined();
    expect(runEventSchema.parse(prompt)).not.toHaveProperty("origin");
  });

  it("keeps who wrote a dispatched worker's first prompt", () => {
    const firstPromptSender = {
      from: { kind: "agent", role: "relay" },
      onBehalfOf: { kind: "person" },
    };
    expect(runRecordSchema.parse({ ...record, firstPromptSender }).firstPromptSender).toEqual(
      firstPromptSender,
    );
    expect(
      runRecordSchema.safeParse({ ...record, firstPromptSender: { from: { kind: "robot" } } })
        .success,
    ).toBe(false);
  });
});
