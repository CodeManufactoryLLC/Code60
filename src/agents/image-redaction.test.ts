import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { expect, it } from "vitest";
import { ImageRedactor } from "./image-redaction.js";

const sample = Buffer.from("Synthetic image bytes for redaction tests only.").toString("base64");

function stream(redactor: ImageRedactor, updates: SessionUpdate[]) {
  const out = [...updates.map((update) => redactor.update(update)), ...redactor.finish()];
  const text: Record<string, string> = {};
  for (const update of out)
    if ("content" in update && !Array.isArray(update.content) && update.content?.type === "text")
      text[update.sessionUpdate] = (text[update.sessionUpdate] ?? "") + update.content.text;
  return { out, text };
}

const chunk = (
  sessionUpdate: "user_message_chunk" | "session_message_chunk" | "compaction_summary_chunk",
  text: string,
): SessionUpdate =>
  sessionUpdate === "compaction_summary_chunk"
    ? { sessionUpdate, compactionId: "c", content: { type: "text", text } }
    : ({ sessionUpdate, messageId: "m", content: { type: "text", text } } as SessionUpdate);

it("handles every split of a data URL and overlapping false starts", () => {
  const first = "ABABABACABABABACABABABAC";
  const second = "ABABABADABABABADABABABAD";
  const redactor = new ImageRedactor([{ mimeType: "image/png", data: first }]);
  redactor.add([
    { mimeType: "image/png", data: second },
    { mimeType: "image/png", data: sample },
    { mimeType: "image/png", data: sample },
  ]);
  const url = `data:image/png;base64,${sample}`;
  const updates: SessionUpdate[] = [];
  for (let split = 1; split < url.length; split++)
    for (const text of [
      url.slice(0, split),
      url.slice(split, split + 1),
      `${url.slice(split + 1)} `,
    ])
      updates.push(chunk("user_message_chunk", text));
  for (const text of `AB${first} ${second} end`) {
    updates.push(chunk("session_message_chunk", text));
    updates.push(chunk("compaction_summary_chunk", text));
  }
  const { out, text } = stream(redactor, updates);
  expect(text.user_message_chunk).toBe("[image omitted] ".repeat(url.length - 1));
  expect(text.session_message_chunk).toBe("AB[image omitted] [image omitted] end");
  expect(text.compaction_summary_chunk).toBe("AB[image omitted] [image omitted] end");
  // Flushed tails keep their routing fields.
  expect(out.filter((update) => "compactionId" in update).length).toBeGreaterThan(0);
});

it("scrubs keys and values of untrusted tool payloads, and clipped fragments in text", () => {
  const redactor = new ImageRedactor([{ mimeType: "image/png", data: sample }]);
  const update = redactor.update({
    sessionUpdate: "tool_call",
    toolCallId: "t",
    title: "Write",
    rawInput: { nested: [{ [sample]: `data:image/jpeg;base64,${sample}` }] },
  });
  expect(JSON.stringify(update)).not.toContain(sample);
  const long = Buffer.from(
    "Synthetic image bytes, long enough for clipped fragments. ".repeat(4),
  ).toString("base64");
  const clipped = new ImageRedactor([{ mimeType: "image/png", data: long }]);
  // Any clipped part of 47 characters or more is found, wherever it starts.
  for (let start = 0; start + 47 <= long.length; start += 5)
    expect(clipped.text(`Request body: ${long.slice(start, start + 47)}...`)).toBe(
      "Request body: [image omitted]...",
    );
  // Short base64-like words are left alone.
  expect(clipped.text(`id ${long.slice(3, 30)} ok`)).toBe(`id ${long.slice(3, 30)} ok`);
  expect(redactor.text("An ordinary sentence stays.")).toBe("An ordinary sentence stays.");
});

// Generous for CI under load; locally this takes tens of milliseconds.
const LARGE_REDACTION_BUDGET_MS = 1_000;

it("redacts a megabyte of base64-like text against a multi-megabyte image in linear time", () => {
  let seed = 7;
  const random = (length: number) => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let out = "";
    for (let i = 0; i < length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      out += alphabet[(seed >>> 0) % 64];
    }
    return out;
  };
  const data = random(4 * 1024 * 1024);
  const redactor = new ImageRedactor([{ mimeType: "image/png", data }]);
  const fragment = data.slice(1_000_003, 1_000_063);
  // About 1 MB in thousands of base64 runs, as a large file read would have, plus one long run.
  const runs = Array.from({ length: 5000 }, () => random(200));
  runs.splice(2500, 0, fragment);
  const input = `${runs.join(" ")} ${random(64 * 1024)}`;
  expect(input.length).toBeGreaterThan(1_000_000);
  const started = performance.now();
  const output = redactor.text(input);
  const elapsed = performance.now() - started;
  expect(output).not.toContain(fragment);
  expect(output.split("[image omitted]")).toHaveLength(2);
  expect(output.length).toBe(input.length - fragment.length + "[image omitted]".length);
  expect(elapsed).toBeLessThan(LARGE_REDACTION_BUDGET_MS);
});

it("indexes a highly repetitive image quickly and still finds its fragments", () => {
  const data = `${"A".repeat(2 * 1024 * 1024)}QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo${"A".repeat(4096)}`;
  const started = performance.now();
  const redactor = new ImageRedactor([{ mimeType: "image/png", data }]);
  const fragment = data.slice(2 * 1024 * 1024 - 30, 2 * 1024 * 1024 + 40);
  expect(redactor.text(`see ${fragment} end`)).toBe("see [image omitted] end");
  expect(redactor.text(`plain ${"A".repeat(20)} words`)).toBe(`plain ${"A".repeat(20)} words`);
  expect(performance.now() - started).toBeLessThan(LARGE_REDACTION_BUDGET_MS);
});
