import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ChatViewSwitcher } from "./chat-view-switcher.js";

// The switcher is also called as a function, outside a render, so its id hook is stubbed.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "switcher",
}));

it("names five icon segments and selects the chat's view", () => {
  const html = renderToStaticMarkup(
    <ChatViewSwitcher view="files" label="Work Owner" onView={() => {}} />,
  );
  expect(html).toContain('aria-label="Work Owner views"');
  const names = [...html.matchAll(/role="tab"[^>]*aria-label="([^"]+)"/g)].map((match) => match[1]);
  expect(names).toEqual(["Chat", "Changes", "Files", "Memory Recall", "Terminal"]);
  expect(html).toMatch(/aria-selected="true"[^>]*aria-label="Files"/);
  expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
  // Icon only: the names are tooltips, not visible labels.
  expect(html).toContain("cds--content-switcher--icon-only");
});

type AnyProps = Record<string, unknown> & { children?: ReactNode };
function elements(node: ReactNode): ReactElement<AnyProps>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<AnyProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}

it("reports the chosen segment as a view, and ignores anything else", () => {
  const onView = vi.fn();
  const tree = ChatViewSwitcher({ view: "chat", label: "Relay", onView });
  const switcher = elements(tree).find((element) => typeof element.props.onChange === "function");
  const change = switcher?.props.onChange as (data: { name: string }) => void;
  change({ name: "recall" });
  change({ name: "nothing" });
  expect(onView.mock.calls).toEqual([["recall"]]);
  expect(switcher?.props.selectedIndex).toBe(0);
});
