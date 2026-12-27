import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChatMessage, sameMessage } from "./chat-message.js";

describe("shared chat presentation", () => {
  it("renders safe assistant Markdown and exact-source Copy in an accessible article", () => {
    const html = renderToStaticMarkup(
      <ChatMessage
        block={{ key: "reply", type: "message", text: "**Answer** <script>unsafe()</script>" }}
        openLink={vi.fn()}
      />,
    );
    expect(html).toContain('class="event message"');
    expect(html).toContain('aria-label="Assistant"');
    expect(html).toContain("<strong>Answer</strong>");
    expect(html).not.toContain("<script>");
    expect(html).toContain('aria-label="Copy message"');
    expect(html).toMatch(/<div data-slot="bubble-content" data-variant="agent"/);
    expect(html).toContain('agent-message-bubble"><div class="chat-markdown">');
    expect(html).toMatch(/<\/div><\/div><div class="message-copy">/);
  });
  it("keeps prompts literal, with optional highlighting, search identity and actions", () => {
    const html = renderToStaticMarkup(
      <ChatMessage
        block={{ key: "prompt", type: "prompt", text: "$review **raw** <unsafe>" }}
        prompt={<mark>$review</mark>}
        eventIndex="12"
        tabIndex={-1}
        className="search-match"
        actions={<button type="button">Undo</button>}
        openLink={vi.fn()}
      />,
    );
    expect(html).toContain('class="event prompt search-match"');
    expect(html).toContain('aria-label="You"');
    expect(html).toContain('data-event-index="12"');
    expect(html).toContain("<mark>$review</mark>");
    expect(html).toContain(">Undo</button>");
    const literal = renderToStaticMarkup(
      <ChatMessage
        block={{ key: "prompt", type: "prompt", text: "**raw** <unsafe>" }}
        openLink={vi.fn()}
      />,
    );
    expect(literal).toContain("**raw** &lt;unsafe&gt;");
    expect(literal).toContain('data-variant="human"');
  });
  it("skips a row whose rebuilt block shows the same message, and renders one that changed", () => {
    const openLink = vi.fn();
    const row = (text: string, extra: object = {}) => ({
      block: { key: "4", type: "message" as const, text },
      openLink,
      ...extra,
    });
    expect(sameMessage(row("A reply"), row("A reply"))).toBe(true);
    expect(sameMessage(row("A reply"), row("A reply grows"))).toBe(false);
    expect(sameMessage(row("A reply"), row("A reply", { className: "search-match" }))).toBe(false);
    expect(sameMessage(row("A reply", { visible: true }), row("A reply"))).toBe(false);

    // Fresh prompt/action elements with identical type and props still skip re-rendering.
    const onClick = vi.fn();
    const commands = [{ id: "1", name: "review", title: "Review", body: "" }];
    expect(
      sameMessage(
        row("$review", {
          prompt: <mark title="cmd">{commands[0]?.name}</mark>,
          actions: (
            <button type="button" disabled={false} onClick={onClick}>
              Undo
            </button>
          ),
        }),
        row("$review", {
          prompt: <mark title="cmd">{commands[0]?.name}</mark>,
          actions: (
            <button type="button" disabled={false} onClick={onClick}>
              Undo
            </button>
          ),
        }),
      ),
    ).toBe(true);
    expect(
      sameMessage(
        row("$review", {
          actions: (
            <button type="button" disabled={false} onClick={onClick}>
              Undo
            </button>
          ),
        }),
        row("$review", {
          actions: (
            <button type="button" disabled={true} onClick={onClick}>
              Undo
            </button>
          ),
        }),
      ),
    ).toBe(false);
    expect(
      sameMessage(
        row("$review", { prompt: <mark>a</mark> }),
        row("$review", { prompt: <span>a</span> }),
      ),
    ).toBe(false);
    expect(
      sameMessage(row("$review", { prompt: <mark>a</mark> }), row("$review", { prompt: "a" })),
    ).toBe(false);
    expect(
      sameMessage(
        row("A reply", { bylineIcon: { url: "/fox.svg", mark: "handle" as const } }),
        row("A reply", { bylineIcon: { url: "/fox.svg", mark: "handle" as const } }),
      ),
    ).toBe(true);
    expect(
      sameMessage(
        row("A reply", { bylineIcon: { url: "/fox.svg", mark: "handle" as const } }),
        row("A reply"),
      ),
    ).toBe(false);

    const withByline = renderToStaticMarkup(
      <ChatMessage
        block={{ key: "reply", type: "message", text: "Hello" }}
        bylineIcon={{ url: "/fox.svg", mark: "handle" }}
        openLink={vi.fn()}
      />,
    );
    expect(withByline).toContain('class="chat-agent-byline"');
    expect(withByline).toContain('src="/fox.svg"');
    expect(withByline).toMatch(
      /class="chat-agent-byline"[\s\S]*class="message-copy"[\s\S]*agent-message-bubble/,
    );
    expect(withByline).not.toMatch(/agent-message-bubble[\s\S]*class="message-copy"/);
  });
  it("omits Copy and time while a prompt is only a local echo", () => {
    const html = renderToStaticMarkup(
      <ChatMessage
        block={{ key: "pending", type: "prompt", text: "Sending this" }}
        copyable={false}
        openLink={vi.fn()}
      />,
    );
    expect(html).toContain("Sending this");
    expect(html).not.toContain("message-copy");
  });
});
