import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import { AnchoredMenu } from "../src/renderer/anchored-menu.js";
import { DropdownMenu } from "../src/renderer/carbon/dropdown-menu.js";
import { DataTable } from "../src/renderer/data-table.js";
import { defaultTextStyles } from "../src/renderer/typography.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Props = Record<string, unknown>;
type Node = ReturnType<typeof elements>[number];
const call = (props: Props, name: string, ...args: unknown[]) =>
  (props[name] as (...args: unknown[]) => unknown)(...args);

/** A small stand-in for a DOM element: enough for closest, contains, focus and geometry. */
class FakeElement {
  readonly focus = vi.fn();
  isConnected = true;
  dataset: Record<string, string> = {};
  constructor(
    private readonly options: {
      control?: boolean;
      parent?: FakeElement;
      rect?: { top: number; height: number };
    } = {},
  ) {}
  closest(selector: string) {
    return this.options.control && selector ? this : null;
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return (
      node instanceof FakeElement && !!node.options.parent && this.contains(node.options.parent)
    );
  }
  getBoundingClientRect() {
    const { top = 0, height = 40 } = this.options.rect ?? {};
    return { top, height, bottom: top + height, right: 100, left: 0, width: 100, x: 0, y: top };
  }
}

const event = (extra: Props = {}) => ({
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
  ...extra,
});

beforeEach(() => {
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
  // The table's ticker listens for visibility and resize events.
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      hidden: false,
      activeElement: null,
      querySelector: () => null,
    }),
  );
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

describe("dropdown menu interaction", () => {
  const groups = [[{ id: "a", label: "A", disabled: false, run() {} }]];
  function setup() {
    const trigger = new FakeElement({ rect: { top: 10, height: 20 } });
    const render = () =>
      elements(
        harness().render(
          () =>
            DropdownMenu({ label: "More", iconOnly: true, active: true, disabled: false, groups }),
          (output) => {
            (elements(output)[1]?.props.ref as { current: unknown }).current = trigger;
          },
        ),
      );
    return { render };
  }

  it("opens on ArrowUp at the last item and leaves Alt+Arrow keys to the surrounding control", () => {
    const menu = setup();
    const button = menu.render()[1]?.props as Props;
    const alt = event({ key: "ArrowDown", altKey: true });
    call(button, "onKeyDown", alt);
    expect(alt.preventDefault).not.toHaveBeenCalled();
    expect(menu.render().some((node) => node.type === AnchoredMenu)).toBe(false);
    const up = event({ key: "ArrowUp", altKey: false });
    call(button, "onKeyDown", up);
    expect(up.preventDefault).toHaveBeenCalled();
    const anchored = menu.render().find((node) => node.type === AnchoredMenu);
    expect(anchored?.props).toMatchObject({ initialFocus: "last", groups });
  });
});

describe("table row activation", () => {
  function setup(onActivate?: (id: string) => void) {
    const onSelect = vi.fn();
    const onActions = vi.fn();
    const tree = harness().render(() => {
      const element = DataTable({
        tableId: "mcp-servers",
        rows: [{ id: "deepwiki", label: "DeepWiki" }],
        columns: [{ key: "label", title: "Label", width: 180 }],
        initialSort: "label",
        display: (row, key) => row[key],
        selected: undefined,
        onSelect,
        onActions,
        ...(onActivate ? { onActivate } : {}),
        lines: { horizontal: true, vertical: false, heading: true },
        density: "medium",
        fit: true,
        textStyles: defaultTextStyles,
      });
      return (element.type as (props: unknown) => unknown)(element.props);
    });
    const row = elements(tree).find((node: Node) => node.props["data-row-id"] === "deepwiki");
    if (!row) throw new Error("Missing row");
    return { row: row.props, onSelect, onActions };
  }

  it("activates a focused row on Enter, but not from a control inside it", () => {
    const onActivate = vi.fn();
    const table = setup(onActivate);
    expect(table.row.tabIndex).toBe(0);
    const row = new FakeElement();
    const enter = event({ key: "Enter", target: row, currentTarget: row });
    call(table.row, "onKeyDown", enter);
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(onActivate).toHaveBeenCalledWith("deepwiki");

    onActivate.mockClear();
    const control = new FakeElement({ control: true });
    call(table.row, "onKeyDown", event({ key: "Enter", target: control, currentTarget: row }));
    call(table.row, "onKeyDown", event({ key: " ", target: row, currentTarget: row }));
    expect(onActivate).not.toHaveBeenCalled();

    // A click on the row selects it; a click on a control inside it does not.
    call(table.row, "onClick", { target: row });
    expect(table.onSelect).toHaveBeenCalledWith("deepwiki");
    table.onSelect.mockClear();
    call(table.row, "onClick", { target: control });
    expect(table.onSelect).not.toHaveBeenCalled();
  });

  it("leaves rows out of the tab order and Enter unhandled without onActivate", () => {
    const table = setup();
    expect(table.row.tabIndex).toBeUndefined();
    const row = new FakeElement();
    const enter = event({ key: "Enter", target: row, currentTarget: row });
    call(table.row, "onKeyDown", enter);
    expect(enter.preventDefault).not.toHaveBeenCalled();
  });
});
