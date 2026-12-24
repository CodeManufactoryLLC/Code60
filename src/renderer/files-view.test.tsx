import { isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { emptyFileTabs, updateFileTabs } from "./file-tabs.js";
import { FilesView, filesRowKey } from "./files-view.js";

// The view is called as a function here, outside a render, so its one state hook is stubbed.
const announce = vi.hoisted(() => vi.fn());
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => [initial, announce],
}));

type AnyProps = Record<string, unknown> & { children?: ReactNode };
function elements(node: ReactNode): ReactElement<AnyProps>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<AnyProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}

const entries = [{ id: 5 }, { id: 6 }];

it("closes and reorders file tabs by key, and keeps the Explorer first and open", () => {
  expect(filesRowKey("Delete", false, 5, entries)).toEqual({ type: "close", id: 5 });
  expect(filesRowKey("ArrowRight", true, 5, entries)).toEqual({ type: "move", id: 5, to: 1 });
  expect(filesRowKey("ArrowLeft", true, 6, entries)).toEqual({ type: "move", id: 6, to: 0 });
  expect(filesRowKey("ArrowLeft", true, 5, entries)).toEqual({ type: "none" });
  expect(filesRowKey("ArrowRight", true, 6, entries)).toEqual({ type: "none" });
  expect(filesRowKey("ArrowRight", false, 5, entries)).toBeUndefined();
  expect(filesRowKey("Delete", false, null, entries)).toEqual({ type: "none" });
  expect(filesRowKey("ArrowRight", true, null, entries)).toBeUndefined();
});

it("opens, selects, closes and moves tabs in its own row", () => {
  let tabs = updateFileTabs(emptyFileTabs(), { type: "file", path: "a.ts" });
  tabs = updateFileTabs(tabs, { type: "file", path: "b.ts" });
  const onAction = vi.fn();
  const tree = elements(FilesView({ tabs, onAction, children: <p>shown</p> }));
  const find = (match: (props: AnyProps) => boolean) =>
    tree.find((element) => match(element.props))?.props as Record<
      string,
      (...v: unknown[]) => void
    >;
  find((p) => p["data-file-tab"] === "explorer").onClick?.();
  find((p) => p["data-file-tab"] === 5).onClick?.();
  find((p) => p["aria-label"] === "Close b.ts").onClick?.();
  expect(onAction.mock.calls).toEqual([
    [{ type: "browse" }],
    [{ type: "select", id: 5 }],
    [{ type: "close", id: 6 }],
  ]);
  const tab = (attributes: Record<string, string>) => ({
    focus: vi.fn(),
    getAttribute: (name: string) => attributes[name] ?? null,
  });
  const row = [
    tab({ role: "tab", "data-file-tab": "explorer" }),
    tab({ role: "tab", "data-file-tab": "5" }),
    tab({ role: "tab", "data-file-tab": "6" }),
  ];
  const press = (key: string, target: unknown, altKey = false) => {
    const event = {
      key,
      altKey,
      target,
      currentTarget: { querySelectorAll: () => row },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    find((p) => p.role === "tablist").onKeyDown?.(event);
    return event;
  };
  onAction.mockClear();
  press("ArrowRight", row[0]);
  expect(row[1]?.focus).toHaveBeenCalled();
  press("Alt", row[1]);
  press("ArrowRight", row[1], true);
  expect(onAction).toHaveBeenLastCalledWith({ type: "move", id: 5, to: 1 });
  expect(announce).toHaveBeenLastCalledWith("Tab moved to position 2 of 2.");
  press("Delete", row[2]);
  expect(onAction).toHaveBeenLastCalledWith({ type: "close", id: 6 });
  expect(press("Delete", row[0]).preventDefault).toHaveBeenCalled();
  expect(onAction).toHaveBeenCalledTimes(2);
  expect(press("ArrowRight", tab({ role: "button" })).preventDefault).not.toHaveBeenCalled();
});
