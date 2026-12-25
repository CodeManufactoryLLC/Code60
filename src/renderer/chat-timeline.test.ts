import { describe, expect, it } from "vitest";
import type { RunEvent } from "../core/index.js";
import { latestActivityEvent, liveStatus } from "./chat-presentation.js";
import {
  chatHistory,
  chatTimeline,
  lastUserTurn,
  stepsContaining,
  type TimelineItem,
} from "./chat-timeline.js";
import { transcript } from "./transcript.js";

let clock = 0;
const event = (body: Record<string, unknown>): RunEvent =>
  ({
    runId: "run",
    at: new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString(),
    ...body,
  }) as RunEvent;
const prompt = (turn: number, text: string, automatic = false) =>
  event({ type: "prompt", turn, text, ...(automatic ? { origin: "automatic" } : {}) });
const tool = (id: string, title: string, status = "completed") =>
  event({ type: "toolCall", toolCallId: id, title, kind: "execute", status });
const message = (text: string) => event({ type: "message", text });
const end = (turn: number) => event({ type: "turnEnd", turn, stopReason: "end_turn" });
const shape = (items: readonly TimelineItem[]) => items.map((item) => `${item.kind}:${item.id}`);
const working = liveStatus({ run: { status: "running", turns: 1, stopping: false } });

describe("chat timeline order", () => {
  it("reads each turn as prompt, step summary, then replies in event order", () => {
    const events = [
      prompt(1, "Fix it"),
      message("Looking. "),
      tool("a", "Read file"),
      event({ type: "thought", text: "Hmm" }),
      message("Done."),
      end(1),
      prompt(2, "Thanks"),
      message("Welcome."),
    ];
    const { items } = chatTimeline({ events, status: "running", live: working });
    expect(shape(items)).toEqual([
      "prompt:t1:p",
      "steps:t1:s",
      "reply:t1:m0",
      "reply:t1:m3",
      "prompt:t2:p",
      "reply:t2:m0",
      "status:status",
    ]);
    const steps = items[1];
    expect(steps?.kind === "steps" && steps.steps.map((step) => step.type)).toEqual([
      "toolCall",
      "thought",
    ]);
    expect(steps?.kind === "steps" && [steps.live, steps.timing?.outcome]).toEqual([
      false,
      "finished",
    ]);
  });

  it("always closes with pending prompt, approvals, notices, then the live status", () => {
    const events = [prompt(1, "Go"), tool("a", "Run tests", "in_progress")];
    const { items } = chatTimeline({
      events,
      status: "waiting",
      live: liveStatus({ run: { status: "waiting", turns: 1, stopping: false } }),
      pendingPrompt: { text: "And then?", afterTurn: 1 },
      approvals: [{ id: "p1", runId: "run", toolCallId: "a", title: "rm", kind: "execute" }],
      notices: [{ id: "git", tone: "warning", text: "Set up Git" }],
    });
    expect(shape(items)).toEqual([
      "prompt:t1:p",
      "steps:t1:s",
      "prompt:pending",
      "approvals:approvals",
      "notice:notice:git",
      "status:status",
    ]);
    expect(items[1]?.kind === "steps" && items[1].live).toBe(true);
    expect(items.at(-1)?.kind === "status" && items.at(-1)).toMatchObject({
      status: { label: "Waiting for approval", active: true },
    });
  });

  it("shows requests allowed for this session with the approvals, even when none waits", () => {
    const sessionApprovals = [{ id: "run#2", title: "npm test", kind: "execute" as const }];
    const { items } = chatTimeline({ events: [prompt(1, "Go")], status: "idle", sessionApprovals });
    expect(shape(items)).toEqual(["prompt:t1:p", "approvals:approvals"]);
    expect(items[1]).toEqual({
      kind: "approvals",
      id: "approvals",
      requests: [],
      sessionApprovals,
    });
    expect(shape(chatTimeline({ events: [prompt(1, "Go")], status: "idle" }).items)).toEqual([
      "prompt:t1:p",
    ]);
  });

  it("names a session rule on the permission rows it made and used", () => {
    const decided = (by: string, rule?: string) =>
      event({
        type: "permission",
        toolCallId: "a",
        title: "npm test",
        kind: "execute",
        decision: "allowed",
        by,
        ...(rule === undefined ? {} : { rule }),
      });
    const events = [
      prompt(1, "Go"),
      decided("user", "session"),
      decided("policy", "session"),
      decided("policy"),
      end(1),
    ];
    const { items } = chatTimeline({ events, status: "idle" });
    expect(items[1]?.kind === "steps" && items[1].steps.map((step) => step.text)).toEqual([
      "allowed for this session by user / npm test",
      "allowed for this session / npm test",
      "allowed by policy / npm test",
    ]);
  });

  it("replaces the local echo once the prompt is recorded, without a duplicate", () => {
    const pendingPrompt = { text: "Second", afterTurn: 1 };
    const before = chatTimeline({ events: [prompt(1, "First")], status: "idle", pendingPrompt });
    expect(shape(before.items)).toEqual(["prompt:t1:p", "prompt:pending"]);
    const after = chatTimeline({
      events: [prompt(1, "First"), prompt(2, "Second")],
      status: "running",
      pendingPrompt,
    });
    expect(shape(after.items)).toEqual(["prompt:t1:p", "prompt:t2:p"]);
    // Automatic worker updates never acknowledge a user's prompt.
    const automatic = chatTimeline({
      events: [prompt(1, "First"), prompt(2, "Worker finished", true)],
      status: "running",
      pendingPrompt,
    });
    expect(shape(automatic.items).at(-1)).toBe("prompt:pending");
    expect(lastUserTurn([prompt(3, "auto", true), prompt(2, "user")])).toBe(2);
  });

  it("keeps identities when events append, history is windowed, or earlier blocks are shown", () => {
    const events = [
      prompt(1, "One"),
      tool("a", "Read"),
      message("First."),
      end(1),
      prompt(2, "Two"),
      message("Second"),
    ];
    const full = chatTimeline({ events, status: "running" });
    const grown = chatTimeline({ events: [...events, message(" more")], status: "running" });
    expect(shape(grown.items)).toEqual(shape(full.items));
    const windowed = chatTimeline({ events, status: "running", visible: 3 });
    expect(windowed.earlier).toBe(2);
    // The hidden prompt keeps its turn: timing and reply identities do not change.
    expect(shape(windowed.items)).toEqual([
      "steps:t1:s",
      "reply:t1:m1",
      "prompt:t2:p",
      "reply:t2:m0",
    ]);
    expect(shape(full.items)).toEqual(expect.arrayContaining(shape(windowed.items)));
  });

  it("times a windowed turn whose prompt is hidden as the full history times it", () => {
    const events = [
      prompt(1, "One"),
      message("First."),
      end(1),
      prompt(2, "Two"),
      tool("a", "Read"),
      message("Second."),
      end(2),
      prompt(3, "Three"),
      tool("b", "Edit", "in_progress"),
      message("Third"),
    ];
    const steps = (items: readonly TimelineItem[]) =>
      new Map(items.flatMap((item) => (item.kind === "steps" ? [[item.id, item.timing]] : [])));
    const full = steps(chatHistory({ events, status: "running" }).items);
    // Turn 2's prompt is outside the window; its steps and turn 3 still carry their timings.
    const windowed = steps(chatHistory({ events, status: "running", visible: 5 }).items);
    expect([...windowed.keys()]).toEqual(["t2:s", "t3:s"]);
    for (const [id, timing] of windowed) expect(timing).toEqual(full.get(id));
    expect(windowed.get("t3:s")?.active).toBe(true);
  });

  it("collapses automatic prompts and plain notes into steps, and reads handoffs and errors in place", () => {
    const events = [
      event({ type: "note", text: "Session resumed" }),
      prompt(1, "Worker update", true),
      message("Noted."),
      event({ type: "note", text: "Switched provider", kind: "handoff", detail: "summary" }),
      event({ type: "stderr", text: "warning" }),
      event({
        type: "permission",
        toolCallId: "a",
        title: "rm",
        kind: "execute",
        decision: "allowed",
        by: "user",
      }),
      end(1),
    ];
    const { items } = chatTimeline({ events, status: "idle" });
    expect(shape(items)).toEqual([
      "steps:session:s",
      "steps:t1:s",
      "reply:t1:m0",
      "note:t1:m1",
      "note:t1:m2",
    ]);
    expect(items[1]?.kind === "steps" && items[1].steps.map((step) => step.text)).toEqual([
      "Worker update",
      "allowed by user / rm",
    ]);
    expect(stepsContaining(items, 5)).toBe("t1:s");
    expect(stepsContaining(items, 2)).toBeUndefined();
  });

  it("reads a message that was not sent in place, after the turn before it", () => {
    const unsent = "Memory preparation failed. This message was not sent. Unsent request:";
    const events = [
      prompt(1, "First"),
      message("Done."),
      end(1),
      event({ type: "note", text: unsent, detail: "test", tone: "warning" }),
    ];
    const { items } = chatTimeline({ events, status: "idle" });
    expect(shape(items)).toEqual(["prompt:t1:p", "steps:t1:s", "reply:t1:m0", "note:t1:m1"]);
    const note = items.at(-1);
    expect(note?.kind === "note" && note.block).toMatchObject({
      text: unsent,
      detail: "test",
      tone: "warning",
    });
    expect(items[1]?.kind === "steps" && items[1].steps).toEqual([]);
  });

  it("reads agent notices and compactions in place, apart from the reply", () => {
    const events = [
      prompt(1, "Fill the context"),
      message("Done."),
      event({ type: "notice", severity: "warning", title: "Budget", description: "90% full" }),
      event({ type: "compaction", compactionId: "c1", status: "in_progress" }),
      message(" More."),
      event({ type: "compaction", compactionId: "c1", status: "completed", summary: "Short." }),
      event({ type: "compaction", compactionId: "c2", status: "failed", error: "refused" }),
      end(1),
    ];
    const { items } = chatTimeline({ events, status: "idle" });
    expect(shape(items)).toEqual([
      "prompt:t1:p",
      "steps:t1:s",
      "reply:t1:m0",
      "note:t1:m1",
      "note:t1:m2",
      "reply:t1:m3",
      "note:t1:m4",
    ]);
    const notes = items.flatMap((item) => (item.kind === "note" ? [item.block] : []));
    expect(notes.map(({ type, text, tone, detail }) => ({ type, text, tone, detail }))).toEqual([
      { type: "notice", text: "Budget", tone: "warning", detail: "90% full" },
      // The later state of a compaction replaces its row where it first appeared.
      {
        type: "compaction",
        text: "Compacted the conversation context",
        tone: "info",
        detail: "Short.",
      },
      {
        type: "compaction",
        text: "Could not compact the conversation context",
        tone: "error",
        detail: "refused",
      },
    ]);
    const replies = items.flatMap((item) => (item.kind === "reply" ? [item.block.text] : []));
    expect(replies.join("")).not.toContain("Budget");
  });

  it("gives a reused turn number its own identity", () => {
    const events = [prompt(1, "Before handoff"), end(1), prompt(1, "After handoff")];
    expect(shape(chatTimeline({ events, status: "idle" }).items)).toEqual([
      "prompt:t1:p",
      "steps:t1:s",
      "prompt:t1~1:p",
    ]);
    // Precomputed blocks produce the exact same timeline without rescanning events.
    expect(
      shape(chatHistory({ events, blocks: transcript(events), status: "idle" }).items),
    ).toEqual(["prompt:t1:p", "steps:t1:s", "prompt:t1~1:p"]);
  });

  it("places revision cards before the first later message and undated ones last", () => {
    const first = prompt(1, "One");
    const reply = message("Reply");
    const second = prompt(2, "Two");
    const { items } = chatTimeline({
      events: [first, reply, second],
      status: "idle",
      revisions: [
        { id: "elsewhere", at: first.at, here: false },
        { id: "mid", at: reply.at, here: true },
        { id: "bad", at: "never", here: true },
      ],
    });
    expect(shape(items)).toEqual([
      "prompt:t1:p",
      "reply:t1:m0",
      "revision:revision:mid",
      "prompt:t2:p",
      "revision:revision:elsewhere",
      "revision:revision:bad",
    ]);
  });
});

describe("live status", () => {
  const run = (status: "running" | "waiting" | "queued" | "idle", turns = 1, stopping = false) => ({
    status,
    turns,
    stopping,
  });
  const snapshot = (state: string, extra: Record<string, unknown> = {}) =>
    ({
      state,
      label: "",
      source: "observed",
      declaration: null,
      otherOperations: 0,
      workerCount: 0,
      active: true,
      urgent: false,
      ...extra,
    }) as Parameters<typeof liveStatus>[0]["activity"];

  it("shows nothing when the session is settled", () => {
    expect(liveStatus({ run: run("idle") })).toBeNull();
    expect(liveStatus({ run: undefined })).toBeNull();
    for (const state of ["idle", "finished", "failed", "cancelled", "timed_out", "interrupted"])
      expect(liveStatus({ run: run("idle"), activity: snapshot(state) })).toBeNull();
  });

  it("lets local requests outrank the snapshot, and the snapshot outrank run status", () => {
    const activity = snapshot("executing");
    expect(liveStatus({ run: run("running", 1, true), activity })?.label).toBe("Stopping");
    expect(liveStatus({ run: run("running"), activity, pending: "cancel" })?.label).toBe(
      "Stopping",
    );
    expect(liveStatus({ run: run("idle"), pending: "send" })).toMatchObject({
      state: "sending",
      label: "Sending",
    });
    expect(liveStatus({ run: run("idle"), pending: "switch-provider" })?.label).toBe(
      "Switching provider",
    );
    expect(liveStatus({ run: run("idle"), pending: "set-mode" })).toBeNull();
    expect(liveStatus({ run: run("queued", 0), activity })?.label).toBe("Connecting");
    expect(liveStatus({ run: run("running", 0) })?.label).toBe("Connecting");
    expect(liveStatus({ run: run("running"), activity })?.label).toBe("Executing");
    expect(liveStatus({ run: run("waiting") })?.label).toBe("Waiting for approval");
  });

  it("describes delegated work only", () => {
    const status = liveStatus({
      run: run("running"),
      delegated: "2 subagents: working",
      activity: snapshot("testing", {
        source: "declared",
        otherOperations: 1,
        declaration: { activityType: "testing", label: "Checking", expiresAt: 1 },
      }),
    });
    expect(status?.detail).toBe("2 subagents: working");
    expect(
      liveStatus({
        run: run("idle"),
        activity: snapshot("waiting_for_workers", { active: false, source: "host" }),
      }),
    ).toMatchObject({
      label: "Monitoring subagents",
      active: true,
      detail: "",
    });
    expect(
      liveStatus({ run: run("running"), activity: snapshot("reading", { otherOperations: 2 }) })
        ?.detail,
    ).toBe("");
  });

  it("falls back to the newest event when no activity snapshot exists", () => {
    const events = [prompt(1, "Go"), message("Hi"), event({ type: "status", status: "running" })];
    expect(latestActivityEvent(events)).toBe("message");
    // The agent's plan is state, not activity: a plan mid-reply keeps the reply's label.
    const planned = [...events, event({ type: "plan", entries: [] }), event({ type: "acp" })];
    expect(latestActivityEvent(planned)).toBe("message");
    expect(liveStatus({ run: run("running"), latest: "message" })?.label).toBe("Responding");
    expect(liveStatus({ run: run("running"), latest: "toolCall" })?.label).toBe("Working");
    expect(liveStatus({ run: run("running"), latest: "prompt" })?.label).toBe("Thinking");
  });
});
