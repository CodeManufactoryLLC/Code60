import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ChatTabStrip, stripFocusTarget } from "./chat-tab-strip.js";

type StripProps = Parameters<typeof ChatTabStrip>[0];
const handlers = () => ({
  onChat: vi.fn(),
  onKeepChat: vi.fn(),
  onCloseChat: vi.fn(),
  onDocument: vi.fn(),
  onCloseDocument: vi.fn(),
  onOpenFiles: vi.fn(),
});
const props = (change: Partial<StripProps> = {}): StripProps => ({
  chats: [
    { id: "a", label: "Plan", kept: true },
    { id: "b", label: "Build", kept: false },
  ],
  documents: [
    { id: 1, label: "File Explorer", title: "File Explorer", icon: "folder", closeButton: false },
    { id: 2, label: "one.txt", title: "src/one.txt", icon: "document" },
  ],
  selected: { kind: "chat", id: "b" },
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

it("lists open chats, then the shown chat's documents, and marks what fills the work area", () => {
  const html = renderToStaticMarkup(<ChatTabStrip {...props({ besideChat: 2 })} />);
  expect(html.indexOf("Plan")).toBeLessThan(html.indexOf("File Explorer"));
  expect(html).toMatch(/data-selected="true" data-preview="true"><button[^>]*data-chat-tab="b"/);
  expect(html).toMatch(/aria-selected="true" tabindex="0" data-chat-tab="b"/);
  expect(html).toMatch(/aria-selected="false" tabindex="-1" data-chat-tab="a"/);
  expect(html).toContain("Build (preview; double-click to keep this tab)");
  expect(html).toMatch(/data-beside-chat="true"><button[^>]*data-document-tab="2"/);
  expect(html).toContain('aria-label="Close one.txt"');
  expect(html).not.toContain('aria-label="Close File Explorer"');
  expect(html).toContain("Open File Explorer in a tab");
});

it("selects a document, leaves out what has nothing to offer, and never closes the last chat", () => {
  const html = renderToStaticMarkup(
    <ChatTabStrip
      {...props({
        chats: [{ id: "a", label: "Plan", kept: true }],
        documents: [],
        selected: undefined,
        onOpenFiles: undefined,
      })}
    />,
  );
  expect(html).not.toContain("chat-tab-divider");
  expect(html).not.toContain("Close Plan");
  expect(html).not.toContain("Open File Explorer in a tab");
  const shown = renderToStaticMarkup(
    <ChatTabStrip {...props({ selected: { kind: "document", id: 2 }, besideChat: 2 })} />,
  );
  expect(shown).toMatch(/aria-selected="true" tabindex="0" data-document-tab="2"/);
  expect(shown).not.toContain("data-beside-chat");
});

it("reports each choice to its owner", () => {
  const value = props();
  find(value, (p) => p["data-chat-tab"] === "a").onClick?.();
  find(value, (p) => p["data-chat-tab"] === "a").onDoubleClick?.();
  find(value, (p) => p["aria-label"] === "Close Plan").onClick?.();
  find(value, (p) => p["data-document-tab"] === 2).onClick?.();
  find(value, (p) => p["aria-label"] === "Close one.txt").onClick?.();
  find(value, (p) => p.className === "chat-tab-add").onClick?.();
  expect(value.onChat).toHaveBeenCalledWith("a");
  expect(value.onKeepChat).toHaveBeenCalledWith("a");
  expect(value.onCloseChat).toHaveBeenCalledWith("a");
  expect(value.onDocument).toHaveBeenCalledWith(2);
  expect(value.onCloseDocument).toHaveBeenCalledWith(2);
  expect(value.onOpenFiles).toHaveBeenCalledOnce();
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
  ];
  const press = (key: string, target: unknown) => {
    const event = {
      key,
      target,
      currentTarget: { querySelectorAll: () => tabs },
      preventDefault: vi.fn(),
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
  expect(value.onCloseChat).toHaveBeenCalledWith("a");
  // File Explorer has no close button, so Delete leaves it open.
  expect(value.onCloseDocument).toHaveBeenCalledTimes(1);
  expect(value.onCloseDocument).toHaveBeenCalledWith(2);
  const single = props({ chats: [{ id: "a", label: "Plan", kept: true }] });
  find(single, (p) => p.role === "tablist").onKeyDown?.({
    key: "Delete",
    target: tabs[0],
    currentTarget: { querySelectorAll: () => tabs },
    preventDefault: vi.fn(),
  });
  expect(single.onCloseChat).not.toHaveBeenCalled();
});
