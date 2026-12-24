import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ScheduleSummary } from "../bridge/index.js";
import {
  ChatScheduleList,
  ChatTimers,
  ChatTimersDialog,
  scheduleDetail,
  scheduleStatus,
  timerCountdown,
} from "./chat-schedule-list.js";
import { ownerLabel, scheduleKind } from "./schedules.js";

const now = Date.parse("2026-12-17T12:00:00.000Z");
const at = (value: string) => `at ${value}`;
const schedule = (overrides: Partial<ScheduleSummary> = {}): ScheduleSummary => ({
  scheduleId: "sched-0000000a",
  owner: { kind: "relay" },
  name: "Check the deploy",
  brief: "Look at the shop deploy",
  when: "every 1 hour",
  nextRunAt: "2026-12-17T13:00:00.000Z",
  paused: false,
  onlyIfChanged: false,
  setAt: "2026-12-17T12:00:00.000Z",
  setBy: "agent",
  quietSkips: 0,
  ...overrides,
});
/** A schedule that runs no more. */
const finished = (): ScheduleSummary => {
  const { nextRunAt: _, ...rest } = schedule();
  return rest;
};

/** Every element in a rendered tree, depth first. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}

describe("chat schedule list", () => {
  it("says when each schedule runs next, or why it does not", () => {
    expect(scheduleStatus(schedule(), at)).toBe("Next run at 2026-12-17T13:00:00.000Z");
    expect(scheduleStatus(schedule({ paused: true }), at)).toBe("Paused");
    expect(
      scheduleStatus(schedule({ pending: { dueAt: "2026-12-17T13:00:00.000Z", merged: 0 } }), at),
    ).toBe("A run is waiting");
    expect(scheduleStatus(finished(), at)).toBe("No more runs");
    expect(
      scheduleStatus(
        schedule({
          onlyIfChanged: true,
          quietSkips: 3,
          lastRun: { at: "2026-12-17T12:30:00.000Z", outcome: "not_done" },
        }),
        at,
      ),
    ).toBe("Next run at 2026-12-17T13:00:00.000Z; last run not done; 3 quiet runs skipped");
  });

  it("puts what each run does and what done means in the hover text", () => {
    const detail = scheduleDetail(
      schedule({
        eachRunDoneWhen: "The deploy is green",
        goal: { statement: "Ship CSV export", doneWhen: "Its pull request is merged" },
      }),
    );
    expect(detail.split("\n")).toEqual([
      "every 1 hour",
      "Each run: Look at the shop deploy",
      "A run is done when: The deploy is green",
      "Goal: Ship CSV export",
      "Achieved when: Its pull request is merged",
    ]);
  });

  it("counts down to the next run without showing zero early or counting past due", () => {
    expect(timerCountdown(schedule(), now + 1)).toBe("1h 0m 0s");
    expect(timerCountdown(schedule(), now + 1000)).toBe("59m 59s");
    expect(timerCountdown(schedule(), now + 3599999)).toBe("1s");
    expect(timerCountdown(schedule(), now + 3600000)).toBe("Due");
    expect(timerCountdown(schedule({ paused: true }), now)).toBe("Paused");
    expect(
      timerCountdown(schedule({ pending: { dueAt: "2026-12-17T12:00:00.000Z", merged: 0 } }), now),
    ).toBe("Waiting");
    expect(timerCountdown(finished(), now)).toBe("No more runs");
  });

  it("opens a named dialog with the current countdown and a one-time reminder", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      const html = renderToStaticMarkup(
        <ChatTimersDialog
          schedules={[schedule({ when: "once, at 2026-12-17T13:00:00.000Z" })]}
          busy={false}
          disabled={false}
          onClose={vi.fn()}
          onRun={vi.fn()}
          onPause={vi.fn()}
          onEnd={vi.fn()}
        />,
      );
      expect(html).toContain("Close Timers");
      expect(html).toContain(">Once<");
      expect(html).toContain(">1h 0m 0s<");
      expect(html).toContain("Look at the shop deploy");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders nothing without schedules", () => {
    expect(
      renderToStaticMarkup(
        <ChatScheduleList
          now={now}
          schedules={[]}
          disabled={false}
          onRun={vi.fn()}
          onPause={vi.fn()}
          onEnd={vi.fn()}
        />,
      ),
    ).toBe("");
  });

  it("gives each schedule its own Run Now, Pause or Resume, and End", () => {
    const schedules = [schedule(), schedule({ scheduleId: "sched-0000000b", paused: true })];
    const html = renderToStaticMarkup(
      <ChatScheduleList
        now={now}
        schedules={schedules}
        disabled={false}
        onRun={vi.fn()}
        onPause={vi.fn()}
        onEnd={vi.fn()}
      />,
    );
    expect(html).toContain('aria-label="Timers"');
    expect(html).toContain("Every 1 hour");
    expect(html).toContain(">1h 0m 0s<");
    expect(html).toContain(">Paused<");
    expect(html.match(/Actions for Check the deploy/g)?.length).toBeGreaterThanOrEqual(2);

    const onRun = vi.fn();
    const onPause = vi.fn();
    const onEnd = vi.fn();
    const items = elements(
      ChatScheduleList({ now, schedules, disabled: false, onRun, onPause, onEnd }),
    );
    const labelled = (text: string) => items.filter((item) => item.props.label === text);
    expect(labelled("Pause")).toHaveLength(1);
    expect(labelled("Resume")).toHaveLength(1);
    expect(labelled("End").every((item) => item.props.kind === "danger")).toBe(true);
    const click = (text: string) => {
      const item = labelled(text)[0];
      if (!item) throw new Error(`Missing ${text}`);
      (item.props.onClick as () => void)();
    };
    expect(labelled("Run Now")).toHaveLength(2);
    click("Run Now");
    expect(onRun).toHaveBeenCalledWith(schedules[0]);
    click("Resume");
    expect(onPause).toHaveBeenCalledWith(schedules[1], false);
    click("End");
    expect(onEnd).toHaveBeenCalledWith(schedules[0]);
  });

  it("cannot pause a schedule with no runs left", () => {
    const items = elements(
      ChatScheduleList({
        now,
        schedules: [finished()],
        disabled: false,
        onRun: vi.fn(),
        onPause: vi.fn(),
        onEnd: vi.fn(),
      }),
    );
    expect(items.find((item) => item.props.label === "Pause")?.props.disabled).toBe(true);
  });

  it("names each schedule's owner and kind on the Schedules page", () => {
    const assistants = new Map([["a1", "Docs Keeper"]]);
    expect(ownerLabel({ kind: "relay" }, assistants)).toBe("Relay");
    expect(ownerLabel({ kind: "assistant", id: "a1" }, assistants)).toBe("Docs Keeper");
    expect(ownerLabel({ kind: "assistant", id: "gone" }, assistants)).toBe("Custom Assistant");
    expect(ownerLabel({ kind: "chat", id: "c1" }, assistants)).toBe("Project chat");
    expect(scheduleKind({ when: "once, at 2026-12-17T13:00:00.000Z" })).toBe("Reminder");
    expect(scheduleKind({ when: "every 1 hour" })).toBe("Recurring");
    expect(scheduleKind({ when: "every 6 hours", goal: { statement: "S", doneWhen: "D" } })).toBe(
      "Goal",
    );
  });

  it("renders nothing while a portal target ref is still null, and renders inline when no target is supplied", () => {
    const props = {
      schedules: [schedule()],
      busy: false,
      disabled: false,
      onRun: vi.fn(),
      onPause: vi.fn(),
      onEnd: vi.fn(),
    };
    expect(renderToStaticMarkup(<ChatTimers {...props} target={null} />)).toBe("");
    expect(renderToStaticMarkup(<ChatTimers {...props} target={undefined} />)).toContain(
      "chat-timer-button",
    );
  });
});
