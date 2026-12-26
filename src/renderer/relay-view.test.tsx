import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, OrchestrationChat } from "../bridge/index.js";
import type { AskPage } from "./ask-store.js";
import { ChatPage } from "./chat-page.js";
import {
  focusOnRequest,
  openInChats,
  RelayView,
  RelayViewContext,
  SidebarRelay,
} from "./relay-view.js";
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
const props = (chats: OrchestrationChat[], page: AskPage | undefined = undefined) => ({
  api,
  chat: chats.find((chat) => chat.kind === "relay"),
  events: [],
  runs: [],
  reviews: [],
  providers: [],
  page,
  active: true,
  focusRequest: 0,
  focusHandled: { current: 0 },
  onOpenInChats: () => {},
  onCopied: () => {},
});
const view = (chats: OrchestrationChat[], page: AskPage | undefined = undefined) =>
  renderToStaticMarkup(<RelayView {...props(chats, page)} />);
const tray = (html: string) => {
  const start = html.indexOf('<section class="queued-messages"');
  return html.slice(start, html.indexOf("</section>", start));
};

describe("RelayView", () => {
  it("is a labelled Primary Sidebar view with Relay and Open in Chats, and no Close", () => {
    const html = view([project, relay]);
    expect(html).toMatch(
      /^<section id="relay-view" class="relay-view" aria-label="Relay" tabindex="-1">/,
    );
    expect(html).toContain('<span class="relay-view-heading">Relay</span>');
    // The conversation's own heading is the view's only one.
    expect(html.match(/<h[1-6][^>]*>Relay<\/h[1-6]>/g)).toHaveLength(1);
    expect(html).toContain("Open in Chats");
    // The sidebar's own panel button hides it; the view has no Close of its own.
    expect(html).not.toContain(">Close<");
    expect(html).not.toContain("ask-drawer");
    expect(html).toContain('class="chat-surface" data-compact="true"');
    expect(html).toContain('aria-label="Message"');
  });

  it("shows Relay's conversation even while the window shows a project chat", () => {
    // The Chats page renders the same ChatPage over the same snapshot, so both stay in step.
    const chats = tray(
      renderToStaticMarkup(
        <ChatPage api={api} chat={relay} events={[]} database={null} active runs={[]} />,
      ),
    );
    const html = tray(view([project, relay]));
    expect(html).toContain("SHARED_QUEUED_TEXT");
    expect(html).toBe(chats);
  });

  it("shows Relay the page that goes with each message as a removable tag", () => {
    const html = view([project, relay], {
      label: "Project: repo",
      page: { kind: "project", project: "/repo" },
    });
    expect(html).toContain('aria-label="Page"');
    expect(html).toContain("Project: repo");
    expect(html).toContain('aria-label="Remove Project: repo"');
  });

  it("still shows before Relay is listed", () => {
    const html = view([project]);
    expect(html).toContain('aria-label="Relay"');
    expect(html).not.toContain("SHARED_QUEUED_TEXT");
  });

  it("takes what it shows from the app, and shows nothing outside it", () => {
    expect(renderToStaticMarkup(<SidebarRelay />)).toBe("");
    const html = renderToStaticMarkup(
      <RelayViewContext.Provider value={props([project, relay])}>
        <SidebarRelay />
      </RelayViewContext.Provider>,
    );
    expect(html).toContain('id="relay-view"');
    expect(html).toContain("SHARED_QUEUED_TEXT");
  });
});

describe("openInChats", () => {
  it("leaves the Relay view and opens Relay as a main tab", async () => {
    const close = vi.fn();
    const notify = vi.fn();
    const openRelay = vi.fn(async () => {});
    openInChats(close, openRelay, notify)();
    expect(close).toHaveBeenCalledOnce();
    expect(openRelay).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(notify).not.toHaveBeenCalled();
  });

  it("says when Relay could not open", async () => {
    const notify = vi.fn();
    openInChats(
      () => {},
      async () => Promise.reject(new Error()),
      notify,
    )();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("Could not open Relay.", "error"));
  });
});

describe("focusOnRequest", () => {
  it("moves focus once per request, and not again when the view mounts anew", () => {
    const textarea = { focus: vi.fn() };
    const root = { current: { querySelector: () => textarea } as unknown as HTMLElement };
    const handled = { current: 0 };
    const runs: (() => void)[] = [];
    const later = (run: () => void) => {
      runs.push(run);
    };
    expect(focusOnRequest(0, handled, root, later)).toBeUndefined();
    expect(runs).toHaveLength(0);
    expect(focusOnRequest(1, handled, root, later)).toBeTypeOf("function");
    runs[0]?.();
    expect(textarea.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(handled.current).toBe(1);
    // A remount with the same count is no new request.
    expect(focusOnRequest(1, handled, root, later)).toBeUndefined();
    expect(runs).toHaveLength(1);
    expect(focusOnRequest(2, handled, root, later)).toBeTypeOf("function");
    expect(runs).toHaveLength(2);
  });
});
