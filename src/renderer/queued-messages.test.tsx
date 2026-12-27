import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QueuedMessage } from "../bridge/index.js";
import { QueuedMessages, queuedAnswerLabel } from "./queued-messages.js";

const message = (changes: Partial<QueuedMessage> = {}): QueuedMessage =>
  ({ id: "m1", text: "Use tabs.", state: "queued", queuedAt: "", ...changes }) as QueuedMessage;
const answer = (reopens: boolean, title = "Export format"): QueuedMessage =>
  message({
    id: "a1",
    text: "--- Answer on a card ---\n(the text Code60 sends)",
    decision: {
      id: "01900000-0000-4000-8000-00000000d001",
      kind: reopens ? "options" : "question",
      title,
      outcome: "answered",
      ...(reopens ? { reopens: true as const } : {}),
    },
  });
const tray = (items: QueuedMessage[]) =>
  renderToStaticMarkup(
    <QueuedMessages
      items={items}
      held={false}
      disabled={false}
      draftDirty={false}
      onEdit={() => {}}
      onRemove={() => {}}
      onSendNow={() => {}}
      onClear={() => {}}
      onResume={() => {}}
    />,
  );

describe("a queued answer to a card", () => {
  it("is named by the card it answers, not by the text Code60 will send", () => {
    expect(queuedAnswerLabel(message())).toBeUndefined();
    expect(queuedAnswerLabel(answer(true))).toBe("Your answer: Export format");
    // A card without a title is named by its kind.
    expect(queuedAnswerLabel(answer(false, ""))).toBe("Your answer: Question");
    const html = tray([answer(true)]);
    expect(html).toContain("Answered on a card");
    expect(html).toContain("Your answer: Export format");
    expect(html).not.toContain(">--- Answer on a card ---");
  });

  it("can be taken back while its card can still be answered, and never edited", () => {
    const html = tray([answer(true)]);
    expect(html).toContain('aria-label="Take back queued message 1"');
    expect(html).toContain("Take back this answer");
    expect(html).not.toContain("Edit queued message 1");
    expect(html).toContain("Send queued message 1 now");
  });

  it("cannot be removed once the card has recorded it", () => {
    const html = tray([answer(false)]);
    expect(html).not.toContain("Take back queued message 1");
    expect(html).not.toContain("Remove queued message 1");
    expect(html).not.toContain("Edit queued message 1");
  });

  it("leaves a typed message with Edit and Remove", () => {
    const html = tray([message()]);
    expect(html).toContain('aria-label="Edit queued message 1"');
    expect(html).toContain('aria-label="Remove queued message 1"');
    expect(html).not.toContain("Answered on a card");
  });
});
