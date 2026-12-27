import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { ChatMessage } from "./chat-message.js";
import { DeliveredTextContext, partName, SentMessage, senderLine } from "./sent-message.js";
import { transcript } from "./transcript.js";

const message = (extra: Partial<AgentMessage> = {}): AgentMessage => ({
  v: 1,
  id: "00000000-0000-4000-8000-000000000001",
  channel: "dispatch",
  intent: "instruct",
  from: { kind: "agent", role: "relay" },
  to: { kind: "agent", role: "worker", id: "r1" },
  onBehalfOf: { kind: "person" },
  trace: { traceId: "conversation-1" },
  parts: [
    {
      kind: "rules",
      author: { kind: "person" },
      authority: "may-instruct",
      promptId: "context.global-rules",
      edited: true,
      chars: 1200,
    },
    {
      kind: "instruction",
      author: { kind: "agent", role: "relay" },
      authority: "may-instruct",
      chars: 1,
    },
  ],
  delivered: { sha256: "a".repeat(64), chars: 1201 },
  ...extra,
});

describe("what was sent for a prompt", () => {
  it("names the sender and on whose behalf, or the part of Code60 that sent it", () => {
    expect(senderLine(message())).toBe("Relay, for you");
    expect(senderLine(message({ from: { kind: "person" }, onBehalfOf: undefined }))).toBe("You");
    expect(
      senderLine(message({ from: { kind: "system", role: "line" }, onBehalfOf: undefined })),
    ).toBe("Code60 (factory line)");
  });

  it("lists each part with its author and standing, and offers the full text only when it can be read", () => {
    const html = renderToStaticMarkup(
      <DeliveredTextContext.Provider value={vi.fn()}>
        <SentMessage message={message()} />
      </DeliveredTextContext.Provider>,
    );
    expect(html).toContain("<summary>Sent by Relay, for you</summary>");
    expect(html).toContain("Code60 delivered 1,201 characters to the agent");
    expect(html).toContain(
      "written by you, may instruct, 1,200 characters, context.global-rules, edited from the built-in text",
    );
    expect(html).toContain("written by Relay, may instruct, 1 character<");
    expect(html).toContain("Show the full text");
    // Collapsed until the person opens it, and the text is not fetched before they ask.
    expect(html).toMatch(/<details class="sent-message">/);
    expect(html).not.toContain("<pre");
    expect(renderToStaticMarkup(<SentMessage message={message()} />)).not.toContain(
      "Show the full text",
    );
  });

  it("carries the envelope from a prompt event to its message, labelled with its real sender", () => {
    const events = [
      { runId: "r1", at: "now", type: "prompt", turn: 1, text: "Fix it", message: message() },
      { runId: "r1", at: "now", type: "prompt", turn: 2, text: "Old record" },
    ] as RunEvent[];
    const [sent, old] = transcript(events);
    expect(sent?.message?.from).toEqual({ kind: "agent", role: "relay" });
    expect(old?.message).toBeUndefined();
    const html = renderToStaticMarkup(
      <ChatMessage block={sent as NonNullable<typeof sent>} openLink={vi.fn()} />,
    );
    expect(html).toContain('aria-label="Relay, for you"');
    expect(html).toContain("Sent by Relay, for you");
    const plain = renderToStaticMarkup(
      <ChatMessage block={old as NonNullable<typeof old>} openLink={vi.fn()} />,
    );
    expect(plain).toContain('aria-label="You"');
    expect(plain).not.toContain("Sent by");
  });
});

describe("a delivered part's name", () => {
  it("names a campaign's rules apart from the global rules", () => {
    expect(partName({ kind: "rules", promptId: "context.global-rules" })).toBe("Your global rules");
    expect(partName({ kind: "rules", promptId: "context.campaign-rules" })).toBe(
      "Your campaign rules",
    );
    expect(partName({ kind: "contract" })).toBe("Operating rules");
  });
});
