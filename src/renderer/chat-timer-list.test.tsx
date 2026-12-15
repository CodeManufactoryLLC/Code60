import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TimerSummary } from "../bridge/index.js";
import { ChatTimerList, timerWhen } from "./chat-timer-list.js";

const at = (value: string) => `at ${value}`;
const timer = (overrides: Partial<TimerSummary> = {}): TimerSummary => ({
  timerId: "timer-0000000a",
  note: "Check the deploy",
  nextAt: "2026-12-12T15:30:00.000Z",
  schedule: "one-time",
  fired: 0,
  ...overrides,
});

/** Every element in a rendered tree, depth first. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}

describe("chat timer list", () => {
  it("says when each timer comes back and how it repeats", () => {
    expect(timerWhen(timer(), at)).toBe("at 2026-12-12T15:30:00.000Z");
    expect(timerWhen(timer({ repeatSeconds: 300 }), at)).toBe(
      "at 2026-12-12T15:30:00.000Z, then every 5 minutes",
    );
    expect(timerWhen(timer({ repeatSeconds: 3600, remaining: 3 }), at)).toBe(
      "at 2026-12-12T15:30:00.000Z, then every 1 hour, 2 more times",
    );
    expect(timerWhen(timer({ repeatSeconds: 90, remaining: 2 }), at)).toBe(
      "at 2026-12-12T15:30:00.000Z, then every 90 seconds, 1 more time",
    );
    expect(timerWhen(timer({ repeatSeconds: 60, remaining: 1 }), at)).toBe(
      "at 2026-12-12T15:30:00.000Z, last time",
    );
    expect(timerWhen(timer())).toMatch(/^December 12th, 2026, \d{1,2}:30 (AM|PM)$/);
  });

  it("renders nothing without timers", () => {
    expect(
      renderToStaticMarkup(<ChatTimerList timers={[]} disabled={false} onCancel={vi.fn()} />),
    ).toBe("");
  });

  it("lists each timer's note and time with its own Cancel", () => {
    const timers = [timer(), timer({ timerId: "timer-0000000b", note: "Read CI" })];
    const html = renderToStaticMarkup(
      <ChatTimerList timers={timers} disabled={false} onCancel={vi.fn()} />,
    );
    expect(html).toContain('aria-label="Timers"');
    expect(html).toContain('title="Check the deploy"');
    expect(html).toContain("Read CI");
    expect(html).toContain('aria-label="Cancel timer timer-0000000b"');
    expect(html.match(/aria-label="Cancel timer /g)).toHaveLength(2);

    const onCancel = vi.fn();
    const tree = ChatTimerList({ timers, disabled: true, onCancel });
    const buttons = elements(tree).filter((element) =>
      String(element.props["aria-label"]).startsWith("Cancel"),
    );
    expect(buttons.map((button) => button.props.disabled)).toEqual([true, true]);
    const second = buttons[1];
    if (!second) throw new Error("Missing the second Cancel");
    (second.props.onClick as () => void)();
    expect(onCancel).toHaveBeenCalledWith(timers[1]);
  });
});
