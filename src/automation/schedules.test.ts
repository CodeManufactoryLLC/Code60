import { describe, expect, it, vi } from "vitest";
import {
  type AutomationState,
  type ConversationSchedule,
  parseAutomationState,
  type ScheduleDraft,
  type ScheduleInbox,
  type ScheduleOwner,
  type ScheduleSummary,
  type WatchedLine,
} from "../contracts/index.js";
import { ActionRegistry } from "./handlers.js";
import { Scheduler } from "./scheduler.js";
import type { ScheduleSignals } from "./schedules.js";
import { emptyState, type StateWriter } from "./store.js";

const relay: ScheduleOwner = { kind: "relay" };
const chat: ScheduleOwner = { kind: "chat", id: "c0ffee00-0000-4000-8000-000000000001" };
const assistant: ScheduleOwner = { kind: "assistant", id: "a55e0000-0000-4000-8000-000000000002" };
const START = "2026-12-17T10:00:00.000Z";
const every = (everyMinutes: number) => ({
  type: "interval" as const,
  everyMinutes,
  anchor: START,
});

function setup(initial: AutomationState = emptyState()) {
  let now = new Date(START);
  const store: StateWriter = {
    state: structuredClone(initial),
    save: vi.fn(async (state: AutomationState) => {
      Object.assign(store, { state: structuredClone(state) });
    }),
  };
  let lines: Record<string, WatchedLine> = {};
  const changed = vi.fn<(owner: ScheduleOwner, due: boolean) => void>();
  const workersBusy = vi.fn<(owner: ScheduleOwner) => boolean>(() => false);
  const signals: ScheduleSignals & {
    changed: typeof changed;
    workersBusy: typeof workersBusy;
  } = {
    changed,
    workersBusy,
    readLines: vi.fn(async (_owner: ScheduleOwner, projects: readonly string[]) =>
      Object.fromEntries(projects.map((project) => [project, lines[project] ?? null])),
    ),
  };

  const scheduler = new Scheduler(store, new ActionRegistry(), () => now, signals);
  return {
    store,
    signals,
    scheduler,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    setLines(next: Record<string, WatchedLine>) {
      lines = next;
    },
    create: (owner: ScheduleOwner, draft: ScheduleDraft, setByTask?: string) =>
      scheduler.request({
        action: "scheduleCreate",
        owner,
        draft,
        setBy: "agent",
        ...(setByTask ? { setByTask } : {}),
      }) as Promise<ScheduleSummary>,
    inbox: (owner: ScheduleOwner) =>
      scheduler.request({ action: "scheduleInbox", owner }) as Promise<ScheduleInbox>,
    list: (owner?: ScheduleOwner) =>
      scheduler.request({ action: "schedules", ...(owner ? { owner } : {}) }) as Promise<
        ScheduleSummary[]
      >,
  };
}

const MINUTE = 60_000;

describe("conversation schedules", () => {
  it("saves a due run as pending before telling the owner, and clears it on delivery", async () => {
    const t = setup();
    const created = await t.create(chat, { name: "Check CI", brief: "Look at CI", when: every(5) });
    expect(created.nextRunAt).toBe("2026-12-17T10:05:00.000Z");
    t.advance(5 * MINUTE);
    t.signals.changed.mockImplementation((_owner: ScheduleOwner, due: boolean) => {
      // The run is already saved when the owner hears about it.
      if (due) expect(t.store.state.schedules[0]?.pending).not.toBeNull();
    });
    await t.scheduler.tick();
    expect(t.signals.changed).toHaveBeenCalledWith(chat, true);
    const inbox = await t.inbox(chat);
    expect(inbox.runs).toHaveLength(1);
    expect(inbox.runs[0]).toMatchObject({ name: "Check CI", brief: "Look at CI", merged: 0 });
    // No history row is written for a conversation's run.
    expect(t.store.state.executions).toHaveLength(0);
    const run = inbox.runs[0] as NonNullable<(typeof inbox.runs)[number]>;
    await t.scheduler.request({
      action: "scheduleDelivered",
      owner: chat,
      runs: [{ id: run.scheduleId, dueAt: run.dueAt, merged: run.merged }],
      notices: [],
    });
    expect((await t.inbox(chat)).runs).toHaveLength(0);
    expect((await t.list(chat))[0]?.lastRun?.at).toBe("2026-12-17T10:05:00.000Z");
  });

  it("merges a run that comes due again while the earlier one waits", async () => {
    const t = setup();
    await t.create(chat, { name: "Poll", brief: "Poll", when: every(1) });
    for (let index = 0; index < 3; index++) {
      t.advance(MINUTE);
      await t.scheduler.tick();
    }
    const { runs } = await t.inbox(chat);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.merged).toBe(2);
    expect(runs[0]?.dueAt).toBe("2026-12-17T10:01:00.000Z");
  });

  it("keeps a run waiting when it merged after the owner read it", async () => {
    const t = setup();
    await t.create(chat, { name: "Poll", brief: "Poll", when: every(1) });
    t.advance(MINUTE);
    await t.scheduler.tick();
    const [read] = (await t.inbox(chat)).runs;
    t.advance(MINUTE);
    await t.scheduler.tick();
    await t.scheduler.request({
      action: "scheduleDelivered",
      owner: chat,
      runs: [{ id: read?.scheduleId ?? "", dueAt: read?.dueAt ?? "", merged: read?.merged ?? 0 }],
      notices: [],
    });
    expect((await t.inbox(chat)).runs[0]?.merged).toBe(1);
  });

  it.each([assistant, chat])(
    "sends a quiet run when no $kind worker is in a turn, so the schedule never sleeps for good",
    async (owner) => {
      const t = setup();
      await t.create(owner, {
        name: "PR",
        brief: "See whether the PR merged",
        when: every(15),
        onlyIfChanged: true,
      });
      t.signals.workersBusy.mockReturnValue(true);
      t.advance(15 * MINUTE);
      await t.scheduler.tick();
      expect((await t.inbox(owner)).runs).toHaveLength(0);
      expect((await t.list(owner))[0]?.quietSkips).toBe(1);
      t.signals.workersBusy.mockReturnValue(false);
      t.advance(15 * MINUTE);
      await t.scheduler.tick();
      expect(t.signals.workersBusy).toHaveBeenLastCalledWith(owner);
      expect((await t.inbox(owner)).runs[0]).toMatchObject({ name: "PR", changes: [] });
      expect((await t.list(owner))[0]?.quietSkips).toBe(0);
    },
  );

  it("skips Relay's quiet runs even with no worker in a turn", async () => {
    const t = setup();
    await t.create(relay, { name: "Line", brief: "Go", when: every(15), onlyIfChanged: true });
    t.advance(15 * MINUTE);
    await t.scheduler.tick();
    expect((await t.inbox(relay)).runs).toHaveLength(0);
    expect((await t.list(relay))[0]?.quietSkips).toBe(1);
  });

  it("skips a quiet run with no message, however long it stays quiet", async () => {
    const t = setup();
    t.signals.workersBusy.mockReturnValue(true);
    await t.create(assistant, {
      name: "Goal",
      brief: "Work toward it",
      goal: { statement: "Ship it", doneWhen: "PR merged" },
      when: every(15),
      onlyIfChanged: true,
    });
    for (let index = 0; index < 20; index++) {
      t.advance(15 * MINUTE);
      await t.scheduler.tick();
    }
    expect((await t.inbox(assistant)).runs).toHaveLength(0);
    expect((await t.list(assistant))[0]?.quietSkips).toBe(20);
    expect(t.signals.changed).not.toHaveBeenCalledWith(assistant, true);
    await t.scheduler.request({ action: "scheduleWorkerTurn", owner: assistant });
    await t.scheduler.request({ action: "scheduleWorkerTurn", owner: assistant });
    t.advance(15 * MINUTE);
    await t.scheduler.tick();
    const { runs } = await t.inbox(assistant);
    expect(runs[0]?.changes).toEqual(["2 worker turns ended in this conversation"]);
    expect((await t.list(assistant))[0]?.quietSkips).toBe(0);
  });

  it("watches a project's Factory for Relay only", async () => {
    const t = setup();
    const project = "/work/app";
    t.setLines({ [project]: { s1: { title: "Login", stage: "ready" } } });
    await expect(
      t.create(assistant, {
        name: "Factory",
        brief: "Watch",
        when: every(15),
        onlyIfChanged: true,
        projects: [project],
      }),
    ).rejects.toThrow("Only Relay watches a project's Factory");
    await t.create(relay, {
      name: "Factory",
      brief: "Watch",
      when: every(15),
      onlyIfChanged: true,
      projects: [project],
    });
    t.advance(15 * MINUTE);
    await t.scheduler.tick();
    expect((await t.inbox(relay)).runs).toHaveLength(0);
    t.setLines({ [project]: { s1: { title: "Login", stage: "factory-building" } } });
    t.advance(15 * MINUTE);
    await t.scheduler.tick();
    expect((await t.inbox(relay)).runs[0]?.changes).toEqual([
      `"Login" moved from ready to factory-building in ${project}`,
    ]);
  });

  it("refuses a goal from a project chat and an unreadable Factory", async () => {
    const t = setup();
    await expect(
      t.create(chat, {
        name: "Goal",
        brief: "Do it",
        goal: { statement: "Ship", doneWhen: "Merged" },
        when: every(15),
      }),
    ).rejects.toThrow("Only Relay and Custom Assistants own goals");
    await expect(
      t.create(relay, {
        name: "Factory",
        brief: "Watch",
        when: every(15),
        onlyIfChanged: true,
        projects: ["/nowhere"],
      }),
    ).rejects.toThrow("could not read the Factory in /nowhere");
  });

  it("limits schedules and goals per conversation", async () => {
    const t = setup();
    for (let index = 0; index < 3; index++)
      await t.create(relay, {
        name: `Goal ${index}`,
        brief: "Go",
        goal: { statement: "Ship", doneWhen: "Merged" },
        when: every(15),
      });
    await expect(
      t.create(relay, {
        name: "Goal 4",
        brief: "Go",
        goal: { statement: "Ship", doneWhen: "Merged" },
        when: every(15),
      }),
    ).rejects.toThrow("3 schedules with a goal");
    for (let index = 0; index < 7; index++)
      await t.create(relay, { name: `Duty ${index}`, brief: "Go", when: every(60) });
    await expect(
      t.create(relay, { name: "One more", brief: "Go", when: every(60) }),
    ).rejects.toThrow("already owns 10 schedules");
  });

  it("runs a one-time schedule once and ends it once delivered", async () => {
    const t = setup();
    await t.create(chat, {
      name: "Remind",
      brief: "Check the deploy",
      when: { type: "once", at: "2026-12-17T10:30:00.000Z" },
    });
    t.advance(30 * MINUTE);
    await t.scheduler.tick();
    const [run] = (await t.inbox(chat)).runs;
    expect(run?.when).toBe("once, at 2026-12-17T10:30:00.000Z");
    t.advance(MINUTE);
    await t.scheduler.tick();
    expect((await t.inbox(chat)).runs[0]?.merged).toBe(0);
    await t.scheduler.request({
      action: "scheduleDelivered",
      owner: chat,
      runs: [{ id: run?.scheduleId ?? "", dueAt: run?.dueAt ?? "", merged: 0 }],
      notices: [],
    });
    expect(await t.list(chat)).toEqual([]);
  });

  it("refuses a one-time schedule too soon or too far away", async () => {
    const t = setup();
    await expect(
      t.create(chat, { name: "Now", brief: "Go", when: { type: "once", at: START } }),
    ).rejects.toThrow("at least 10 seconds");
    await expect(
      t.create(chat, {
        name: "Later",
        brief: "Go",
        when: { type: "once", at: "2026-12-30T10:00:00.000Z" },
      }),
    ).rejects.toThrow("at most 7 days");
  });

  it("stops after its last run", async () => {
    const t = setup();
    await t.create(chat, { name: "Twice", brief: "Go", when: every(1), times: 2 });
    t.advance(MINUTE);
    await t.scheduler.tick();
    let [run] = (await t.inbox(chat)).runs;
    expect(run?.when).toBe("every 1 minute; 1 more run");
    await t.scheduler.request({
      action: "scheduleDelivered",
      owner: chat,
      runs: [{ id: run?.scheduleId ?? "", dueAt: run?.dueAt ?? "", merged: 0 }],
      notices: [],
    });
    t.advance(MINUTE);
    await t.scheduler.tick();
    [run] = (await t.inbox(chat)).runs;
    expect((await t.list(chat))[0]?.nextRunAt).toBeUndefined();
    await t.scheduler.request({
      action: "scheduleDelivered",
      owner: chat,
      runs: [{ id: run?.scheduleId ?? "", dueAt: run?.dueAt ?? "", merged: 0 }],
      notices: [],
    });
    expect(await t.list(chat)).toEqual([]);
  });

  it("records a run's outcome only after a run was delivered", async () => {
    const t = setup();
    const created = await t.create(chat, {
      name: "Triage",
      brief: "Label issues",
      eachRunDoneWhen: "Every new issue has a label",
      when: every(60),
    });
    await expect(
      t.scheduler.request({
        action: "scheduleReport",
        owner: chat,
        id: created.scheduleId,
        outcome: "done",
        note: "All labelled",
      }),
    ).rejects.toThrow("no delivered run");
    t.advance(60 * MINUTE);
    await t.scheduler.tick();
    const [run] = (await t.inbox(chat)).runs;
    expect(run?.eachRunDoneWhen).toBe("Every new issue has a label");
    await t.scheduler.request({
      action: "scheduleDelivered",
      owner: chat,
      runs: [{ id: created.scheduleId, dueAt: run?.dueAt ?? "", merged: 0 }],
      notices: [],
    });
    await t.scheduler.request({
      action: "scheduleReport",
      owner: chat,
      id: created.scheduleId,
      outcome: "not_done",
      note: "Two left",
    });
    expect((await t.list(chat))[0]?.lastRun).toMatchObject({
      outcome: "not_done",
      note: "Two left",
    });
  });

  it("reaches only the owner's own schedules", async () => {
    const t = setup();
    const created = await t.create(chat, { name: "Mine", brief: "Go", when: every(5) });
    await expect(
      t.scheduler.request({ action: "scheduleEnd", id: created.scheduleId, owner: relay }),
    ).rejects.toThrow("This conversation has no schedule");
    expect(await t.list(relay)).toEqual([]);
    await t.scheduler.request({ action: "scheduleEnd", id: created.scheduleId, owner: chat });
    expect(await t.list(chat)).toEqual([]);
    // The owner ended it itself: nothing to tell.
    expect((await t.inbox(chat)).notices).toEqual([]);
  });

  it("tells the owner once when the person ends or pauses a schedule", async () => {
    const t = setup();
    const a = await t.create(assistant, { name: "A", brief: "Go", when: every(5) });
    const b = await t.create(assistant, { name: "B", brief: "Go", when: every(5) });
    await t.scheduler.request({ action: "scheduleEnd", id: a.scheduleId });
    await t.scheduler.request({ action: "scheduleSetEnabled", id: b.scheduleId, enabled: false });
    t.advance(5 * MINUTE);
    await t.scheduler.tick();
    const inbox = await t.inbox(assistant);
    expect(inbox.runs).toEqual([]);
    expect(inbox.notices.map((notice) => [notice.name, notice.change])).toEqual([
      ["A", "ended"],
      ["B", "paused"],
    ]);
    await t.scheduler.request({
      action: "scheduleDelivered",
      owner: assistant,
      runs: [],
      notices: inbox.notices,
    });
    expect((await t.inbox(assistant)).notices).toEqual([]);
    expect((await t.list(assistant))[0]?.paused).toBe(true);
  });

  it("saves a hold across restarts", async () => {
    const t = setup();
    await t.scheduler.request({ action: "scheduleHold", owner: relay, held: true });
    expect((await t.inbox(relay)).held).toBe(true);
    const restarted = setup(t.store.state);
    await restarted.scheduler.initialize();
    expect((await restarted.inbox(relay)).held).toBe(true);
    await restarted.scheduler.request({ action: "scheduleHold", owner: relay, held: false });
    expect((await restarted.inbox(relay)).held).toBe(false);
  });

  it("ends the schedules an undone request set", async () => {
    const t = setup();
    await t.create(chat, { name: "Kept", brief: "Go", when: every(5) }, "task-1");
    await t.create(chat, { name: "Undone", brief: "Go", when: every(5) }, "task-2");
    await t.create(chat, { name: "Person", brief: "Go", when: every(5) });
    await t.scheduler.request({ action: "scheduleRetain", owner: chat, tasks: ["task-1"] });
    expect((await t.list(chat)).map((entry) => entry.name).sort()).toEqual(["Kept", "Person"]);
    await t.scheduler.request({ action: "scheduleRetain", owner: chat });
    expect(await t.list(chat)).toEqual([]);
  });

  it("records missed recurring runs once after a restart and delivers a missed one-time run", async () => {
    const t = setup();
    await t.create(chat, { name: "Every 5", brief: "Go", when: every(5) });
    await t.create(chat, {
      name: "Once",
      brief: "Go",
      when: { type: "once", at: "2026-12-17T10:20:00.000Z" },
    });
    // The backend was stopped for an hour.
    const restarted = setup(t.store.state);
    restarted.advance(60 * MINUTE);
    await restarted.scheduler.initialize();
    const listed = await restarted.list(chat);
    const recurring = listed.find((entry) => entry.name === "Every 5");
    expect(recurring?.missed).toEqual({ at: "2026-12-17T10:05:00.000Z", count: 12 });
    expect(recurring?.nextRunAt).toBe("2026-12-17T11:05:00.000Z");
    await restarted.scheduler.tick();
    const { runs } = await restarted.inbox(chat);
    expect(runs.map((run) => [run.name, run.dueAt])).toEqual([
      ["Once", "2026-12-17T10:20:00.000Z"],
    ]);
  });

  it("holds every schedule while everything is paused, without catching up", async () => {
    const t = setup();
    await t.create(chat, { name: "Poll", brief: "Go", when: every(5) });
    await t.scheduler.request({ action: "pauseAll", cancelActive: false });
    t.advance(30 * MINUTE);
    await t.scheduler.tick();
    expect((await t.inbox(chat)).runs).toEqual([]);
    await t.scheduler.request({ action: "resumeAll" });
    expect((await t.list(chat))[0]?.nextRunAt).toBe("2026-12-17T10:35:00.000Z");
  });

  it("keeps running conversation schedules while a leftover agent blocks jobs", async () => {
    const t = setup({
      ...emptyState(),
      block: { reason: "leftover_agent", executionId: null, runId: null },
    });
    await t.create(chat, { name: "Poll", brief: "Go", when: every(5) });
    t.advance(5 * MINUTE);
    await t.scheduler.tick();
    expect((await t.inbox(chat)).runs).toHaveLength(1);
  });

  it("migrates format 1 and 2 state to format 3 with no schedules", () => {
    const format2 = { ...emptyState(), format: 2 } as Record<string, unknown>;
    delete format2.schedules;
    delete format2.held;
    delete format2.notices;
    expect(parseAutomationState(format2)).toEqual(emptyState());
    expect(
      parseAutomationState({
        format: 1,
        revision: 0,
        sequence: 0,
        pausedAll: false,
        block: null,
        automations: [],
        executions: [],
      }),
    ).toEqual(emptyState());
    expect(() => parseAutomationState({ ...emptyState(), format: 4 })).toThrow();
  });

  it("refuses a schedule with a field it does not know", () => {
    const schedule = {
      id: "sched-00000000",
      owner: chat,
      name: "X",
      brief: "Y",
      when: every(5),
      setAt: START,
      setBy: "agent",
      enabled: true,
      nextRunAt: null,
      pending: null,
      quietSkips: 0,
      workerTurns: 0,
      baseline: {},
    } satisfies ConversationSchedule;
    expect(() =>
      parseAutomationState({ ...emptyState(), schedules: [{ ...schedule, extra: 1 }] }),
    ).toThrow();
    expect(parseAutomationState({ ...emptyState(), schedules: [schedule] }).schedules).toHaveLength(
      1,
    );
  });
});
