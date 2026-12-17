import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GoalSummary } from "../bridge/index.js";
import { ChatGoalList, goalWhen } from "./chat-goal-list.js";

const at = (value: string) => `at ${value}`;
const goal = (overrides: Partial<GoalSummary> = {}): GoalSummary => ({
  goalId: "goal-0000000a",
  statement: "Get CSV export merged",
  doneWhen: "Its pull request is merged",
  checkEverySeconds: 3600,
  projects: ["/work/shop"],
  setAt: "2026-12-17T12:00:00.000Z",
  nextCheckAt: "2026-12-17T13:00:00.000Z",
  quietSkips: 0,
  ...overrides,
});

/** Every element in a rendered tree, depth first. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}

describe("chat goal list", () => {
  it("says when each goal checks in and how many quiet check-ins it skipped", () => {
    expect(goalWhen(goal(), at)).toBe("Checks in at 2026-12-17T13:00:00.000Z, then every 1 hour");
    expect(goalWhen(goal({ checkEverySeconds: 86_400, quietSkips: 1 }), at)).toBe(
      "Checks in at 2026-12-17T13:00:00.000Z, then every 1 day; 1 quiet check-in skipped",
    );
    expect(goalWhen(goal({ quietSkips: 4 }), at)).toContain("4 quiet check-ins skipped");
  });

  it("renders nothing without goals", () => {
    expect(renderToStaticMarkup(<ChatGoalList goals={[]} disabled={false} onEnd={vi.fn()} />)).toBe(
      "",
    );
  });

  it("lists each goal with its done-when and its own End", () => {
    const goals = [goal(), goal({ goalId: "goal-0000000b", statement: "Ship search" })];
    const html = renderToStaticMarkup(
      <ChatGoalList goals={goals} disabled={false} onEnd={vi.fn()} />,
    );
    expect(html).toContain('aria-label="Goals"');
    expect(html).toContain("Done when: Its pull request is merged");
    expect(html).toContain("Ship search");
    expect(html.match(/aria-label="End goal /g)).toHaveLength(2);

    const onEnd = vi.fn();
    const buttons = elements(ChatGoalList({ goals, disabled: true, onEnd })).filter((element) =>
      String(element.props["aria-label"]).startsWith("End goal"),
    );
    expect(buttons.map((button) => button.props.disabled)).toEqual([true, true]);
    const second = buttons[1];
    if (!second) throw new Error("Missing the second End");
    (second.props.onClick as () => void)();
    expect(onEnd).toHaveBeenCalledWith(goals[1]);
  });
});
