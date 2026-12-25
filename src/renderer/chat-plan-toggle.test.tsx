import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { ChatPlan, type ShownPlan } from "./chat-plan.js";

// One component's toggle state, without a DOM: the real layout runs in the browser fixture.
const state = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [
    state.value,
    (next: unknown) => {
      state.value = next;
    },
  ],
}));

const plan: ShownPlan = {
  index: 0,
  entries: [{ content: "Write tests", priority: "medium", status: "in_progress" }],
};
type Props = { id: string; plan: ShownPlan; live: boolean };
const inner = (ChatPlan as unknown as { type: (props: Props) => ReactElement }).type;
const button = (live: boolean) => {
  const tree = inner({ id: "p", plan, live }) as ReactElement<{ children: ReactNode[] }>;
  const found = tree.props.children.find(
    (child): child is ReactElement<{ "aria-expanded": boolean; onClick(): void }> =>
      isValidElement(child) && child.type === "button",
  );
  if (!found) throw new Error("no toggle");
  return found;
};

beforeEach(() => {
  state.value = undefined;
});

it("lets the reader collapse a live plan until the turn ends", () => {
  expect(button(true).props["aria-expanded"]).toBe(true);
  button(true).props.onClick();
  expect(button(true).props["aria-expanded"]).toBe(false);
  // The choice was made for the live turn; the ended turn starts from its own default.
  expect(button(false).props["aria-expanded"]).toBe(false);
  button(false).props.onClick();
  expect(button(false).props["aria-expanded"]).toBe(true);
  expect(button(true).props["aria-expanded"]).toBe(true);
});
