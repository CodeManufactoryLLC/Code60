import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, OrchestrationChat } from "../bridge/index.js";
import {
  AskDrawer,
  askDrawerKeyDown,
  closesDrawer,
  drawerLifecycle,
  openInChats,
} from "./ask-drawer.js";
import type { AskState } from "./ask-store.js";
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
    snapshot: {
      chat: project,
      chats,
      runs: [],
      reviews: [],
      liveIds: [],
      workers: [],
      database: "/data/code60.sqlite",
    },
    chatEventsByRun: {},
  }) as unknown as ShownState;
const SPEC = "00000000-0000-4000-8000-000000000002";
const specChat = {
  kind: "project",
  projectId: "p",
  spec: { id: SPEC },
  title: "JSON output",
  run: {
    id: "spec-run",
    agent: "fake",
    status: "idle",
    turns: 1,
    pending: [],
    stopping: false,
    modeChanging: false,
  },
} as unknown as OrchestrationChat;
const specPage = {
  label: "Spec: JSON output",
  page: { kind: "spec" as const, project: "/repo", specId: SPEC },
};
const drawer = (
  chats: OrchestrationChat[],
  ask: Pick<AskState, "page" | "chat"> = { page: undefined },
) =>
  renderToStaticMarkup(
    <AskDrawer
      api={api}
      state={state(chats)}
      ask={ask}
      onClose={() => {}}
      onOpenInChats={() => {}}
      onChoose={() => {}}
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
    expect(html).toContain('aria-label="Message"');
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

  it("shows Relay the page that goes with each message as a removable tag, and no page buttons", () => {
    const html = drawer([project, relay], {
      page: { label: "Spec: new", page: { kind: "spec", project: "/repo" } },
    });
    expect(html).toContain('aria-label="Page"');
    expect(html).toContain("Spec: new");
    expect(html).toContain('aria-label="Remove Spec: new"');
    // The page's own steps, such as Approve, stay on the page beside the drawer.
    expect(html).not.toContain("Approve");
    // With no Work Owner open there is nothing to switch to.
    expect(html).not.toContain('id="ask-drawer-chat"');
  });

  it("shows a spec's Work Owner on its page, with a menu back to Relay", () => {
    const html = drawer([project, relay, specChat], { page: specPage });
    expect(html).toContain('id="ask-drawer-chat"');
    expect(html).toContain("JSON output");
    expect(html).not.toContain("SHARED_QUEUED_TEXT");
    // The spec's Work Owner knows its spec: no page tag goes with its messages.
    expect(html).not.toContain('aria-label="Remove Spec: JSON output"');
  });

  it("shows the chat the person picked, Relay included, over the page's own", () => {
    const html = drawer([project, relay, specChat], { page: specPage, chat: "relay-conv-1" });
    expect(html).toContain("SHARED_QUEUED_TEXT");
    const spec = drawer([project, relay, specChat], { page: undefined, chat: "spec-run" });
    expect(spec).not.toContain("SHARED_QUEUED_TEXT");
    expect(spec).toContain('id="ask-drawer-chat"');
  });

  it("takes messages in a spec's Work Owner: a project chat writes through the database", () => {
    const html = drawer([project, relay, specChat], { page: specPage });
    const box = html.slice(html.indexOf("<textarea"), html.indexOf("</textarea>"));
    expect(box).toContain('aria-label="Message"');
    expect(box).not.toContain("disabled");
  });

  it("offers to start a spec's Work Owner when it has none, whether or not its project is open", () => {
    const html = drawer([project, relay], { page: specPage });
    expect(html).toContain("This spec has no Work Owner yet.");
    expect(html).toContain("Start Work Owner");
    expect(html).not.toContain("Open in Chats");
    // Not Relay: the drawer is about the spec, and Start Work Owner is not held back.
    expect(html).toContain('<span class="ask-drawer-heading">Work Owner</span>');
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Start Work Owner/);
  });

  it("shows a Factory build's Work Owner on the build's page", () => {
    const html = drawer([project, relay, specChat], {
      page: {
        label: "Workflow: build",
        page: { kind: "workflow", project: "/repo", workflowId: SPEC },
        specId: SPEC,
      },
    });
    expect(html).not.toContain("SHARED_QUEUED_TEXT");
    expect(html).toContain('id="ask-drawer-chat"');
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

  it("is the drawer's keydown handler", () => {
    const close = vi.fn();
    closesDrawer(close)(event("Escape"));
    expect(close).toHaveBeenCalledOnce();
  });

  it("leaves other keys and a menu's Escape alone", () => {
    const close = vi.fn();
    const enter = event("Enter");
    askDrawerKeyDown(enter, close);
    askDrawerKeyDown(event("Escape", "menu"), close);
    expect(close).not.toHaveBeenCalled();
    expect(enter.preventDefault).not.toHaveBeenCalled();
  });

  it("listens for Escape on the drawer itself, and stops once the drawer goes", () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const element = {
      addEventListener: vi.fn((type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      ),
      removeEventListener: vi.fn(),
      querySelector: () => null,
      contains: () => false,
      focus: vi.fn(),
    };
    const frames = { request: vi.fn(() => 1), cancel: vi.fn() };
    const close = vi.fn();
    const stop = drawerLifecycle(
      element as unknown as HTMLElement,
      close,
      { activeElement: null, body: null } as unknown as Document,
      frames,
    );
    listeners.get("keydown")?.(event("Escape"));
    expect(close).toHaveBeenCalledOnce();
    stop();
    expect(element.removeEventListener).toHaveBeenCalledWith("keydown", listeners.get("keydown"));
    expect(frames.cancel).toHaveBeenCalledWith(1);
  });

  it("ignores an event with no target", () => {
    const close = vi.fn();
    askDrawerKeyDown({ ...event("Escape"), target: null }, close);
    expect(close).not.toHaveBeenCalled();
  });
});

describe("openInChats", () => {
  it("closes the drawer and opens Relay on the Chats page", async () => {
    const close = vi.fn();
    const notify = vi.fn();
    const openRelay = vi.fn(async () => {});
    openInChats(close, openRelay, notify)();
    expect(close).toHaveBeenCalledOnce();
    expect(openRelay).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(notify).not.toHaveBeenCalled();
  });

  it("opens a spec's Work Owner by its ID", async () => {
    const open = vi.fn(async () => {});
    openInChats(() => {}, open, vi.fn())("spec-run");
    expect(open).toHaveBeenCalledWith("spec-run");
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
