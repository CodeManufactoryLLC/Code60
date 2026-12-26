import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { conversationItemSource } from "./chat-history-model.js";
import { ItemCommandRegistry } from "./item-commands.js";

// Renders PrimarySidebar as a plain function across two renders, so its kept views can be read
// from the tree it returns. Real mounting and DOM moves are covered by test/primary-sidebar.e2e.ts.
const hooks = vi.hoisted(() => ({ slots: [] as { value?: unknown }[], index: 0 }));
const nextSlot = () => {
  const index = hooks.index++;
  hooks.slots[index] ??= {};
  return hooks.slots[index];
};
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const slot = nextSlot();
    if (!Object.hasOwn(slot, "value"))
      slot.value = typeof initial === "function" ? initial() : initial;
    return [
      slot.value,
      (next: unknown) => {
        slot.value = next;
      },
    ];
  },
  useRef: (value: unknown) => {
    const slot = nextSlot();
    slot.value ??= { current: value };
    return slot.value;
  },
}));

const { PrimarySidebar } = await import("./primary-sidebar.js");
const { primarySidebarViews } = await import("./primary-sidebar-views.js");

beforeEach(() => {
  hooks.slots = [];
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
afterEach(() => vi.unstubAllGlobals());

type Kept = ReactElement<{ id: string; active: boolean; children: ReactNode }>;
const render = (active: "chats" | "campaigns") => {
  hooks.index = 0;
  const tree = PrimarySidebar({
    active,
    views: primarySidebarViews,
    context: {
      history: (section) => <span data-section={section} />,
      projects: () => null,
      search: () => null,
      relay: () => null,
      settings: () => null,
    },
  }) as ReactElement<{ children: ReactNode[] }>;
  return (tree.props.children[0] as Kept[]).filter(isValidElement);
};

it("keeps Chat History mounted while Campaigns shows, so its chat rows stay available to Commands", () => {
  render("chats");
  render("campaigns");
  const views = render("campaigns");
  expect(views.map(({ props }) => [props.id, props.active])).toEqual([
    ["chats", false],
    ["campaigns", true],
  ]);
  // The hidden Chat History still renders its section, whose rows register as conversations.
  const chats = views[0]?.props.children as ReactElement<{ "data-section": string }>;
  expect(chats.props["data-section"]).toBe("chats");
  const registry = new ItemCommandRegistry();
  const row = { id: "chat-1", kind: "conversation", selected: false } as never;
  registry.register(
    conversationItemSource(
      () => [{ id: "p", kind: "project", title: "alpha", items: [row] }] as never,
      () => false,
      { rename: () => {}, archive: () => {}, open: () => {} },
    ),
  );
  expect(registry.describe("conversation", "chat-1")).toBeDefined();
});
