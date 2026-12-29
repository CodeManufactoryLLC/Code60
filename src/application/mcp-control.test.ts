import { describe, expect, it } from "vitest";
import { parseControlArgs, workerTranscript, workerTranscriptPage } from "./mcp-control.js";

it("validates create-only command fields and defaults the optional description", () => {
  const fields = { name: "review", title: "Review changes", prompt: "Inspect changes." };
  expect(parseControlArgs("code60_create_command", fields)).toEqual({
    ...fields,
    description: "",
  });
  expect(
    parseControlArgs("code60_create_command", {
      name: "a".repeat(64),
      title: "t".repeat(120),
      description: "d".repeat(500),
      prompt: "p".repeat(100_000),
    }),
  ).toHaveProperty("name", "a".repeat(64));
  for (const patch of [
    { name: "/review" },
    { name: "Review" },
    { name: "a".repeat(65) },
    { title: "" },
    { title: "two\nlines" },
    { title: "two\u2028lines" },
    { title: "t".repeat(121) },
    { description: "d".repeat(501) },
    { prompt: " " },
    { prompt: "p".repeat(100_001) },
    { id: "01900000-0000-4000-8000-000000000001" },
    { path: "/tmp/command" },
  ])
    expect(() => parseControlArgs("code60_create_command", { ...fields, ...patch })).toThrow();
});

it("keeps worker transcript MCP attribution scalar and respects corrected calls", () => {
  const tool = {
    runId: "r",
    at: "t",
    type: "toolCall" as const,
    toolCallId: "t1",
    title: "Docs",
    diffs: [{ path: "file", newText: "private diff" }],
    locations: [{ path: "file" }],
    output: { text: "private output" },
    kind: "fetch" as const,
    status: "pending",
  };
  expect(
    workerTranscript([
      { ...tool, mcp: { server: "context7" } },
      { ...tool, status: "completed", mcp: { server: "context7" } },
    ]),
  ).toEqual([
    {
      index: 0,
      at: "t",
      type: "toolCall",
      toolCallId: "t1",
      title: "Docs",
      kind: "fetch",
      status: "completed",
      mcp: true,
      server: "context7",
    },
  ]);
  expect(workerTranscript([{ ...tool, mcp: { server: "context7" } }, tool])[0]).not.toHaveProperty(
    "mcp",
  );
  expect(workerTranscript([{ ...tool, mcp: {} }])[0]).toMatchObject({ mcp: true });
});

it("lists a worker's plan as one text entry, with each status and the omitted count", () => {
  expect(
    workerTranscript([
      {
        runId: "r1",
        at: "t",
        seq: 1,
        type: "plan",
        entries: [
          { content: "Read the issue", priority: "high", status: "completed" },
          { content: "Write tests", priority: "medium", status: "in_progress" },
        ],
        omitted: 2,
      },
    ]),
  ).toEqual([
    {
      index: 0,
      at: "t",
      type: "plan",
      text: "[completed] Read the issue\n[in_progress] Write tests\n(2 more)",
    },
  ]);
  expect(workerTranscript([{ runId: "r1", at: "t", type: "plan", entries: [] }])).toEqual([
    { index: 0, at: "t", type: "plan", text: "" },
  ]);
});

it("keeps one reply in one entry when raw updates and a plan arrive between its chunks", () => {
  const base = { runId: "r1", at: "t" };
  const raw = (update: string) =>
    ({ ...base, type: "acp", update, payload: "{}", size: 2 }) as const;
  const entries = workerTranscript([
    raw("agent_message_chunk"),
    { ...base, type: "message", text: "first " },
    raw("plan"),
    {
      ...base,
      type: "plan",
      entries: [{ content: "Write tests", priority: "medium", status: "in_progress" }],
    },
    raw("agent_message_chunk"),
    { ...base, type: "message", text: "half" },
  ]);
  expect(entries.filter((entry) => entry.type === "message").map((entry) => entry.text)).toEqual([
    "first half",
  ]);
  expect(entries.filter((entry) => entry.type === "plan")).toHaveLength(1);
});

describe("workerTranscriptPage", () => {
  const base = { runId: "r1", at: "t" };
  const message = (text: string) => ({ ...base, type: "message" as const, text });
  const note = (text: string) => ({ ...base, type: "prompt" as const, text, turn: 1 });

  /** Reads one entry to its end the way an agent does, following nextOffset. */
  const readWhole = (events: Parameters<typeof workerTranscriptPage>[0], cursor: number) => {
    const parts: string[] = [];
    let entry = workerTranscriptPage(events, { cursor, limit: 1 }).entries[0];
    while (entry?.nextOffset !== undefined) {
      parts.push(String(entry.text).replace(/… \[truncated\]$/, ""));
      const page = workerTranscriptPage(events, { cursor, offset: Number(entry.nextOffset) });
      expect(page.entries).toHaveLength(1);
      entry = page.entries[0];
    }
    return [...parts, String(entry?.text)];
  };

  it("reads a long message whole, part by part", () => {
    const report = Array.from({ length: 3_000 }, (_, i) => `item ${i}`).join("\n");
    const chunks = report.match(/[\s\S]{1,15}/g) ?? [];
    const events = [note("List them"), ...chunks.map(message)];
    const parts = readWhole(events, 1);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((part) => part.length <= 8_000)).toBe(true);
    expect(parts.join("")).toBe(report);
  });

  it("never splits an emoji between two parts", () => {
    const report = `a${"😀".repeat(9_000)}`;
    const parts = readWhole([message(report)], 0);
    expect(parts.some((part) => /\p{Surrogate}/u.test(part))).toBe(false);
    expect(parts.join("")).toBe(report);
  });

  it("offers nothing more for a message that fits exactly", () => {
    const [entry] = workerTranscriptPage([message("x".repeat(8_000))], {}).entries;
    expect(entry).toEqual({ index: 0, at: "t", type: "message", text: "x".repeat(8_000) });
  });

  it("continues only the named entry, then points at the one after it", () => {
    const events = [message("x".repeat(9_000)), note("Next"), message("y".repeat(9_000))];
    expect(workerTranscriptPage(events, { cursor: 0, offset: 8_000, limit: 50 })).toEqual({
      cursor: 0,
      total: 3,
      nextCursor: 1,
      entries: [{ index: 0, at: "t", type: "message", text: "x".repeat(1_000) }],
    });
    // The last entries keep their own indexes, so a tail read can be continued too.
    expect(workerTranscriptPage(events, { tail: true, limit: 1 })).toMatchObject({
      cursor: 2,
      entries: [{ index: 2, nextOffset: 8_000 }],
    });
  });

  it("refuses an offset it cannot place", () => {
    const events = [message("short")];
    expect(() => workerTranscriptPage(events, { offset: 1 })).toThrow("with the cursor");
    expect(() => workerTranscriptPage(events, { cursor: 0, tail: true, offset: 1 })).toThrow(
      "without tail",
    );
    expect(() => workerTranscriptPage(events, { cursor: 0, offset: 5 })).toThrow("no text");
    expect(() => workerTranscriptPage(events, { cursor: 9, offset: 0 })).toThrow("no text");
    expect(() => parseControlArgs("code60_read_agent", { runId: "r1", offset: -1 })).toThrow();
  });
});
