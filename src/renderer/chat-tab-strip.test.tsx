import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ChatTabStrip, stripFocusTarget } from "./chat-tab-strip.js";
import { TAB_DRAG_MIMES } from "./tab-drag.js";

// The strip is called as a function here, outside a render, so its hooks are stubbed.
const announce = vi.hoisted(() => vi.fn());
const setDragView = vi.hoisted(() => vi.fn());
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: (initial: unknown) => ({ current: initial }),
  useState: (initial: unknown) => [initial, typeof initial === "string" ? announce : setDragView],
}));

type StripProps = Parameters<typeof ChatTabStrip>[0];
const handlers = () => ({
  onTab: vi.fn(),
  onKeepTab: vi.fn(),
  onCloseTab: vi.fn(),
  onMoveTab: vi.fn(),
  onDocument: vi.fn(),
  onCloseDocument: vi.fn(),
  onMoveDocument: vi.fn(),
  onBlank: vi.fn(),
  onCloseBlank: vi.fn(),
  onNewTab: vi.fn(),
});
const props = (change: Partial<StripProps> = {}): StripProps => ({
  tabs: [
    { id: "a", kind: "chat", label: "Plan", kept: true },
    { id: "b", kind: "chat", label: "Build", kept: false },
  ],
  documents: [
    { id: 1, label: "Write the export", title: "Write the export", icon: "task--tools" },
    { id: 2, label: "one.txt", title: "src/one.txt", icon: "document" },
  ],
  selected: { kind: "tab", id: "b" },
  ...handlers(),
  ...change,
});
type AnyProps = Record<string, unknown> & { children?: ReactNode };
function elements(node: ReactNode): ReactElement<AnyProps>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<AnyProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}
const find = (value: StripProps, match: (props: AnyProps) => boolean) => {
  const found = elements(ChatTabStrip(value)).find((element) => match(element.props));
  if (!found) throw new Error("No such element");
  return found.props as Record<string, (...values: unknown[]) => void>;
};

it("tracks selection in the current layout and forgets a closed tab's position", () => {
  const tab = (left: number) => {
    const properties = new Map<string, string>();
    return {
      left,
      isConnected: true,
      getBoundingClientRect() {
        return { left: this.left };
      },
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        removeProperty: (name: string) => properties.delete(name),
      },
      origin: () => properties.get("--selection-origin"),
    };
  };
  const select = find(props(), (p) => p["data-selected"] === true).ref;
  if (!select) throw new Error("Selected tab has no indicator ref");
  const first = tab(0);
  const second = tab(180);
  select(first);
  select(null);
  first.left = -20;
  select(second);
  expect(second.origin()).toBe("-200px");
  select(second);
  expect(second.origin()).toBe("-200px");
  select(first);
  expect(first.origin()).toBe("200px");
  first.isConnected = false;
  select(second);
  expect(second.origin()).toBeUndefined();
});

it("lists open chats, then campaign documents, and marks what fills the work area", () => {
  const html = renderToStaticMarkup(<ChatTabStrip {...props()} />);
  expect(html.indexOf("Plan")).toBeLessThan(html.indexOf("Write the export"));
  expect(html).toMatch(/data-selected="true" data-preview="true"><button[^>]*data-chat-tab="b"/);
  expect(html).toMatch(/aria-selected="true" tabindex="0" data-chat-tab="b"/);
  expect(html).toMatch(/aria-selected="false" tabindex="-1" data-chat-tab="a"/);
  expect(html).toContain('title="Build (preview; double-click to keep this tab)"');
  expect(html).toContain('title="Plan"');
  expect(html).toContain('aria-label="Close one.txt"');
  expect(html).toContain('aria-label="Close Write the export"');
  expect(html).toContain('aria-label="New tab"');
  expect(html).toContain('title="New tab: open a chat"');
  // The New tab is listed only once open.
  expect(html).not.toContain("data-blank-tab");
});

it("lists the open New tab last among the tabs, selected when it fills the work area", () => {
  const html = renderToStaticMarkup(
    <ChatTabStrip {...props({ blank: true, selected: { kind: "blank" }, owner: "b" })} />,
  );
  expect(html.indexOf("one.txt")).toBeLessThan(html.indexOf("data-blank-tab"));
  expect(html).toMatch(/aria-selected="true" tabindex="0" data-blank-tab=""/);
  expect(html).toContain('aria-label="Close New tab"');
  expect(html).toMatch(/data-owner="true" data-preview="true"><button[^>]*data-chat-tab="b"/);
  const value = props({ blank: true });
  find(value, (p) => p["data-blank-tab"] === "").onClick?.();
  find(value, (p) => p["aria-label"] === "Close New tab").onClick?.();
  expect(value.onBlank).toHaveBeenCalledOnce();
  expect(value.onCloseBlank).toHaveBeenCalledOnce();
});

it("shows a working chat's spotlight on its tab's title, on the tab on show too, with no slot", () => {
  const html = renderToStaticMarkup(
    <ChatTabStrip
      {...props({
        tabs: [
          { id: "a", kind: "chat", label: "Plan", kept: true, working: true },
          { id: "b", kind: "chat", label: "Build", kept: true, working: false },
          { id: "c", kind: "chat", label: "Ship", kept: true, working: true },
        ],
        selected: { kind: "tab", id: "a" },
      })}
    />,
  );
  expect(html).not.toContain("agent-working-slot");
  // The tab on show keeps it while its chat works, and says so in words.
  expect(html).toMatch(
    /aria-selected="true"[^>]*data-chat-tab="a"[^>]*aria-description="Working"[^>]*><svg[^>]*>.*?<span class="chat-tab-label" data-spotlight="own">Plan<\/span>/,
  );
  expect(html).toMatch(
    /aria-selected="false"[^>]*data-chat-tab="c"[^>]*aria-description="Working"[^>]*><svg[^>]*>.*?<span class="chat-tab-label" data-spotlight="own">Ship<\/span>/,
  );
  // An idle chat's title is as it always is.
  const idle =
    /data-chat-tab="b"([^>]*)><svg[^>]*>.*?<span class="chat-tab-label">Build<\/span>/.exec(html);
  expect(idle?.[1]).not.toContain("aria-description");
});

it("replaces the generic chat icon with the origami figure or Work Owner flag when iconUrl is provided", () => {
  const html = renderToStaticMarkup(
    <ChatTabStrip
      {...props({
        tabs: [
          {
            id: "a",
            kind: "chat",
            label: "Work Owner",
            kept: true,
            iconUrl: "/icons/location.svg",
          },
          { id: "b", kind: "chat", label: "Subagent", kept: true, iconUrl: "/icons/fox-blue.svg" },
          { id: "c", kind: "chat", label: "Relay", kept: true },
        ],
      })}
    />,
  );
  expect(html).toMatch(
    /data-chat-tab="a"[^>]*><img class="chat-tab-icon" src="\/icons\/location\.svg" alt="" width="16" height="16" draggable="false"\/><span class="chat-tab-label">Work Owner<\/span>/,
  );
  expect(html).toMatch(
    /data-chat-tab="b"[^>]*><img class="chat-tab-icon" src="\/icons\/fox-blue\.svg" alt="" width="16" height="16" draggable="false"\/><span class="chat-tab-label">Subagent<\/span>/,
  );
  expect(html).toMatch(
    /data-chat-tab="c"[^>]*><svg[^>]*>.*<span class="chat-tab-label">Relay<\/span>/,
  );
});

it("selects a document, leaves out what has nothing to offer, and can close the last tab", () => {
  const html = renderToStaticMarkup(
    <ChatTabStrip
      {...props({
        tabs: [{ id: "a", kind: "chat", label: "Plan", kept: true }],
        documents: [],
        selected: undefined,
        onNewTab: undefined,
      })}
    />,
  );
  expect(html).not.toContain("chat-tab-divider");
  expect(html).toContain('aria-label="Close Plan"');
  expect(html).not.toContain('aria-label="New tab"');
  const shown = renderToStaticMarkup(
    <ChatTabStrip {...props({ selected: { kind: "document", id: 2 }, owner: "b" })} />,
  );
  expect(shown).toMatch(/aria-selected="true" tabindex="0" data-document-tab="2"/);
  expect(shown).toMatch(/aria-selected="false" tabindex="-1" data-chat-tab="b"/);
  expect(shown).toMatch(/data-owner="true" data-preview="true"><button[^>]*data-chat-tab="b"/);
});

it("lists page tabs among the chats, with their page icon, and no tab at all", () => {
  const value = props({
    tabs: [
      { id: "a", kind: "chat", label: "Plan", kept: true },
      {
        id: "page:settings:appearance",
        kind: "page",
        label: "Appearance",
        kept: false,
        icon: "settings",
      },
    ],
    selected: { kind: "tab", id: "page:settings:appearance" },
  });
  const html = renderToStaticMarkup(<ChatTabStrip {...value} />);
  expect(html).toMatch(
    /data-selected="true" data-preview="true"><button[^>]*aria-selected="true" tabindex="0" data-page-tab="page:settings:appearance"/,
  );
  expect(html).toContain('title="Appearance (preview; double-click to keep this tab)"');
  expect(html.indexOf("Plan")).toBeLessThan(html.indexOf("Appearance"));
  expect(html).not.toContain("data-spotlight");
  expect(html).toContain('aria-label="Close Appearance"');
  find(value, (p) => p["data-page-tab"] === "page:settings:appearance").onClick?.();
  find(value, (p) => p["aria-label"] === "Close Appearance").onClick?.();
  expect(value.onTab).toHaveBeenCalledWith("page:settings:appearance");
  expect(value.onCloseTab).toHaveBeenCalledWith("page:settings:appearance");
  // With every tab closed the strip keeps only its New tab button.
  const none = renderToStaticMarkup(
    <ChatTabStrip {...props({ tabs: [], documents: [], selected: undefined })} />,
  );
  expect(none).not.toContain('role="tab"');
  expect(none).toContain('aria-label="New tab"');
});

it("reports each choice to its owner", () => {
  const value = props();
  find(value, (p) => p["data-chat-tab"] === "a").onClick?.();
  find(value, (p) => p["data-chat-tab"] === "b").onDoubleClick?.();
  find(value, (p) => p["aria-label"] === "Close Plan").onClick?.();
  find(value, (p) => p["data-document-tab"] === 2).onClick?.();
  find(value, (p) => p["aria-label"] === "Close one.txt").onClick?.();
  find(value, (p) => p.className === "chat-tab-add").onClick?.();
  expect(value.onTab).toHaveBeenCalledWith("a");
  expect(value.onKeepTab).toHaveBeenCalledWith("b");
  expect(value.onCloseTab).toHaveBeenCalledWith("a");
  expect(value.onDocument).toHaveBeenCalledWith(2);
  expect(value.onCloseDocument).toHaveBeenCalledWith(2);
  expect(value.onNewTab).toHaveBeenCalledOnce();
});

it("moves focus with the arrow keys and closes the focused tab with Delete", () => {
  expect(stripFocusTarget("ArrowRight", 2, 3)).toBe(0);
  expect(stripFocusTarget("ArrowLeft", 0, 3)).toBe(2);
  expect(stripFocusTarget("Home", 2, 3)).toBe(0);
  expect(stripFocusTarget("End", 0, 3)).toBe(2);
  expect(stripFocusTarget("a", 0, 3)).toBeUndefined();
  expect(stripFocusTarget("End", 0, 0)).toBeUndefined();

  const value = props();
  const tab = (attributes: Record<string, string>) => ({
    focus: vi.fn(),
    getAttribute: (name: string) => attributes[name] ?? null,
  });
  const tabs = [
    tab({ role: "tab", "data-chat-tab": "a" }),
    tab({ role: "tab", "data-document-tab": "1" }),
    tab({ role: "tab", "data-document-tab": "2" }),
    tab({ role: "tab", "data-blank-tab": "" }),
  ];
  const press = (key: string, target: unknown, altKey = false) => {
    const event = {
      key,
      altKey,
      target,
      currentTarget: { querySelectorAll: () => tabs },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    find(value, (p) => p.role === "tablist").onKeyDown?.(event);
    return event;
  };
  expect(press("ArrowRight", tabs[0]).preventDefault).toHaveBeenCalled();
  expect(tabs[1]?.focus).toHaveBeenCalled();
  expect(press("Enter", tabs[0]).preventDefault).not.toHaveBeenCalled();
  expect(press("ArrowRight", tab({ role: "button" })).preventDefault).not.toHaveBeenCalled();
  press("Delete", tabs[0]);
  press("Delete", tabs[1]);
  press("Delete", tabs[2]);
  press("Delete", tabs[3]);
  expect(value.onCloseBlank).toHaveBeenCalledOnce();
  expect(value.onCloseTab).toHaveBeenCalledWith("a");
  expect(vi.mocked(value.onCloseDocument).mock.calls).toEqual([[1], [2]]);
  // Alt+Left/Right reorders a chat or page tab among those tabs, a document among documents,
  // and stops at either end.
  press("ArrowRight", tabs[0], true);
  press("ArrowRight", tabs[1], true);
  press("ArrowLeft", tabs[1], true);
  press("ArrowRight", tabs[2], true);
  expect(value.onMoveTab).toHaveBeenCalledWith("a", 1);
  expect(vi.mocked(value.onMoveDocument).mock.calls).toEqual([[1, 1]]);
  expect(announce).toHaveBeenLastCalledWith("Tab moved to position 2 of 2.");
  // The last tab closes too.
  const single = props({ tabs: [{ id: "a", kind: "chat", label: "Plan", kept: true }] });
  find(single, (p) => p.role === "tablist").onKeyDown?.({
    key: "Delete",
    altKey: false,
    target: tabs[0],
    currentTarget: { querySelectorAll: () => tabs },
    preventDefault: vi.fn(),
  });
  expect(single.onCloseTab).toHaveBeenCalledWith("a");
});

it("reorders chat/page tabs and campaign documents via drag and drop within their own group", () => {
  const value = props();
  const strip = find(value, (p) => p.className === "chat-tab-strip");
  const currentTarget = {
    querySelectorAll: (selector: string) =>
      selector.includes('"tab"') || selector.includes('"document"')
        ? [
            { getBoundingClientRect: () => ({ left: 0, width: 100 }) },
            { getBoundingClientRect: () => ({ left: 100, width: 100 }) },
          ]
        : [],
  };

  strip.onDrop?.({
    clientX: 160,
    currentTarget,
    dataTransfer: {
      types: [TAB_DRAG_MIMES.tab],
      getData: (mime: string) => (mime === TAB_DRAG_MIMES.tab ? "a" : ""),
    },
    preventDefault: vi.fn(),
  });
  expect(value.onMoveTab).toHaveBeenCalledWith("a", 1);
  expect(announce).toHaveBeenLastCalledWith("Tab moved to position 2 of 2.");

  strip.onDrop?.({
    clientX: 20,
    currentTarget,
    dataTransfer: {
      types: [TAB_DRAG_MIMES.document],
      getData: (mime: string) => (mime === TAB_DRAG_MIMES.document ? "2" : ""),
    },
    preventDefault: vi.fn(),
  });
  expect(value.onMoveDocument).toHaveBeenCalledWith(2, 0);
  expect(announce).toHaveBeenLastCalledWith("Tab moved to position 1 of 2.");
});
