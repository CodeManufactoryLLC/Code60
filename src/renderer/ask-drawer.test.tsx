import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, OrchestrationChat } from "../bridge/index.js";
import { AskDrawer, askDrawerKeyDown } from "./ask-drawer.js";
import { ChatPage } from "./chat-page.js";
import type { ShownState } from "./shown-view.js";

const relay = {
  kind: "relay",
  conversationId: "relay-conv-1",
  generation: 1,
  run: {
    id: "relay-run-1",
    agent: "fake",
    status: "running",
    turns: 1,
    pending: [],
    stopping: false,
    modeChanging: false,
  },
  queued: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      text: "SHARED_QUEUED_TEXT",
      queuedAt: 1,
      state: "held",
    },
  ],
  queueHeld: true,
} as unknown as OrchestrationChat;
const project = { kind: "project", projectId: "p", run: { id: "p-run" } } as OrchestrationChat;
const api = {} as ApplicationClient;
const state = (chats: OrchestrationChat[]) =>
  ({
    snapshot: { chat: project, chats, runs: [], reviews: [], liveIds: [], workers: [] },
    chatEventsByRun: {},
  }) as unknown as ShownState;
const drawer = (
  chats: OrchestrationChat[],
  ask: { view: "assistant" | "relay"; assistant: string | undefined } = {
    view: "relay",
    assistant: undefined,
  },
) =>
  renderToStaticMarkup(
    <AskDrawer
      api={api}
      state={state(chats)}
      ask={ask}
      onView={() => {}}
      assistantSlot={() => {}}
      onClose={() => {}}
      onOpenInChats={() => {}}
      onCopied={() => {}}
    />,
  );
const tray = (html: string) => {
  const start = html.indexOf('<section class="queued-messages"');
  return html.slice(start, html.indexOf("</section>", start));
};

describe("AskDrawer", () => {
  it("is a labelled side sheet with Relay, Open in Chats and Close", () => {
    const html = drawer([project, relay]);
    expect(html).toMatch(
      /^<aside id="ask-drawer" class="ask-drawer" aria-label="Ask" tabindex="-1">/,
    );
    expect(html).toContain('<span class="ask-drawer-heading">Relay</span>');
    // The conversation's own heading is the drawer's only one.
    expect(html.match(/<h[1-6][^>]*>Relay<\/h[1-6]>/g)).toHaveLength(1);
    expect(html).toContain("Open in Chats");
    expect(html).toContain("Close");
    expect(html).toContain('class="chat-surface" data-compact="true"');
    expect(html).toContain('aria-label="Message to orchestrator"');
  });

  it("shows Relay's conversation even while the window shows a project chat", () => {
    // The Chats page renders the same ChatPage over the same snapshot, so both stay in step.
    const chats = tray(
      renderToStaticMarkup(
        <ChatPage api={api} chat={relay} events={[]} database={null} active runs={[]} />,
      ),
    );
    const html = tray(drawer([project, relay]));
    expect(html).toContain("SHARED_QUEUED_TEXT");
    expect(html).toBe(chats);
  });

  it("offers the page's assistant beside Relay, and leaves its place to the page", () => {
    const html = drawer([project, relay], { view: "assistant", assistant: "Spec assistant" });
    expect(html).toContain('aria-label="Ask view"');
    expect(html).toContain("Spec assistant");
    expect(html).toContain(">Relay<");
    expect(html).not.toContain('class="ask-drawer-heading"');
    // The page renders its assistant into this slot; Relay's conversation stays out.
    expect(html).toContain('<div class="ask-drawer-assistant chat-conversations"></div>');
    expect(html).not.toContain('aria-label="Message to orchestrator"');
    // Open in Chats is Relay's, so it leaves with Relay.
    expect(html).not.toContain("Open in Chats");
  });

  it("shows Relay under the switch once Relay is chosen", () => {
    const html = drawer([project, relay], { view: "relay", assistant: "Spec assistant" });
    expect(html).toContain('aria-label="Ask view"');
    expect(html).toContain('aria-label="Message to orchestrator"');
    expect(html).not.toContain("ask-drawer-assistant");
    expect(html).toContain("Open in Chats");
  });

  it("still opens before Relay is listed", () => {
    const html = drawer([project]);
    expect(html).toContain('aria-label="Ask"');
    expect(html).not.toContain("SHARED_QUEUED_TEXT");
  });
});

describe("askDrawerKeyDown", () => {
  const event = (key: string, inside: string | null = null) => ({
    key,
    defaultPrevented: false,
    preventDefault: vi.fn(),
    isComposing: false,
    target: {
      closest: (selector: string) => (inside && selector.includes(inside) ? {} : null),
      getAttribute: () => null,
    } as unknown as EventTarget,
  });

  it("closes on Escape and consumes it", () => {
    const close = vi.fn();
    const pressed = event("Escape");
    askDrawerKeyDown(pressed, close);
    expect(close).toHaveBeenCalledOnce();
    expect(pressed.preventDefault).toHaveBeenCalled();
  });

  it("leaves other keys and a menu's Escape alone", () => {
    const close = vi.fn();
    const enter = event("Enter");
    askDrawerKeyDown(enter, close);
    askDrawerKeyDown(event("Escape", "menu"), close);
    expect(close).not.toHaveBeenCalled();
    expect(enter.preventDefault).not.toHaveBeenCalled();
  });

  it("ignores an event with no target", () => {
    const close = vi.fn();
    askDrawerKeyDown({ ...event("Escape"), target: null }, close);
    expect(close).not.toHaveBeenCalled();
  });
});
