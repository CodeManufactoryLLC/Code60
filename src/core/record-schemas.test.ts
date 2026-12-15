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

  it("parses a sessionState event with and without session info", () => {
    const event = { runId: "run-1", seq: 1, at, type: "sessionState" };
    for (const state of [saved, { ...saved, info }, { ...saved, info: null }]) {
      const parsed = runEventSchema.safeParse({ ...event, state });
      expect(parsed.error).toBeUndefined();
    }
  });
});
