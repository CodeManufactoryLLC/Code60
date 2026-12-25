import { describe, expect, it } from "vitest";
import type { RunEvent } from "../core/index.js";
import { type Block, transcript, transcriptBuilder } from "./transcript.js";

const runId = "chat-1";
let clock = 0;
const at = () => `2026-12-24T00:00:${String(clock++ % 60).padStart(2, "0")}.000Z`;
const event = (body: Record<string, unknown>) => ({ runId, at: at(), ...body }) as RunEvent;

/** One of every kind of event the transcript reads, including the ones that update a row. */
function sample(): RunEvent[] {
  clock = 0;
  return [
    event({ type: "prompt", turn: 1, text: "Fix the build" }),
    event({ type: "status", status: "running", turn: 1 }),
    event({ type: "thought", text: "Looking " }),
    event({ type: "thought", text: "around" }),
    event({ type: "acp", update: "agent_message_chunk", payload: "{}", size: 2 }),
    event({ type: "message", text: "Reading " }),
    event({ type: "sessionState", state: {} }),
    event({ type: "message", text: "files" }),
    event({ type: "toolCall", toolCallId: "t1", title: "Read", kind: "read", status: "pending" }),
    event({ type: "stderr", text: "old output\n" }),
    event({
      type: "scriptCall",
      script: "s1",
      index: 0,
      toolCallId: "t1",
      server: "github",
      tool: "list",
      status: "in_progress",
    }),
    event({
      type: "scriptCall",
      script: "s1",
      index: 0,
      toolCallId: "t1",
      server: "github",
      tool: "list",
      status: "ok",
    }),
    event({
      type: "scriptCall",
      script: "s2",
      index: 0,
      server: "github",
      tool: "orphan",
      status: "in_progress",
    }),
    event({
      type: "scriptCall",
      script: "s2",
      index: 0,
      server: "github",
      tool: "orphan",
      status: "error",
    }),
    event({
      type: "toolCall",
      toolCallId: "t1",
      title: "Read",
      kind: "read",
      status: "completed",
      mcp: { server: "github" },
    }),
    event({ type: "compaction", compactionId: "c1", status: "in_progress", summary: "s" }),
    event({ type: "compaction", compactionId: "c1", status: "completed" }),
    event({ type: "permission", toolCallId: "t2", title: "Edit", decision: "allowed", by: "user" }),
    event({ type: "notice", severity: "warning", title: "Slow", description: "Rate limited" }),
    event({ type: "note", text: "Switched", kind: "handoff", tone: "info" }),
    event({ type: "status", status: "idle", turn: 1 }),
    event({ type: "stderr", text: "later output\n" }),
    event({ type: "stderr", text: "recorded\n", level: "diagnostic" }),
    event({ type: "prompt", turn: 2, text: "Again", origin: "automatic" }),
    event({ type: "message", text: "Done" }),
    event({ type: "status", status: "failed", turn: 2 }),
  ];
}

/** Feeds `events` to one builder in steps of `step` events, checking each result. */
function streamed(events: readonly RunEvent[], step: number) {
  const build = transcriptBuilder();
  const held: { blocks: Block[]; json: string }[] = [];
  for (let length = 0; length <= events.length; length += step) {
    const prefix = events.slice(0, length);
    const blocks = build(prefix);
    expect(blocks).toStrictEqual(transcript(prefix));
    held.push({ blocks, json: JSON.stringify(blocks) });
  }
  const last = build(events);
  expect(last).toStrictEqual(transcript(events));
  // A row a caller already holds never changes under it.
  for (const { blocks, json } of held) expect(JSON.stringify(blocks)).toBe(json);
  return { build, last };
}

describe("transcriptBuilder", () => {
  it("builds the same blocks one event at a time as from the whole array", () => {
    for (const step of [1, 2, 3, 5]) streamed(sample(), step);
  });

  it("decides an older stderr row's level by the next status, even when it arrives later", () => {
    const events = sample();
    const build = transcriptBuilder();
    const beforeStatus =
      events.findIndex((entry) => entry.type === "stderr" && entry.text === "old output\n") + 1;
    expect(build(events.slice(0, beforeStatus)).at(-1)?.level).toBe("error");
    const blocks = build(events);
    expect(blocks.find((block) => block.text === "old output\n")?.level).toBe("diagnostic");
    expect(blocks.find((block) => block.text === "later output\n")?.level).toBe("error");
    expect(blocks.find((block) => block.text === "recorded\n")?.level).toBe("diagnostic");
  });

  it("keeps unchanged rows and returns the same array when nothing new is shown", () => {
    const events = sample();
    const build = transcriptBuilder();
    const first = build(events.slice(0, 9));
    const next = build(events.slice(0, 10));
    expect(next).not.toBe(first);
    // The prompt and thought rows did not change, so callers can skip them.
    expect(next[0]).toBe(first[0]);
    expect(next[1]).toBe(first[1]);
    // Raw protocol records add nothing to show.
    const raw = [
      ...events.slice(0, 10),
      event({ type: "acp", update: "u", payload: "{}", size: 2 }),
    ];
    expect(build(raw)).toBe(next);
    expect(build(raw)).toBe(next);
  });

  it("reads a copy of the same events from a new snapshot as an append", () => {
    const events = sample();
    const build = transcriptBuilder();
    const first = build(events.slice(0, 12));
    const copied = structuredClone(events);
    const next = build(copied);
    expect(next[0]).toBe(first[0]);
    expect(next).toStrictEqual(transcript(events));
  });

  it("rebuilds after a rewind, older history loaded above, or replaced events", () => {
    const events = sample();
    // Rewind: the array gets shorter, then grows again with new events.
    const rewound = streamed(events, 1).build;
    const shorter = events.slice(0, 8);
    expect(rewound(shorter)).toStrictEqual(transcript(shorter));
    const retold = [...shorter, event({ type: "message", text: " instead" })];
    expect(rewound(retold)).toStrictEqual(transcript(retold));

    // Older events loaded above: every event index, and so every key, moves.
    const prepended = transcriptBuilder();
    const later = events.slice(10);
    prepended(later);
    expect(prepended(events)).toStrictEqual(transcript(events));

    // The last event read was replaced while the length stayed the same.
    const replaced = transcriptBuilder();
    replaced(events);
    const changed = [...events.slice(0, -1), event({ type: "message", text: " more" })];
    expect(replaced(changed)).toStrictEqual(transcript(changed));

    // A window that slid forward drops its first event.
    const slid = transcriptBuilder();
    slid(events.slice(0, 20));
    expect(slid(events.slice(1))).toStrictEqual(transcript(events.slice(1)));
  });

  it("joins streamed text into a held reply by replacing the row, not changing it", () => {
    const events = [
      event({ type: "prompt", turn: 1, text: "Hi" }),
      event({ type: "message", text: "Hel" }),
    ];
    const build = transcriptBuilder();
    const first = build(events);
    const reply = first[1];
    const next = build([...events, event({ type: "message", text: "lo" })]);
    expect(reply?.text).toBe("Hel");
    expect(next[1]?.text).toBe("Hello");
    expect(next[0]).toBe(first[0]);
  });
});
