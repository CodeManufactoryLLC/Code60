import { Folder } from "@carbon/icons-react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CarbonTree,
  type CarbonTreeProps,
  clickIntent,
  focusRow,
  isTypeAheadKey,
  nextMatch,
  revealTreeNode,
  rowId,
  siblingsOf,
  TreeController,
  type TreeItem,
  type TreeRow,
  typeAhead,
  visibleRows,
} from "./tree.js";

type Props = Record<string, unknown>;
const captured = vi.hoisted(() => ({ views: [] as Props[], nodes: [] as Props[] }));
vi.mock("@carbon/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@carbon/react")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    TreeView: (props: Props) => {
      captured.views.push(props);
      return createElement(actual.TreeView as never, props);
    },
    TreeNode: (props: Props) => {
      captured.nodes.push(props);
      return createElement(actual.TreeNode as never, props);
    },
  };
});

afterEach(() => vi.unstubAllGlobals());

const onMore = vi.fn();
const items: TreeItem[] = [
  {
    id: "src",
    label: "src",
    branch: true,
    icon: Folder,
    children: [
      {
        id: "src/lib",
        label: "lib",
        branch: true,
        children: [{ id: "src/lib/deep", label: "deep", branch: true, children: [] }],
      },
      { id: "src/a.ts", label: "a.ts", branch: false },
      { id: "src/b.ts", label: "b.ts", branch: false },
    ],
    more: { label: "Show more", onMore },
  },
  { id: "docs", label: "docs", branch: true },
  { id: "empty", label: "empty", branch: true, children: [] },
  { id: "link", label: "link", branch: false, disabled: true, detail: "Symbolic link" },
  { id: "README.md", label: "README.md", branch: false, title: "Read me" },
  { id: "blocked", label: "blocked", branch: true, disabled: true, children: [] },
];

function renderTree(change: Partial<CarbonTreeProps> = {}) {
  captured.views.length = 0;
  captured.nodes.length = 0;
  const props: CarbonTreeProps = {
    label: "Files",
    items,
    size: "xs",
    expanded: new Set(["src", "docs"]),
    onExpandedChange: vi.fn(),
    onSelect: vi.fn(),
    onActivate: vi.fn(),
    emptyLabel: "Empty folder",
    ...change,
  };
  const html = renderToStaticMarkup(<CarbonTree {...props} />);
  const view = captured.views.at(-1) as Props;
  const node = (name: string) => {
    const found = captured.nodes.find((each) => each["aria-label"] === name || each.label === name);
    if (!found) throw new Error(`No row ${name}`);
    return found;
  };
  const dom = (name: string) => String(node(name).id);
  /** A DOM-like event on the named row, optionally on its chevron. */
  const on = (name: string | null, extra: Props = {}, chevron = false) => {
    const row = name === null ? null : { id: dom(name), closest: () => null };
    return {
      target: {
        closest: (selector: string) =>
          selector.includes("treeitem") ? row : chevron ? { closest: () => null } : null,
      },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...extra,
    };
  };
  const fire = (handler: string, event: unknown) =>
    (view[handler] as (event: unknown) => void)(event);
  return { html, view, node, dom, on, fire, props };
}

describe("CarbonTree rendering", () => {
  it("exposes tree semantics, namespaced ids, density and the variant class", () => {
    const { html, dom, view } = renderTree({
      className: "code60-tree--scroll",
      selected: "src/a.ts",
    });
    expect(html).toContain('role="tree"');
    expect(html).toContain('aria-label="Files"');
    expect(html).toContain("cds--tree--xs");
    expect(html).toContain("code60-tree code60-tree--scroll");
    expect(dom("src")).toMatch(/-i-src$/);
    expect(dom("src")).not.toBe("src");
    expect(view.selected).toEqual([dom("a.ts")]);
    expect(view.active).toBe(dom("a.ts"));
    expect(html).toMatch(
      /aria-expanded="true"[^>]*aria-label="src"|aria-label="src"[^>]*aria-expanded="true"/,
    );
  });

  it("renders Loading, Show more, empty, disabled and detail rows", () => {
    const { html, node } = renderTree({ expanded: new Set(["src", "docs", "empty"]) });
    for (const text of [
      "Loading…",
      "Show more",
      "Empty folder",
      "Symbolic link",
      'title="Read me"',
    ])
      expect(html).toContain(text);
    expect(node("link, Symbolic link").disabled).toBe(true);
    expect(node("blocked").children).toBeUndefined();
    expect(node("README.md").children).toBeUndefined();
  });

  it("renders only a hidden placeholder for collapsed branches", () => {
    const { node, html } = renderTree({ expanded: new Set() });
    expect(html).not.toContain("a.ts");
    expect(node("src").isExpanded).toBe(false);
    expect((node("src").children as unknown[]).length).toBe(1);
    expect(node("empty").children).toBeDefined();
    const plain = renderTree({ expanded: new Set(), emptyLabel: undefined as never });
    expect(plain.node("empty").children).toBeUndefined();
  });

  it("maps Carbon selection and toggles back to item ids", () => {
    const { view, node, dom, props } = renderTree({ selected: null });
    expect(view.selected).toEqual([]);
    (view.onSelect as (ids: unknown) => void)([dom("a.ts")]);
    (view.onSelect as (ids: unknown) => void)([dom("Show more")]);
    (view.onSelect as (ids: unknown) => void)(undefined);
    expect(props.onSelect).toHaveBeenCalledTimes(1);
    expect(props.onSelect).toHaveBeenCalledWith("src/a.ts");
    (node("src").onToggle as (open?: boolean) => void)(false);
    expect(props.onExpandedChange).toHaveBeenCalledWith(new Set(["docs"]));
    (node("docs").onToggle as (open?: boolean) => void)();
    expect(props.onExpandedChange).toHaveBeenLastCalledWith(new Set(["src"]));
    (node("Show more").onSelect as () => void)();
    expect(onMore).toHaveBeenCalled();
    (view.onActivate as () => void)();
  });
});

describe("CarbonTree clicks", () => {
  it("lets a single chevron click through and swallows the second click of a double-click", () => {
    const { on, fire, props } = renderTree();
    const single = on("src", { detail: 1 }, true);
    fire("onClickCapture", single);
    expect(single.stopPropagation).not.toHaveBeenCalled();
    const second = on("src", { detail: 2 }, true);
    fire("onClickCapture", second);
    expect(second.stopPropagation).toHaveBeenCalled();
    const more = on("Show more", { detail: 2 });
    fire("onClickCapture", more);
    expect(more.stopPropagation).toHaveBeenCalled();
    const row = on("src", { detail: 2 });
    fire("onClickCapture", row);
    expect(row.stopPropagation).not.toHaveBeenCalled();
    expect(props.onExpandedChange).not.toHaveBeenCalled();
  });

  it("Alt-click on a chevron opens or closes every listed branch beneath it", () => {
    const open = renderTree();
    const close = open.on("src", { detail: 1, altKey: true }, true);
    open.fire("onClickCapture", close);
    expect(close.stopPropagation).toHaveBeenCalled();
    expect(open.props.onExpandedChange).toHaveBeenCalledWith(new Set(["docs"]));
    const closed = renderTree({ expanded: new Set() });
    closed.fire("onClickCapture", closed.on("src", { detail: 1, altKey: true }, true));
    expect(closed.props.onExpandedChange).toHaveBeenCalledWith(
      new Set(["src", "src/lib", "src/lib/deep"]),
    );
  });

  it("ignores events outside known rows", () => {
    const { fire, on, props } = renderTree();
    fire("onClickCapture", { target: null, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    fire("onClickCapture", on(null));
    fire("onDoubleClick", { target: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    expect(props.onExpandedChange).not.toHaveBeenCalled();
  });

  it("double-click toggles a branch and activates a leaf, but not on chevrons or disabled rows", () => {
    const { fire, on, props } = renderTree();
    fire("onDoubleClick", on("src"));
    expect(props.onExpandedChange).toHaveBeenCalledWith(new Set(["docs"]));
    fire("onDoubleClick", on("empty"));
    expect(props.onExpandedChange).toHaveBeenLastCalledWith(new Set(["src", "docs", "empty"]));
    fire("onDoubleClick", on("a.ts"));
    expect(props.onActivate).toHaveBeenCalledWith("src/a.ts");
    fire("onDoubleClick", on("src", {}, true));
    fire("onDoubleClick", on("link, Symbolic link"));
    fire("onDoubleClick", on("Show more"));
    expect(props.onExpandedChange).toHaveBeenCalledTimes(2);
    expect(props.onActivate).toHaveBeenCalledTimes(1);
    const passive = renderTree({ onActivate: undefined });
    passive.fire("onDoubleClick", passive.on("README.md"));
  });
});

describe("CarbonTree Open, selection and row menus", () => {
  it("double-click on a leaf calls onOpen when given, Enter still activates", () => {
    const onOpen = vi.fn();
    const { fire, on, props } = renderTree({ onOpen });
    fire("onDoubleClick", on("a.ts"));
    expect(onOpen).toHaveBeenCalledWith("src/a.ts");
    expect(props.onActivate).not.toHaveBeenCalled();
    fire("onDoubleClick", on("src"));
    expect(props.onExpandedChange).toHaveBeenCalledWith(new Set(["docs"]));
    expect(onOpen).toHaveBeenCalledTimes(1);
    fire("onKeyDownCapture", on("a.ts", { key: "Enter" }));
    expect(props.onActivate).toHaveBeenCalledWith("src/a.ts");
  });

  it("selects several rows with Ctrl or Command and one row with a plain click", () => {
    const onChange = vi.fn();
    const { view, dom, fire, on, props } = renderTree({
      selected: "src/a.ts",
      selection: { ids: ["src/a.ts", "README.md"], onChange },
    });
    expect(view.multiselect).toBe(true);
    expect(view.selected).toEqual([dom("a.ts"), dom("README.md")]);
    const select = view.onSelect as (ids: unknown) => void;
    fire("onClickCapture", on("b.ts", { metaKey: true }));
    select([dom("a.ts"), dom("README.md"), dom("b.ts")]);
    expect(onChange).toHaveBeenLastCalledWith(["src/a.ts", "README.md", "src/b.ts"]);
    fire("onClickCapture", on("b.ts", { ctrlKey: true }));
    select([dom("a.ts"), dom("Show more")]);
    expect(onChange).toHaveBeenLastCalledWith(["src/a.ts"]);
    expect(props.onSelect).not.toHaveBeenCalled();
    fire("onClickCapture", on("b.ts"));
    select([dom("b.ts")]);
    expect(onChange).toHaveBeenLastCalledWith(["src/b.ts"]);
    expect(props.onSelect).toHaveBeenCalledWith("src/b.ts");
    fire("onKeyDownCapture", on("a.ts", { key: "ArrowDown" }));
    select([dom("a.ts")]);
    expect(props.onSelect).toHaveBeenLastCalledWith("src/a.ts");
    select([]);
    expect(props.onSelect).toHaveBeenCalledTimes(2);
    const single = renderTree({ selected: "src/a.ts", selection: { ids: [], onChange } });
    expect(single.view.selected).toEqual([single.dom("a.ts")]);
    expect(renderTree().view.multiselect).toBe(false);
  });

  it("opens a row menu at the pointer, or below the row from the keyboard", () => {
    const onContextMenu = vi.fn();
    const { fire, on } = renderTree({ onContextMenu });
    const pointer = on("a.ts", { clientX: 40, clientY: 60 });
    fire("onContextMenu", pointer);
    expect(pointer.preventDefault).toHaveBeenCalled();
    expect(onContextMenu).toHaveBeenLastCalledWith("src/a.ts", { x: 40, y: 60 });
    const row = on("README.md", { clientX: 0, clientY: 0 });
    const target = row.target as { closest(selector: string): unknown };
    const element = target.closest('[role="treeitem"]') as Record<string, unknown>;
    element.getBoundingClientRect = () => ({ left: 12, bottom: 30 });
    fire("onContextMenu", row);
    expect(onContextMenu).toHaveBeenLastCalledWith("README.md", { x: 12, y: 30 });
    fire("onContextMenu", on("README.md"));
    expect(onContextMenu).toHaveBeenLastCalledWith("README.md", { x: 0, y: 0 });
    for (const name of ["link, Symbolic link", "Show more"]) {
      const skipped = on(name, { clientX: 1, clientY: 1 });
      fire("onContextMenu", skipped);
      expect(skipped.preventDefault).not.toHaveBeenCalled();
    }
    expect(onContextMenu).toHaveBeenCalledTimes(3);
    const none = renderTree();
    const plain = none.on("a.ts", { clientX: 1, clientY: 1 });
    none.fire("onContextMenu", plain);
    expect(plain.preventDefault).not.toHaveBeenCalled();
  });
});

describe("CarbonTree keys", () => {
  it("Enter activates an enabled leaf once and leaves branches to Carbon", () => {
    const { fire, on, props } = renderTree();
    const enter = on("README.md", { key: "Enter" });
    fire("onKeyDownCapture", enter);
    expect(enter.preventDefault).toHaveBeenCalled();
    fire("onKeyDownCapture", on("README.md", { key: "Enter", repeat: true }));
    fire("onKeyDownCapture", on("src", { key: "Enter" }));
    fire("onKeyDownCapture", on("link, Symbolic link", { key: "Enter" }));
    fire("onKeyDownCapture", on("Show more", { key: "Enter" }));
    expect(props.onActivate).toHaveBeenCalledTimes(1);
    expect(props.onActivate).toHaveBeenCalledWith("README.md");
  });

  it("* expands every enabled sibling branch", () => {
    const { fire, on, props } = renderTree({ expanded: new Set() });
    const star = on("README.md", { key: "*" });
    fire("onKeyDownCapture", star);
    expect(star.preventDefault).toHaveBeenCalled();
    expect(props.onExpandedChange).toHaveBeenCalledWith(new Set(["src", "docs", "empty"]));
    const nested = renderTree();
    nested.fire("onKeyDownCapture", nested.on("a.ts", { key: "*" }));
    expect(nested.props.onExpandedChange).toHaveBeenCalledWith(new Set(["src", "docs", "src/lib"]));
  });

  it("type-ahead focuses the next visible row whose name starts with the typed text", () => {
    const rows: Record<string, { tabIndex: number; focus(): void; scrollIntoView(): void }> = {};
    const tree = { querySelectorAll: () => [] };
    vi.stubGlobal("document", {
      getElementById: (id: string) =>
        (rows[id] ??= {
          tabIndex: -1,
          focus: vi.fn(),
          scrollIntoView: vi.fn(),
          closest: () => tree,
        } as never),
    });
    const { fire, on, dom } = renderTree();
    const typed = on("a.ts", { key: "R" });
    fire("onKeyDownCapture", typed);
    expect(typed.preventDefault).toHaveBeenCalled();
    expect(rows[dom("README.md")]?.focus).toHaveBeenCalled();
    expect(rows[dom("README.md")]?.tabIndex).toBe(0);
    const missing = on("a.ts", { key: "q", ctrlKey: false });
    fire("onKeyDownCapture", missing);
    expect(missing.preventDefault).not.toHaveBeenCalled();
    const shortcut = on("a.ts", { key: "b", metaKey: true });
    fire("onKeyDownCapture", shortcut);
    expect(shortcut.preventDefault).not.toHaveBeenCalled();
  });
});

describe("TreeController type-ahead buffer", () => {
  it("builds a query from quick keys and starts over after a pause", () => {
    let now = 0;
    const focus = vi.fn();
    const controller = new TreeController(() => now, focus);
    const map = new Map<string, TreeRow>(
      visibleRows(items, new Set(["src"])).map((item) => [rowId("t", item.id), { item }]),
    );
    controller.state = {
      tree: "t",
      items,
      expanded: new Set(["src"]),
      rows: map,
      onExpandedChange: vi.fn(),
    };
    const key = (from: string, key: string) => ({
      target: {
        closest: (selector: string) =>
          selector.includes("treeitem") ? { id: rowId("t", from) } : null,
      },
      key,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    controller.keyDownCapture(key("src", "d"));
    expect(focus).toHaveBeenLastCalledWith(rowId("t", "docs"));
    now = 100;
    controller.keyDownCapture(key("docs", "o"));
    expect(focus).toHaveBeenCalledTimes(1);
    now = 1_000;
    controller.keyDownCapture(key("docs", "e"));
    expect(focus).toHaveBeenLastCalledWith(rowId("t", "empty"));
  });
});

describe("pure tree helpers", () => {
  it("lists visible rows and finds siblings", () => {
    expect(visibleRows(items, new Set(["src"])).map((row) => row.id)).toEqual([
      "src",
      "src/lib",
      "src/a.ts",
      "src/b.ts",
      "docs",
      "empty",
      "link",
      "README.md",
      "blocked",
    ]);
    expect(siblingsOf(items, "src/lib/deep")?.map((row) => row.id)).toEqual(["src/lib/deep"]);
    expect(siblingsOf(items, "nowhere")).toBeUndefined();
  });

  it("classifies clicks", () => {
    expect(clickIntent({ chevron: true, more: false, detail: 2, altKey: true })).toBe("swallow");
    expect(clickIntent({ chevron: true, more: false, detail: 1, altKey: true })).toBe("recursive");
    expect(clickIntent({ chevron: false, more: false, detail: 1, altKey: true })).toBe("pass");
  });

  it("buffers type-ahead and matches case-insensitively, cycling on one character", () => {
    expect(typeAhead({ text: "a", at: 0 }, "b", 400)).toEqual({ text: "ab", at: 400 });
    expect(typeAhead({ text: "a", at: 0 }, "b", 501)).toEqual({ text: "b", at: 501 });
    const rows = visibleRows(items, new Set(["src"]));
    expect(nextMatch(rows, "src", "s")?.id).toBe("src");
    expect(nextMatch(rows, "src", "SR")?.id).toBe("src");
    expect(nextMatch(rows, undefined, "a")?.id).toBe("src/a.ts");
    expect(nextMatch(rows, "README.md", "l")?.id).toBe("src/lib");
    expect(nextMatch(rows, "src", "zz")).toBeUndefined();
    expect(isTypeAheadKey({ key: " ", altKey: false, ctrlKey: false, metaKey: false })).toBe(false);
    expect(isTypeAheadKey({ key: "ArrowUp", altKey: false, ctrlKey: false, metaKey: false })).toBe(
      false,
    );
    expect(isTypeAheadKey({ key: "a", altKey: true, ctrlKey: false, metaKey: false })).toBe(false);
  });
});

describe("revealTreeNode and focusRow", () => {
  it("scrolls the row into view and focuses it once rendered", () => {
    const target = { scrollIntoView: vi.fn(), focus: vi.fn() };
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
    vi.stubGlobal("document", { getElementById: vi.fn(() => target) });
    revealTreeNode(undefined);
    expect(target.scrollIntoView).not.toHaveBeenCalled();
    revealTreeNode("api");
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(target.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("moves the single tab stop to the focused row", () => {
    const other = { tabIndex: 0 };
    const row = {
      tabIndex: -1,
      focus: vi.fn(),
      scrollIntoView: vi.fn(),
      closest: () => ({ querySelectorAll: () => [other] }),
    };
    vi.stubGlobal("document", { getElementById: (id: string) => (id === "row" ? row : null) });
    focusRow("missing");
    focusRow("row");
    expect(other.tabIndex).toBe(-1);
    expect(row.tabIndex).toBe(0);
    expect(row.focus).toHaveBeenCalled();
  });
});
