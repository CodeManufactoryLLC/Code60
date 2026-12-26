import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  keepView,
  PrimarySidebar,
  type PrimarySidebarView,
  placeView,
  recordScroll,
  restoreScroll,
  type ScrollElement,
  shownView,
} from "./primary-sidebar.js";
import {
  type PrimarySidebarViewContext,
  primarySidebarViews,
  shownSidebarView,
} from "./primary-sidebar-views.js";

/** An element that scrolls no further than `max`, as a real one clamps its offsets. */
function scroller(
  children: ScrollElement[] = [],
  shadow: ScrollElement[] | undefined = undefined,
  max: () => number = () => Number.POSITIVE_INFINITY,
): ScrollElement {
  let top = 0;
  let left = 0;
  return {
    get scrollTop() {
      return top;
    },
    set scrollTop(value) {
      top = Math.min(value, max());
    },
    get scrollLeft() {
      return left;
    },
    set scrollLeft(value) {
      left = Math.min(value, max());
    },
    children,
    shadowRoot: shadow ? { children: shadow } : null,
  };
}

const views = {
  first: { render: (context: string) => <p>first {context}</p> },
  second: { needsDatabase: true, render: (context: string) => <p>second {context}</p> },
} satisfies Record<string, PrimarySidebarView<string>>;

afterEach(() => vi.unstubAllGlobals());

describe("the Primary Sidebar's views", () => {
  it("shows the chosen view, or the first one when the chosen one needs a missing database", () => {
    expect(shownView(views, "second", "/db")).toBe("second");
    expect(shownView(views, "second", null)).toBe("first");
    expect(shownView(views, "first", null)).toBe("first");
  });

  it("keeps every view shown so far, in the order first shown", () => {
    const one = keepView([], "first");
    expect(one).toEqual(["first"]);
    expect(keepView(one, "first")).toBe(one);
    expect(keepView(one, "second")).toEqual(["first", "second"]);
  });

  it("has Chat History then Campaigns, each a section of the chat history, then Projects and Search", () => {
    expect(Object.keys(primarySidebarViews)).toEqual([
      "chats",
      "campaigns",
      "projects",
      "search",
      "relay",
      "settings",
    ]);
    const context: PrimarySidebarViewContext = {
      history: (section) => <span>{section}</span>,
      projects: () => <span>projects</span>,
      search: () => <span>search</span>,
      relay: () => <span>relay</span>,
      settings: () => <span>settings</span>,
    };
    const shown = (id: keyof typeof primarySidebarViews) =>
      renderToStaticMarkup(<div>{primarySidebarViews[id].render(context)}</div>);
    expect(shown("chats")).toBe("<div><span>chats</span></div>");
    expect(shown("campaigns")).toBe("<div><span>campaigns</span></div>");
    expect(shownSidebarView("campaigns", "/db")).toBe("campaigns");
    expect(shownSidebarView("campaigns", null)).toBe("chats");
    expect(shown("search")).toBe("<div><span>search</span></div>");
    // Search reads the database's saved conversations, so it needs one.
    expect(shownSidebarView("search", "/db")).toBe("search");
    expect(shownSidebarView("search", null)).toBe("chats");
  });

  it("has Projects after Campaigns, the project list, which needs a database", () => {
    const keys = Object.keys(primarySidebarViews);
    expect(keys.indexOf("projects")).toBe(keys.indexOf("campaigns") + 1);
    const context: PrimarySidebarViewContext = {
      history: (section) => <span>{section}</span>,
      projects: () => <span>project list</span>,
      search: () => null,
      relay: () => <span>relay</span>,
      settings: () => null,
    };
    expect(renderToStaticMarkup(<div>{primarySidebarViews.projects.render(context)}</div>)).toBe(
      "<div><span>project list</span></div>",
    );
    expect(shownSidebarView("projects", "/db")).toBe("projects");
    expect(shownSidebarView("projects", null)).toBe("chats");
    // Choosing it from the Activity Bar changes only the sidebar.
    expect(primarySidebarViews.projects.leavesTab).toBe(true);
  });

  it("has a Settings view last, shown with or without a database, that leaves the shown tab alone", () => {
    expect(Object.keys(primarySidebarViews).at(-1)).toBe("settings");
    const settings = primarySidebarViews.settings;
    expect(settings.needsDatabase).toBeFalsy();
    // Choosing it from the Activity Bar changes only the sidebar (O3).
    expect(settings.leavesTab).toBe(true);
    expect(primarySidebarViews.chats.leavesTab).toBeFalsy();
    const context: PrimarySidebarViewContext = {
      history: (section) => <span>{section}</span>,
      projects: () => null,
      search: () => null,
      settings: () => <span>settings list</span>,
      relay: () => null,
    };
    expect(renderToStaticMarkup(<div>{settings.render(context)}</div>)).toBe(
      "<div><span>settings list</span></div>",
    );
    expect(shownSidebarView("settings", null)).toBe("settings");
  });

  it("has Relay, Relay's chat, which shows without a database and is never the fallback", () => {
    expect(Object.keys(primarySidebarViews)).toContain("relay");
    expect(Object.keys(primarySidebarViews)[0]).toBe("chats");
    const context: PrimarySidebarViewContext = {
      history: (section) => <span>{section}</span>,
      projects: () => <span>project list</span>,
      search: () => null,
      relay: () => <span>relay chat</span>,
      settings: () => null,
    };
    expect(renderToStaticMarkup(<div>{primarySidebarViews.relay.render(context)}</div>)).toBe(
      "<div><span>relay chat</span></div>",
    );
    expect(shownSidebarView("relay", null)).toBe("relay");
    // Choosing it from the Activity Bar changes only the sidebar (O3).
    expect(primarySidebarViews.relay.leavesTab).toBe(true);
  });
});

describe("a hidden view's scroll positions", () => {
  it("records every scrolled element, inside shadow roots too", () => {
    const inner = scroller();
    const shadowed = scroller();
    const still = scroller();
    const root = scroller([inner, still, scroller([], [shadowed])]);
    inner.scrollTop = 120;
    shadowed.scrollLeft = 8;
    expect(recordScroll(root)).toEqual([
      { element: inner, top: 120, left: 0 },
      { element: shadowed, top: 0, left: 8 },
    ]);
  });

  it("restores them, and says when one could not reach its old place yet", () => {
    const roomy = scroller();
    const short = scroller([], undefined, () => 40);
    expect(restoreScroll([{ element: roomy, top: 90, left: 0 }])).toBe(true);
    expect(roomy.scrollTop).toBe(90);
    expect(restoreScroll([{ element: short, top: 90, left: 0 }])).toBe(false);
    expect(short.scrollTop).toBe(40);
  });

  it("puts a view in its slot, restores its scroll, and records it again as it hides", () => {
    const list = scroller();
    const node = Object.assign(scroller([list]), { remove: vi.fn() });
    const slot = { append: vi.fn() };
    const saved = { current: [{ element: list, top: 30, left: 0 }] as const };
    const later = vi.fn();
    const hide = placeView({ slot, node, saved, later });
    expect(slot.append).toHaveBeenCalledWith(node);
    expect(list.scrollTop).toBe(30);
    expect(later).not.toHaveBeenCalled();
    list.scrollTop = 75;
    hide();
    expect(node.remove).toHaveBeenCalledOnce();
    expect(saved.current).toEqual([{ element: list, top: 75, left: 0 }]);
  });

  it("tries again on the next frame when the content was still too short", () => {
    let max = 10;
    const list = scroller([], undefined, () => max);
    const node = Object.assign(scroller([list]), { remove: vi.fn() });
    let frame: (() => void) | undefined;
    placeView({
      slot: { append: () => {} },
      node,
      saved: { current: [{ element: list, top: 50, left: 0 }] },
      later: (run) => {
        frame = run;
      },
    });
    expect(list.scrollTop).toBe(10);
    max = 100;
    frame?.();
    expect(list.scrollTop).toBe(50);
  });
});

describe("the Primary Sidebar", () => {
  const render = (active: keyof typeof views, width?: string) => {
    vi.stubGlobal("localStorage", { getItem: () => width ?? null, setItem: () => {} });
    return renderToStaticMarkup(<PrimarySidebar active={active} views={views} context="ctx" />);
  };

  it("shows only the chosen view, in the rail every view shares", () => {
    const html = render("first");
    expect(html).toMatch(
      /^<div class="chat-history-rail primary-sidebar" data-primary-sidebar="first"/,
    );
    expect(html).toContain('<div class="primary-sidebar-view" data-primary-sidebar-view="first">');
    expect(html).toContain("<p>first ctx</p>");
    expect(html).not.toContain("second");
    expect(render("second")).not.toContain("first ");
  });

  it("gives every view the same width and resize handle", () => {
    const html = render("second", "300");
    expect(html).toContain("--chat-history-width:300px");
    expect(html).toContain('aria-label="Resize sidebar"');
    expect(html).toContain('aria-valuenow="300"');
  });
});

describe("the Primary Sidebar in a browser", () => {
  it("keeps each view in a node of its own, outside the slot until it shows", async () => {
    vi.resetModules();
    vi.doMock("react-dom", async (original) => ({
      ...(await original<typeof import("react-dom")>()),
      createPortal: (children: ReactNode) => <template>{children}</template>,
    }));
    const nodes: { className: string; dataset: Record<string, string> }[] = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const node = { className: "", dataset: {} };
        nodes.push(node);
        return node;
      },
    });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    const { PrimarySidebar: Browser } = await import("./primary-sidebar.js");
    const html = renderToStaticMarkup(<Browser active="first" views={views} context="ctx" />);
    expect(html).toContain('<div class="primary-sidebar-slot"><template><p>first');
    expect(nodes).toEqual([
      { className: "primary-sidebar-view", dataset: { primarySidebarView: "first" } },
    ]);
    vi.doUnmock("react-dom");
  });
});
