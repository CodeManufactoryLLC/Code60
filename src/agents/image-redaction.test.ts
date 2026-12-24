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
  expect(redactor.text(`Request body: ${sample.slice(5, 40)}...`)).toBe(
    "Request body: [image omitted]...",
  );
  expect(redactor.text("An ordinary sentence stays.")).toBe("An ordinary sentence stays.");
});
