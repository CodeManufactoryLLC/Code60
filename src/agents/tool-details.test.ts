import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { expect, it } from "vitest";
import { forgetFinishedToolCall, mapUpdate } from "./acp-client.js";
import { ImageRedactor } from "./image-redaction.js";

const diff = { type: "diff", path: "src/demo.ts", oldText: "before", newText: "after" };
const text = (text: string) => ({ type: "content", content: { type: "text", text } });
const call = (extras: object) =>
  ({ sessionUpdate: "tool_call", title: "Edit", toolCallId: "edit", ...extras }) as SessionUpdate;
const patch = (extras: object) =>
  ({ sessionUpdate: "tool_call_update", toolCallId: "edit", ...extras }) as SessionUpdate;
const mapped = (update: SessionUpdate, calls = new Map()) => {
  const event = mapUpdate(update, calls);
  if (event?.type !== "toolCall") throw new Error("Missing tool event");
  return event;
};

it("bounds diff sides and total by UTF-8 bytes, dropping later edits first", () => {
  const side = "x".repeat(64 * 1024);
  const edits = [
    { ...diff, oldText: side + "a", newText: side },
    { ...diff, oldText: side, newText: side },
    diff,
  ];
  const event = mapped(call({ content: edits }));
  expect(event.diffs).toEqual([
    { path: diff.path, oldText: side, newText: side, truncated: true },
    { path: diff.path, oldText: side, newText: side },
  ]);
  const large = "a".repeat(side.length - 1);
  const content = [{ ...diff, newText: large + "🚲" }];
  expect(mapped(call({ content })).diffs?.[0]).toMatchObject({ newText: large, truncated: true });
});

it("ignores malformed paths and limits locations and edits", () => {
  const content = [
    { ...diff, path: "" },
    { ...diff, path: "a".repeat(4097) },
    ...Array(9).fill(diff),
  ];
  const locations = Array.from({ length: 18 }, (_, line) => ({ path: "file", line }));
  const event = mapped(call({ content, locations: [{ path: "" }, ...locations] }));
  expect(event.diffs).toHaveLength(8);
  expect(event.locations).toHaveLength(16);
  expect(event.locations?.[0]).toEqual({ path: "file" });
  expect(event.locations?.at(-1)).toEqual({ path: "file", line: 15 });
});

it("prefers plain text, clips raw output and does not serialize arbitrary objects", () => {
  const content = [text("one"), text("<b>two</b>")];
  expect(mapped(call({ content, rawOutput: "fallback" })).output).toEqual({
    text: "one\n<b>two</b>",
  });
  const limit = "a".repeat(16 * 1024);
  for (const rawOutput of [limit + "b", { output: limit + "b" }, { stdout: limit + "b" }])
    expect(mapped(call({ rawOutput })).output).toEqual({ text: limit, truncated: true });
  expect(mapped(call({ content: [text(limit), text("extra")] })).output).toEqual({
    text: limit,
    truncated: true,
  });
  expect(mapped(call({ content: [text(limit + "extra")] })).output).toEqual({
    text: limit,
    truncated: true,
  });
  expect(mapped(call({ rawOutput: { output: 123 } }))).not.toHaveProperty("output");
});

it("merges only omitted fields and forgets details at completion", () => {
  const calls = new Map();
  const start = mapped(
    call({ content: [diff, text("one")], locations: [{ path: "file" }] }),
    calls,
  );
  expect(mapped(patch({ status: "in_progress" }), calls)).toEqual({
    ...start,
    status: "in_progress",
  });
  expect(mapped(patch({ content: [text("two")], locations: [] }), calls)).toMatchObject({
    diffs: start.diffs,
    output: { text: "two" },
  });
  const next = mapped(patch({ content: [{ ...diff, newText: "latest" }] }), calls);
  expect(next.locations).toBeUndefined();
  expect(next.diffs?.[0]?.newText).toBe("latest");
  expect(next.output?.text).toBe("two");
  const cleared = mapped(patch({ content: [] }), calls);
  expect(cleared.diffs).toBeUndefined();
  expect(cleared.output).toBeUndefined();
  const done = patch({ status: "completed", content: [diff] });
  expect(mapped(done, calls).diffs).toHaveLength(1);
  forgetFinishedToolCall(done, calls, new Set());
  expect(mapped(patch({ status: "pending" }), calls).diffs).toBeUndefined();
});

it("uses redacted fields and drops script details even on later updates", () => {
  const data = Buffer.from("Synthetic image bytes for tool redaction only.").toString("base64");
  const redactor = new ImageRedactor([{ mimeType: "image/png", data }]);
  const event = mapped(
    redactor.update(call({ content: [{ ...diff, newText: data }], rawOutput: data })),
  );
  expect(event.diffs?.[0]?.newText).toBe("[image omitted]");
  expect(JSON.stringify(event)).not.toContain(data);
  const calls = new Map();
  const secret = { content: [diff], rawOutput: "script" };
  for (const update of [
    call({ ...secret, name: "mcp__code60-script__code60_execute", rawInput: { code: "return 1" } }),
    patch(secret),
  ]) {
    const script = mapped(update, calls);
    expect(script.codeMode).toBeDefined();
    expect(script.diffs).toBeUndefined();
    expect(script.output).toBeUndefined();
  }
});
