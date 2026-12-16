import { describe, expect, it } from "vitest";
import type { AgentUpdate } from "../agents/index.js";
import type { ScriptCallReport } from "./kernel/index.js";
import { ScriptCalls } from "./script-calls.js";

const execute = (
  toolCallId: string,
  status: string,
  codeMode: { key?: string } = {},
): Extract<AgentUpdate, { type: "toolCall" }> => ({
  type: "toolCall",
  toolCallId,
  title: "code60_execute",
  kind: "other",
  status,
  codeMode,
});
const report = (script: string, key: string, index = 0): ScriptCallReport => ({
  script,
  key,
  index,
  server: "docs",
  tool: "search",
  status: "in_progress",
});

describe("script calls", () => {
  it("saves a tool call update without the mark and leaves other tool calls alone", () => {
    const calls = new ScriptCalls();
    expect(calls.observe(execute("t1", "pending", { key: "k1" }))).toEqual({
      type: "toolCall",
      toolCallId: "t1",
      title: "code60_execute",
      kind: "other",
      status: "pending",
    });
    const shell = {
      type: "toolCall",
      toolCallId: "t2",
      title: "Run shell",
      kind: "execute",
      status: "pending",
    } as const;
    expect(calls.observe(shell)).toEqual(shell);
    // A call that is not a script call is never a parent.
    expect(calls.event(report("s1", "other")).toolCallId).toBeUndefined();
  });

  it("ties a script's calls to the open call with its key and keeps the tie afterwards", () => {
    const calls = new ScriptCalls();
    calls.observe(execute("t1", "pending", { key: "k1" }));
    expect(calls.event(report("s1", "k1"))).toEqual({
      type: "scriptCall",
      script: "s1",
      index: 0,
      toolCallId: "t1",
      server: "docs",
      tool: "search",
      status: "in_progress",
    });
    // The provider may close the call before the script's last record arrives.
    calls.observe(execute("t1", "completed"));
    expect(calls.event({ ...report("s1", "k1", 1), status: "ok", durationMs: 4 })).toMatchObject({
      toolCallId: "t1",
      index: 1,
      status: "ok",
      durationMs: 4,
    });
  });

  it("tells apart two scripts that run at once, whatever order their calls arrive in", () => {
    const calls = new ScriptCalls();
    calls.observe(execute("t1", "pending", { key: "ka" }));
    calls.observe(execute("t2", "pending", { key: "kb" }));
    expect(calls.event(report("second", "kb")).toolCallId).toBe("t2");
    expect(calls.event(report("first", "ka")).toolCallId).toBe("t1");
  });

  it("gives two runs of the same script one call each, oldest first", () => {
    const calls = new ScriptCalls();
    calls.observe(execute("t1", "pending", { key: "same" }));
    calls.observe(execute("t2", "in_progress", { key: "same" }));
    expect(calls.event(report("s1", "same")).toolCallId).toBe("t1");
    expect(calls.event(report("s2", "same")).toolCallId).toBe("t2");
    // A third run has no call left to sit under.
    expect(calls.event(report("s3", "same")).toolCallId).toBeUndefined();
  });

  it("keeps a key the provider sent once when a later update leaves it out", () => {
    const calls = new ScriptCalls();
    calls.observe(execute("t1", "pending", { key: "k1" }));
    calls.observe(execute("t1", "in_progress"));
    calls.observe(execute("t2", "pending", { key: "k2" }));
    expect(calls.event(report("s2", "k2")).toolCallId).toBe("t2");
    expect(calls.event(report("s1", "k1")).toolCallId).toBe("t1");
  });

  it("uses a call whose script the provider never sent only when it is the one open call", () => {
    const one = new ScriptCalls();
    one.observe(execute("t1", "pending"));
    expect(one.event(report("s1", "k1")).toolCallId).toBe("t1");

    const two = new ScriptCalls();
    two.observe(execute("t1", "pending"));
    two.observe(execute("t2", "pending"));
    // Either call could have run it, so it is shown under neither.
    expect(two.event(report("s1", "k1")).toolCallId).toBeUndefined();
    expect(two.event(report("s1", "k1", 1)).toolCallId).toBeUndefined();
  });

  it("does not tie a script to a call that already closed", () => {
    const calls = new ScriptCalls();
    calls.observe(execute("t1", "pending", { key: "k1" }));
    calls.observe(execute("t1", "failed"));
    expect(calls.event(report("s1", "k1")).toolCallId).toBeUndefined();
  });
});

describe("script calls at turn end", () => {
  it("forgets calls a cancelled turn left open and keeps ties already made", () => {
    const calls = new ScriptCalls();
    calls.observe(execute("t1", "pending", { key: "k1" }));
    calls.observe(execute("t2", "in_progress", { key: "k2" }));
    expect(calls.event(report("s1", "k1")).toolCallId).toBe("t1");
    // The turn is cancelled: neither call ever reports a final status.
    calls.endTurn();
    expect((calls as unknown as { open: Map<string, unknown> }).open.size).toBe(0);
    // A script with the dropped call's key no longer lands under it.
    expect(calls.event(report("s2", "k2")).toolCallId).toBeUndefined();
    // A record that trails a script matched during the turn still finds its call.
    expect(calls.event(report("s1", "k1", 1)).toolCallId).toBe("t1");
    // The next turn's calls match as before.
    calls.observe(execute("t3", "pending", { key: "k3" }));
    expect(calls.event(report("s3", "k3")).toolCallId).toBe("t3");
  });
});
