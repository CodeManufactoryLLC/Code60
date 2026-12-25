import { describe, expect, it, vi } from "vitest";
import {
  type AutomationState,
  type ConversationSchedule,
  parseAutomationState,
  type ScheduleDraft,
  type ScheduleInbox,
  type ScheduleOwner,
  type ScheduleRun,
  type ScheduleSummary,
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
  const changed = vi.fn<(owner: ScheduleOwner, due: boolean) => void>();
  const workersBusy = vi.fn<(owner: ScheduleOwner) => boolean>(() => false);
  const inFlight = vi.fn<(owner: ScheduleOwner, id: string) => ScheduleRun | undefined>();
  const withdrawn = vi.fn<(owner: ScheduleOwner, id: string) => void>();
  const changes = vi.fn<
    (owner: ScheduleOwner, id: string) => Promise<readonly string[] | undefined>
  >(async () => undefined);
  const signals: ScheduleSignals & {
    changed: typeof changed;
    workersBusy: typeof workersBusy;
    inFlight: typeof inFlight;
    withdrawn: typeof withdrawn;
    changes: typeof changes;
  } = {
    changed,
    workersBusy,
    inFlight,
    withdrawn,
    changes,
  };

  const scheduler = new Scheduler(store, new ActionRegistry(), () => now, signals);
  return {
    store,
    signals,
    scheduler,
    now: () => now,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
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

  describe("run now", () => {
    const runNow = (t: ReturnType<typeof setup>, id: string) =>
      t.scheduler.request({ action: "scheduleRunNow", id }) as Promise<ScheduleSummary>;
    const deliver = async (t: ReturnType<typeof setup>, owner: ScheduleOwner) => {
      const { runs, notices } = await t.inbox(owner);
      await t.scheduler.request({
        action: "scheduleDelivered",
        owner,
        runs: runs.map((run) => ({ id: run.scheduleId, dueAt: run.dueAt, merged: run.merged })),
        notices,
      });
    };

    it("adds one extra run and leaves the next run and the runs left alone", async () => {
      const t = setup();
      const draft = { name: "Poll", brief: "Poll", when: every(60), times: 3 };
      const { scheduleId, nextRunAt } = await t.create(chat, draft);
      t.advance(MINUTE);
      const ran = await runNow(t, scheduleId);
      expect(ran).toMatchObject({ nextRunAt, runsLeft: 3, pending: { merged: 0 } });
      expect(t.signals.changed).toHaveBeenLastCalledWith(chat, true, true);
      // Asked twice while it waits, it runs once.
      t.advance(MINUTE);
      await runNow(t, scheduleId);
      expect((await t.inbox(chat)).runs).toMatchObject([
        { dueAt: "2026-12-17T10:01:00.000Z", merged: 0 },
      ]);
      await deliver(t, chat);
      expect((await t.inbox(chat)).runs).toHaveLength(0);
      expect(await t.list(chat)).toMatchObject([{ nextRunAt, runsLeft: 3 }]);
    });

    it("runs when nothing changed, counts what did as seen, and ends the hold of a Stop", async () => {
      const t = setup();
      t.signals.changes = vi.fn(async () => []);
      const draft = { name: "Watch", brief: "Watch", when: every(60), onlyIfChanged: true };
      const { scheduleId } = await t.create(assistant, draft);
      await t.scheduler.request({ action: "scheduleHold", owner: assistant, held: true });
      await t.scheduler.request({ action: "scheduleWorkerTurn", owner: assistant });
      await runNow(t, scheduleId);
      const inbox = await t.inbox(assistant);
      expect(inbox.held).toBe(false);
      expect(inbox.runs[0]?.changes).toEqual(["1 worker turn ended in this conversation"]);
      await deliver(t, assistant);
      await runNow(t, scheduleId);
      expect((await t.inbox(assistant)).runs[0]?.changes).toEqual([]);
      expect(t.signals.changes).toHaveBeenCalledTimes(2);
      // A run that already waits is not a new look at what changed.
      await runNow(t, scheduleId);
      expect(t.signals.changes).toHaveBeenCalledTimes(2);
    });

    it("runs a paused schedule once and keeps it paused", async () => {
      const t = setup();
      const { scheduleId } = await t.create(relay, { name: "P", brief: "P", when: every(60) });
      await t.scheduler.request({ action: "scheduleSetEnabled", id: scheduleId, enabled: false });
      await runNow(t, scheduleId);
      const inbox = await t.inbox(relay);
      expect(inbox.runs).toHaveLength(1);
      // "Do not work on paused schedules" must not arrive with the run.
      expect(inbox.notices).toEqual([]);
      await deliver(t, relay);
      expect(await t.list(relay)).toMatchObject([{ scheduleId, paused: true }]);
      t.advance(120 * MINUTE);
      await t.scheduler.tick();
      expect((await t.inbox(relay)).runs).toHaveLength(0);
      await t.scheduler.request({ action: "scheduleSetEnabled", id: scheduleId, enabled: true });
      expect((await t.list(relay))[0]?.nextRunAt).toBeDefined();
    });

    it("runs a one-time schedule now instead of later", async () => {
      const t = setup();
      const { scheduleId } = await t.create(chat, {
        name: "Remind",
        brief: "Remind",
        when: { type: "once", at: "2026-12-17T11:00:00.000Z" },
      });
      expect(await runNow(t, scheduleId)).not.toHaveProperty("nextRunAt");
      await deliver(t, chat);
      expect(await t.list(chat)).toEqual([]);
      t.advance(120 * MINUTE);
      await t.scheduler.tick();
      expect((await t.inbox(chat)).runs).toHaveLength(0);
      await expect(runNow(t, scheduleId)).rejects.toThrow("Schedule not found.");
    });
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

  it.each([relay, assistant, chat])(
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

  it("consumes a quiet one-time check once and ends it, so it neither repeats nor fires on a later change", async () => {
    const t = setup();
    t.signals.workersBusy.mockReturnValue(true);
    await t.create(relay, {
      name: "Remind",
      brief: "Check the deploy",
      when: { type: "once", at: "2026-12-17T10:01:00.000Z" },
      onlyIfChanged: true,
    });
    t.advance(MINUTE);
    await t.scheduler.tick();
    expect((await t.inbox(relay)).runs).toHaveLength(0);
    // Spent by its quiet check, it ends like a one-time schedule that ran (#1098).
    expect(await t.list(relay)).toEqual([]);
    // The owner set it and ended nothing itself, so there is no notice of a person's change.
    expect((await t.inbox(relay)).notices).toEqual([]);
    const saves = vi.mocked(t.store.save).mock.calls.length;
    for (let second = 0; second < 5; second++) {
      t.advance(1000);
      await t.scheduler.tick();
    }
    expect(vi.mocked(t.store.save).mock.calls.length).toBe(saves);
    // A change after the deadline does not wake the conversation.
    await t.scheduler.request({ action: "scheduleWorkerTurn", owner: relay });
    t.advance(1000);
    await t.scheduler.tick();
    expect((await t.inbox(relay)).runs).toHaveLength(0);
    // Nor does a restart bring the spent check back.
    await t.scheduler.initialize();
    expect(await t.list(relay)).toEqual([]);
  });

  it("never lets spent quiet one-time checks use up the schedule limit (#1098)", async () => {
    const t = setup();
    const check = (index: number) =>
      t.create(assistant, {
        name: `Check ${index}`,
        brief: "Look again",
        when: { type: "once", at: new Date(t.now().getTime() + MINUTE).toISOString() },
        onlyIfChanged: true,
      });
    // A campaign assistant passes what it watches: nothing changed, so each check is quiet.
    t.signals.changes.mockResolvedValue([]);
    for (let index = 0; index < 11; index++) {
      await check(index);
      t.advance(MINUTE);
      await t.scheduler.tick();
    }
    expect(t.signals.changes).toHaveBeenCalledTimes(11);
    expect((await t.inbox(assistant)).runs).toEqual([]);
    expect(await t.list(assistant)).toEqual([]);
    // Ten live schedules still fill the limit.
    for (let index = 0; index < 10; index++) await check(index);
    await expect(check(10)).rejects.toThrow("already owns 10 schedules");
  });

  it("ends at start the spent quiet one-time checks an earlier version left behind (#1098)", async () => {
    const t = setup();
    const draft = {
      name: "Left",
      brief: "Go",
      when: { type: "once" as const, at: "2026-12-17T10:01:00.000Z" },
      onlyIfChanged: true,
    };
    const { scheduleId } = await t.create(assistant, draft);
    const kept = await t.create(assistant, { ...draft, name: "Kept" });
    const saved = structuredClone(t.store.state);
    // As the quiet branch left it: one check spent, nothing waiting, no next run.
    Object.assign(saved.schedules.find((entry) => entry.id === scheduleId) ?? {}, {
      quietSkips: 1,
      nextRunAt: null,
    });
    const restarted = setup(saved);
    await restarted.scheduler.initialize();
    expect((await restarted.list(assistant)).map((entry) => entry.scheduleId)).toEqual([
      kept.scheduleId,
    ]);
  });

  it("refuses a goal from a project chat", async () => {
    const t = setup();
    await expect(
      t.create(chat, {
        name: "Goal",
        brief: "Do it",
        goal: { statement: "Ship", doneWhen: "Merged" },
        when: every(15),
      }),
    ).rejects.toThrow("Only Relay and Custom Assistants own goals");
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

  describe("pausing a finite schedule before its last run is delivered (#928)", () => {
    const setEnabled = (t: ReturnType<typeof setup>, id: string, enabled: boolean) =>
      t.scheduler.request({ action: "scheduleSetEnabled", id, enabled });
    const lastRunWaiting = async () => {
      const t = setup();
      const draft = { name: "Last", brief: "Go", when: every(1), times: 1 };
      const { scheduleId } = await t.create(chat, draft);
      t.advance(MINUTE);
      // The conversation is busy, so the run stays undelivered.
      await t.scheduler.tick();
      expect(await t.list(chat)).toMatchObject([{ runsLeft: 0, pending: { merged: 0 } }]);
      await setEnabled(t, scheduleId, false);
      return { t, scheduleId };
    };
    const deliverAll = async (t: ReturnType<typeof setup>) => {
      const { runs, notices } = await t.inbox(chat);
      await t.scheduler.request({
        action: "scheduleDelivered",
        owner: chat,
        runs: runs.map((run) => ({ id: run.scheduleId, dueAt: run.dueAt, merged: run.merged })),
        notices,
      });
      return runs;
    };

    it("puts the run back on pause, so resuming delivers it", async () => {
      const { t, scheduleId } = await lastRunWaiting();
      expect(await t.list(chat)).toMatchObject([{ paused: true, runsLeft: 1 }]);
      expect((await t.inbox(chat)).runs).toEqual([]);
      t.advance(2 * MINUTE);
      await setEnabled(t, scheduleId, true);
      expect((await t.list(chat))[0]?.nextRunAt).not.toBeNull();
      t.advance(5 * MINUTE);
      await t.scheduler.tick();
      expect((await t.inbox(chat)).runs.map((run) => run.name)).toEqual(["Last"]);
      expect(await deliverAll(t)).toHaveLength(1);
      // Its one run was delivered, so it ends instead of sitting enabled with nothing to run.
      expect(await t.list(chat)).toEqual([]);
    });

    it("asks the owner to withdraw the message carrying the run (#1099)", async () => {
      const { t, scheduleId } = await lastRunWaiting();
      expect(t.signals.withdrawn).toHaveBeenCalledExactlyOnceWith(chat, scheduleId);
      // Pausing again, or ending it with no run waiting, has nothing to withdraw.
      await setEnabled(t, scheduleId, false);
      await t.scheduler.request({ action: "scheduleEnd", id: scheduleId });
      expect(t.signals.withdrawn).toHaveBeenCalledOnce();
    });

    it("asks the owner to withdraw the waiting run when the person ends the schedule (#1099)", async () => {
      const t = setup();
      const { scheduleId } = await t.create(chat, { name: "End", brief: "Go", when: every(1) });
      t.advance(MINUTE);
      await t.scheduler.tick();
      await t.scheduler.request({ action: "scheduleEnd", id: scheduleId });
      expect(t.signals.withdrawn).toHaveBeenCalledExactlyOnceWith(chat, scheduleId);
    });

    /** Pauses the schedule while the owner's turn carries its waiting run, then delivers it. */
    const pauseInTurn = async (t: ReturnType<typeof setup>, scheduleId: string) => {
      const [run] = (await t.inbox(chat)).runs;
      expect(run).toBeDefined();
      t.signals.inFlight.mockImplementation((_owner, id) => (id === scheduleId ? run : undefined));
      await setEnabled(t, scheduleId, false);
      expect(t.signals.withdrawn).not.toHaveBeenCalled();
      const delivered = await deliverAll(t);
      t.signals.inFlight.mockReset();
      return delivered;
    };

    it("counts a run already in the owner's turn, so Resume never runs a one-time schedule again (#1099)", async () => {
      const t = setup();
      const at = "2026-12-17T10:01:00.000Z";
      const { scheduleId } = await t.create(chat, {
        name: "Once",
        brief: "Go",
        when: { type: "once", at },
      });
      t.advance(MINUTE);
      await t.scheduler.tick();
      expect(await pauseInTurn(t, scheduleId)).toHaveLength(1);
      // It ran its one time, so it ends rather than waiting paused to run again.
      expect(await t.list(chat)).toEqual([]);
      await expect(setEnabled(t, scheduleId, true)).rejects.toThrow("Schedule not found");
    });

    it("runs a schedule set to run N times exactly N times when paused during a run (#1099)", async () => {
      const t = setup();
      const draft = { name: "Twice", brief: "Go", when: every(1), times: 2 };
      const { scheduleId } = await t.create(chat, draft);
      let runs = 0;
      t.advance(MINUTE);
      await t.scheduler.tick();
      runs += (await pauseInTurn(t, scheduleId)).length;
      expect(await t.list(chat)).toMatchObject([{ paused: true, runsLeft: 1 }]);
      await setEnabled(t, scheduleId, true);
      for (let minute = 0; minute < 5; minute++) {
        t.advance(MINUTE);
        await t.scheduler.tick();
        runs += (await deliverAll(t)).length;
      }
      expect(runs).toBe(2);
      expect(await t.list(chat)).toEqual([]);
    });

    it("gives back no run for an extra one the person asked for", async () => {
      const t = setup();
      const draft = { name: "Two", brief: "Go", when: every(60), times: 2 };
      const { scheduleId } = await t.create(chat, draft);
      t.advance(MINUTE);
      await t.scheduler.request({ action: "scheduleRunNow", id: scheduleId });
      await setEnabled(t, scheduleId, false);
      expect(await t.list(chat)).toMatchObject([{ paused: true, runsLeft: 2 }]);
    });

    it("keeps the run across a restart while paused", async () => {
      const { t, scheduleId } = await lastRunWaiting();
      const restarted = setup(t.store.state);
      restarted.advance(10 * MINUTE);
      await restarted.scheduler.initialize();
      await setEnabled(restarted, scheduleId, true);
      restarted.advance(5 * MINUTE);
      await restarted.scheduler.tick();
      expect(await deliverAll(restarted)).toHaveLength(1);
      expect(await restarted.list(chat)).toEqual([]);
    });

    it("never shows an enabled schedule that cannot run", async () => {
      // A schedule saved stuck by an older version: enabled, no runs left, nothing waiting.
      const t = setup();
      const draft = { name: "Stuck", brief: "Go", when: every(1), times: 1 };
      const { scheduleId } = await t.create(chat, draft);
      const saved = structuredClone(t.store.state);
      const stuck = saved.schedules.find((entry) => entry.id === scheduleId);
      Object.assign(stuck ?? {}, { runsLeft: 0, nextRunAt: null, pending: null });
      const restarted = setup(saved);
      await restarted.scheduler.initialize();
      expect(await restarted.list(chat)).toEqual([]);
      // Resuming a paused one with nothing left ends it too, and its owner is told.
      const paused = setup(saved);
      Object.assign(paused.store.state.schedules[0] ?? {}, { enabled: false });
      await setEnabled(paused, scheduleId, true);
      expect(await paused.list(chat)).toEqual([]);
      expect((await paused.inbox(chat)).notices.map((notice) => notice.change)).toEqual(["ended"]);
    });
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

  it("migrates format 1 and 2 state to the current format with no schedules", () => {
    const format2 = { ...emptyState(), format: 2 } as Record<string, unknown>;
    delete format2.schedules;
    delete format2.held;
    delete format2.notices;
    delete format2.removedJobs;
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
    expect(emptyState().format).toBe(4);
    expect(() => parseAutomationState({ ...emptyState(), format: 5 })).toThrow(
      "A newer version of Code60",
    );
  });

  it("reads the schedules of format 3 without the Factory lines they watched", async () => {
    const t = setup();
    await t.create(relay, { name: "Poll", brief: "Go", when: every(5) });
    await t.create(relay, { name: "Line", brief: "Go", when: every(15), onlyIfChanged: true });
    const { removedJobs: _removed, ...current } = t.store.state;
    const [poll, line] = current.schedules;
    const { onlyIfChanged: _quiet, ...watching } = line as ConversationSchedule;
    const project = "/work/app";
    const state = parseAutomationState({
      ...current,
      format: 3,
      schedules: [
        { ...poll, baseline: {} },
        {
          ...watching,
          watch: { projects: [project] },
          baseline: { [project]: { s1: { title: "Login", stage: "ready" } }, "/gone": null },
        },
      ],
    });
    expect(state).toEqual(t.store.state);
    // It still runs only when a worker turn ended.
    const restarted = setup(state);
    restarted.signals.workersBusy.mockReturnValue(true);
    restarted.advance(15 * MINUTE);
    await restarted.scheduler.tick();
    expect((await restarted.inbox(relay)).runs.map((run) => run.name)).toEqual(["Poll"]);
    await restarted.scheduler.request({ action: "scheduleWorkerTurn", owner: relay });
    restarted.advance(15 * MINUTE);
    await restarted.scheduler.tick();
    expect((await restarted.inbox(relay)).runs.map((run) => run.name)).toEqual(["Poll", "Line"]);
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
    } satisfies ConversationSchedule;
    expect(() =>
      parseAutomationState({ ...emptyState(), schedules: [{ ...schedule, extra: 1 }] }),
    ).toThrow();
    expect(parseAutomationState({ ...emptyState(), schedules: [schedule] }).schedules).toHaveLength(
      1,
    );
  });
});
