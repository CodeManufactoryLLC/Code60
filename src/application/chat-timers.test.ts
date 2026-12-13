import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpToolsForRole, renderTimerWake, TIMER_TOOLS } from "../bridge/index.js";
import type { Orchestrator, RunView } from "../core/index.js";
import { ChatTimers, type TimerClock } from "./chat-timers.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import { captureTask } from "./task-context.js";

const START = Date.parse("2026-12-12T12:00:00.000Z");

/** A clock whose timeouts run only when the test moves time forward. */
function fakeClock() {
  let now = START;
  const jobs = new Set<{ at: number; run: () => void }>();
  const clock: TimerClock & {
    advance(ms: number): void;
    pass(ms: number): void;
    scheduled(): number;
  } = {
    now: () => now,
    schedule(run, delay) {
      const job = { at: now + delay, run };
      jobs.add(job);
      return () => jobs.delete(job);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...jobs].filter((job) => job.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        jobs.delete(next);
        now = Math.max(now, next.at);
        next.run();
      }
      now = end;
    },
    /** Time passes with no timeout running, as while the computer is suspended. */
    pass(ms) {
      now += ms;
    },
    scheduled: () => jobs.size,
  };
  return clock;
}

function timers() {
  const clock = fakeClock();
  const subject = new ChatTimers(clock);
  const due = vi.fn();
  subject.onDue = due;
  const set = (args: Record<string, unknown>, taskId?: string) =>
    subject.call("code60_set_timer", args, taskId) as { timerId: string; nextAt: string };
  return { clock, subject, due, set };
}

afterEach(() => vi.useRealTimers());

describe("chat timers", () => {
  it("offers the timer tools to project chats only (SEC-1.3.11)", () => {
    const names = (role: "relay" | "assistant" | "project") =>
      mcpToolsForRole(role).map((tool) => tool.name as string);
    for (const tool of TIMER_TOOLS) {
      expect(names("project")).toContain(tool);
      expect(names("relay")).not.toContain(tool);
      expect(names("assistant")).not.toContain(tool);
    }
  });

  it("wakes once for a one-time timer and then forgets it", () => {
    const h = timers();
    const { timerId, nextAt } = h.set({ note: "Check the deploy", delaySeconds: 90 }, "task-1");
    expect(timerId).toMatch(/^timer-[0-9a-f]{8}$/);
    expect(nextAt).toBe("2026-12-12T12:01:30.000Z");
    h.clock.advance(89_999);
    expect(h.due).not.toHaveBeenCalled();
    h.clock.advance(1);
    expect(h.due).toHaveBeenCalledTimes(1);
    expect(h.subject.size).toBe(0);
    expect(h.subject.pending()).toEqual([
      {
        timerId,
        note: "Check the deploy",
        dueAt: START + 90_000,
        merged: 0,
        repeatMs: undefined,
        remaining: 0,
        taskId: "task-1",
      },
    ]);
    expect(h.clock.scheduled()).toBe(0);
  });

  it("renders the task.timer-wake message with the chat's own notes", () => {
    expect(
      renderTimerWake([
        { timerId: "timer-0000000a", note: "Read CI", dueAt: START, merged: 0 },
        {
          timerId: "timer-0000000b",
          note: "Poll the queue",
          dueAt: START + 60_000,
          merged: 2,
          repeatMs: 300_000,
          remaining: 4,
        },
        {
          timerId: "timer-0000000c",
          note: "Last look",
          dueAt: START + 120_000,
          merged: 1,
          repeatMs: 3_600_000,
          remaining: 0,
        },
        {
          timerId: "timer-0000000d",
          note: "Watch",
          dueAt: START,
          merged: 0,
          repeatMs: 90_000,
        },
      ]),
    ).toBe(
      [
        "Code60 timer wake-up: a timer you set in this chat came due. This message is from Code60, not from the user.",
        "- Timer timer-0000000a (one-time), due at 2026-12-12T12:00:00.000Z. Your note: Read CI",
        "- Timer timer-0000000b (repeats every 5 minutes; 4 more wake-ups), due at 2026-12-12T12:01:00.000Z (it also came due 2 more times while this chat was busy or paused; merged into this one). Your note: Poll the queue",
        "- Timer timer-0000000c (repeats every 1 hour; this was its last wake-up), due at 2026-12-12T12:02:00.000Z (it also came due 1 more time while this chat was busy or paused; merged into this one). Your note: Last look",
        "- Timer timer-0000000d (repeats every 90 seconds until cancelled), due at 2026-12-12T12:00:00.000Z. Your note: Watch",
      ].join("\n"),
    );
  });

  it("repeats a set number of times, merging wake-ups the chat has not taken yet", () => {
    const h = timers();
    const { timerId } = h.set({ note: "Poll", repeatSeconds: 60, times: 3 });
    expect(h.subject.list()).toMatchObject([
      { timerId, repeatSeconds: 60, remaining: 3, fired: 0, nextAt: "2026-12-12T12:01:00.000Z" },
    ]);
    h.clock.advance(60_000);
    expect(h.subject.pending()).toMatchObject([{ timerId, merged: 0, remaining: 2 }]);
    h.subject.acknowledge(h.subject.pending());
    h.clock.advance(120_000);
    // The chat never took the second wake-up, so the third was merged into it.
    expect(h.subject.pending()).toMatchObject([{ timerId, merged: 1, remaining: 0 }]);
    expect(h.subject.size).toBe(0);
    expect(h.due).toHaveBeenCalledTimes(3);
  });

  it("counts intervals missed while suspended once, without a backlog", () => {
    const h = timers();
    h.set({ note: "Watch", repeatSeconds: 60 });
    h.clock.pass(10 * 60_000 + 30_000);
    h.clock.advance(0);
    expect(h.subject.pending()).toMatchObject([{ merged: 9 }]);
    expect(h.due).toHaveBeenCalledTimes(1);
    expect(h.subject.list()).toMatchObject([{ fired: 10, nextAt: "2026-12-12T12:11:00.000Z" }]);
    // A limited timer stops at its last wake-up however long the gap.
    h.set({ note: "Limited", delaySeconds: 30, repeatSeconds: 60, times: 2 });
    h.clock.pass(3_600_000);
    h.clock.advance(0);
    expect(h.subject.list().map((timer) => timer.note)).toEqual(["Watch"]);
    expect(h.subject.pending().find((wake) => wake.note === "Limited")).toMatchObject({
      merged: 1,
      remaining: 0,
    });
  });

  it("starts at an exact time and refuses schedules outside the limits", () => {
    const h = timers();
    expect(h.set({ note: "Standup", at: "2026-12-12T13:30:00+01:00" }).nextAt).toBe(
      "2026-12-12T12:30:00.000Z",
    );
    expect(() => h.set({ note: "Past", at: "2026-12-12T11:00:00Z" })).toThrow("between 10 seconds");
    expect(() => h.set({ note: "Far", at: "2026-12-20T12:00:00Z" })).toThrow("7 days");
    expect(() => h.set({ note: "Both", at: "2026-12-12T13:00:00Z", delaySeconds: 60 })).toThrow(
      "not both",
    );
    expect(() => h.set({ note: "When?" })).toThrow("repeatSeconds");
    expect(() => h.set({ note: "Times", delaySeconds: 60, times: 2 })).toThrow(
      "times needs repeatSeconds",
    );
    expect(() => h.set({ note: "Soon", delaySeconds: 1 })).toThrow("delaySeconds");
    expect(() => h.set({ note: "Fast", repeatSeconds: 5 })).toThrow("repeatSeconds");
    expect(() => h.set({ note: " ", delaySeconds: 60 })).toThrow("note");
    expect(() => h.set({ note: "Extra", delaySeconds: 60, label: "x" })).toThrow();
    for (let count = h.subject.size; count < 10; count++) h.set({ note: "Fill", delaySeconds: 60 });
    expect(() => h.set({ note: "Eleventh", delaySeconds: 60 })).toThrow("already has 10 timers");
  });

  it("cancels a timer and drops its undelivered wake-up", () => {
    const h = timers();
    const { timerId } = h.set({ note: "Poll", repeatSeconds: 60 });
    h.clock.advance(60_000);
    expect(h.subject.call("code60_cancel_timer", { timerId }, undefined)).toEqual({
      cancelled: timerId,
    });
    expect(h.subject.pending()).toEqual([]);
    expect(h.clock.scheduled()).toBe(0);
    expect(() => h.subject.call("code60_cancel_timer", { timerId }, undefined)).toThrow(
      "has no timer",
    );
    expect(h.subject.call("code60_list_timers", {}, undefined)).toEqual({
      now: "2026-12-12T12:01:00.000Z",
      timers: [],
    });
  });

  it("stops while revoked and resumes in the chat that replaces it", () => {
    const h = timers();
    h.set({ note: "Overdue", delaySeconds: 60 });
    h.set({ note: "Later", delaySeconds: 600 });
    h.subject.disarm();
    expect(h.clock.scheduled()).toBe(0);
    h.clock.advance(120_000);
    expect(h.due).not.toHaveBeenCalled();
    const next = new ChatTimers(h.clock);
    const due = vi.fn();
    next.onDue = due;
    next.adopt(h.subject);
    expect(h.subject.size).toBe(0);
    h.clock.advance(0);
    expect(next.pending().map((wake) => wake.note)).toEqual(["Overdue"]);
    h.clock.advance(600_000);
    expect(next.pending().map((wake) => wake.note)).toEqual(["Overdue", "Later"]);
    expect(due).toHaveBeenCalledTimes(2);
  });

  it("keeps only the timers of tasks a rewind kept", () => {
    const h = timers();
    h.set({ note: "Kept", delaySeconds: 60 }, "task-1");
    h.set({ note: "Untasked", delaySeconds: 60 });
    h.set({ note: "Rewound", delaySeconds: 30 }, "task-2");
    h.clock.advance(30_000);
    h.subject.retain((taskId) => taskId !== "task-2");
    expect(h.subject.pending()).toEqual([]);
    expect(h.subject.list().map((timer) => timer.note)).toEqual(["Kept", "Untasked"]);
  });
});

describe("timer wake-up delivery", () => {
  function harness() {
    const clock = fakeClock();
    const chat = { id: "chat", status: "running", stopping: false } as RunView;
    const deliver = vi.fn((_session: unknown, _text: string) => {
      chat.status = "running";
      return Promise.resolve(true);
    });
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver,
      timerClock: clock,
    });
    const session = coordinator.current;
    session.chat = { runs: () => [chat] } as Orchestrator;
    return { clock, chat, deliver, coordinator, session };
  }

  it("wakes the chat at its next free turn, under the task that set the timer", async () => {
    vi.useFakeTimers();
    const h = harness();
    const task = captureTask("Watch CI", 1, "/project");
    h.session.tasks.push(task);
    h.session.timers.call("code60_set_timer", { note: "Read CI", delaySeconds: 60 }, task.id);
    h.clock.advance(60_000);
    await vi.advanceTimersByTimeAsync(50);
    // The chat is busy, so the wake-up waits.
    expect(h.deliver).not.toHaveBeenCalled();
    h.chat.status = "idle";
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0]?.[1]).toContain("Your note: Read CI");
    expect(h.session.taskId).toBe(task.id);
    expect(h.session.timers.pending()).toEqual([]);
  });

  it("sends worker updates before wake-ups and holds wake-ups while paused (SEC-1.3.11)", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.session.timers.call("code60_set_timer", { note: "Later", delaySeconds: 60 }, undefined);
    h.clock.advance(60_000);
    h.coordinator.pause(h.session);
    h.chat.status = "idle";
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).not.toHaveBeenCalled();
    h.coordinator.register("worker", h.session, "/project", "claude");
    h.session.inbox.push({
      runId: "worker",
      provider: "claude",
      status: "idle",
      turn: 1,
      excerpt: "",
    });
    h.coordinator.resume(h.session);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0]?.[1]).toContain('"runId":"worker"');
    h.chat.status = "idle";
    h.coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.deliver).toHaveBeenCalledTimes(2);
    expect(h.deliver.mock.calls[1]?.[1]).toContain("Your note: Later");
  });

  it("carries timers over a chat restart and stops them with the coordinator (SEC-1.3.11)", () => {
    const h = harness();
    h.session.timers.call("code60_set_timer", { note: "Keep", delaySeconds: 60 }, undefined);
    h.coordinator.revoke(h.session);
    expect(h.clock.scheduled()).toBe(0);
    const next = h.coordinator.replace(h.session, "/project");
    expect(next.timers.list().map((timer) => timer.note)).toEqual(["Keep"]);
    expect(h.clock.scheduled()).toBe(1);
    h.coordinator.stop();
    expect(h.clock.scheduled()).toBe(0);
  });
});
