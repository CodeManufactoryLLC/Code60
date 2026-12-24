import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScheduleHub } from "../src/application/conversation-schedules.js";
import {
  GOALS_FILE_FORMAT,
  goalDraft,
  migrateSavedGoals,
} from "../src/application/goal-migration.js";
import { attachMemoryScheduler } from "./support/memory-scheduler.js";

const START = Date.parse("2026-12-17T09:00:00.000Z");
const RELAY = { kind: "relay" } as const;
const CHAT = { kind: "chat", id: "chat-1" } as const;

let now = START;
const clock = () => new Date(now);
const reminder = (name: string, inSeconds = 60) => ({ name, brief: `Do ${name}`, inSeconds });

describe("conversation schedules", () => {
  beforeEach(() => {
    now = START;
  });

  it("refuses schedule tools until the scheduler is attached, and says why it failed", async () => {
    const hub = new ScheduleHub();
    const chat = hub.for(CHAT);
    await expect(chat.call("code60_list_schedules", {}, { now: clock() })).rejects.toThrow(
      "Schedules are unavailable until the Scheduling Service starts.",
    );
    hub.fail("Schedules are unavailable. Check the Scheduling Service in Settings → Services.");
    await expect(chat.call("code60_list_schedules", {}, { now: clock() })).rejects.toThrow(
      "Check the Scheduling Service",
    );
  });

  it("sets, lists and ends a conversation's own schedules, and never another's", async () => {
    const hub = new ScheduleHub();
    const { scheduler } = attachMemoryScheduler(hub, clock);
    const chat = hub.for(CHAT);
    const relay = hub.for(RELAY);
    expect(hub.for(CHAT)).toBe(chat);
    const set = (await chat.call("code60_set_schedule", reminder("Check the deploy"), {
      taskId: "task-1",
      now: clock(),
    })) as { schedule: { scheduleId: string } };
    expect(set.schedule.scheduleId).toMatch(/^sched-[0-9a-f]{8}$/);
    expect(chat.list.map((entry) => entry.name)).toEqual(["Check the deploy"]);
    await expect(
      relay.call(
        "code60_end_schedule",
        { scheduleId: set.schedule.scheduleId, reason: "Not mine" },
        { now: clock() },
      ),
    ).rejects.toThrow();
    // Only Relay and Custom Assistants own goals.
    await expect(
      chat.call(
        "code60_set_schedule",
        { ...reminder("Goal"), goal: { statement: "Ship", doneWhen: "Merged" } },
        { now: clock() },
      ),
    ).rejects.toThrow();
    const ended = await chat.call(
      "code60_end_schedule",
      { scheduleId: set.schedule.scheduleId, reason: "Done" },
      { now: clock() },
    );
    expect(ended).toMatchObject({ ended: set.schedule.scheduleId, reason: "Done" });
    expect(chat.list).toEqual([]);
    expect(scheduler).toBeDefined();
  });

  it("wakes the owner when a run comes due, delivers it once, and waits while it is held", async () => {
    const hub = new ScheduleHub();
    const { scheduler } = attachMemoryScheduler(hub, clock);
    const chat = hub.for(CHAT);
    const onDue = vi.fn();
    chat.onDue = onDue;
    await chat.call("code60_set_schedule", reminder("Check the deploy"), { now: clock() });

    chat.hold(true);
    now += 61_000;
    await scheduler.tick();
    expect(chat.due).toBe(true);
    const delivery = await chat.take();
    expect(delivery?.text).toContain('"Check the deploy"');
    expect(chat.held).toBe(true);

    onDue.mockClear();
    chat.hold(false);
    expect(onDue).toHaveBeenCalledTimes(1);
    if (!delivery) throw new Error("Missing the delivery");
    await chat.delivered(delivery);
    expect(await chat.take()).toBeUndefined();
    expect(chat.list).toEqual([]);
  });

  it("saves the current report before acknowledgement and never carries it into the next run", async () => {
    const hub = new ScheduleHub();
    const { scheduler } = attachMemoryScheduler(hub, clock);
    const chat = hub.for(CHAT);
    await chat.call(
      "code60_set_schedule",
      {
        name: "Review",
        brief: "Check review",
        everyMinutes: 5,
      },
      { now: clock() },
    );
    for (const outcome of ["done", "not_done"] as const) {
      now += 300_000;
      await scheduler.tick();
      const delivery = await chat.take();
      const run = delivery?.inbox.runs[0];
      if (!delivery || !run) throw new Error("Expected a due run");
      chat.currentDelivery = () => delivery;
      const note = "Review " + outcome;
      await chat.call(
        "code60_report_run",
        { scheduleId: run.scheduleId, outcome, note },
        { now: clock() },
      );
      expect(chat.list[0]?.lastRun).toEqual({ at: run.dueAt, outcome, note });
      expect((await chat.inbox()).runs).toHaveLength(1);
      now += 1000;
      delete chat.currentDelivery;
      await chat.delivered(delivery);
      expect(chat.list[0]?.lastRun).toEqual({ at: clock().toISOString(), outcome, note });
      expect((await chat.inbox()).runs).toEqual([]);
    }
    now += 300_000;
    await scheduler.tick();
    const last = await chat.take();
    if (!last) throw new Error("Expected another run");
    await chat.delivered(last);
    expect(chat.list[0]?.lastRun).toEqual({ at: clock().toISOString() });
  });

  it("tells the owner what the person changed before its next message", async () => {
    const hub = new ScheduleHub();
    attachMemoryScheduler(hub, clock);
    const chat = hub.for(CHAT);
    const set = (await chat.call(
      "code60_set_schedule",
      { name: "Triage", brief: "Label issues", everyMinutes: 60 },
      { now: clock() },
    )) as { schedule: { scheduleId: string } };
    await chat.setEnabled(set.schedule.scheduleId, false);
    await chat.refresh();
    const notices = chat.pendingNotices();
    expect(notices?.text).toContain(`Schedule ${set.schedule.scheduleId} "Triage": paused at`);
    if (!notices) throw new Error("Missing the notice");
    await chat.delivered(notices);
    expect(chat.pendingNotices()).toBeUndefined();
    await expect(chat.end("sched-00000000")).rejects.toThrow("already ended");
  });

  it("wakes an owner that is not open when a run waits for it, and ends an archived owner's", async () => {
    const hub = new ScheduleHub();
    const { scheduler } = attachMemoryScheduler(hub, clock);
    const assistant = { kind: "assistant", id: "a1" } as const;
    await hub.request({
      action: "scheduleCreate",
      owner: assistant,
      draft: {
        name: "Docs",
        brief: "Check the docs",
        when: { type: "once", at: new Date(START + 60_000).toISOString() },
      },
      setBy: "agent",
    });
    const onWake = vi.fn();
    hub.onWake = onWake;
    now += 61_000;
    await scheduler.tick();
    expect(onWake).toHaveBeenCalledWith(assistant);
    await hub.endAll(assistant);
    expect(await hub.list()).toEqual([]);
  });

  it("skips a quiet run by what its owner watches, and never when that cannot be told", async () => {
    const hub = new ScheduleHub();
    const { scheduler } = attachMemoryScheduler(hub, clock);
    const assistant = { kind: "assistant", id: "bugs" } as const;
    await hub.request({
      action: "scheduleCreate",
      owner: assistant,
      setBy: "person",
      draft: {
        name: "Check-in",
        brief: "Look at the bugs",
        when: { type: "interval", everyMinutes: 15, anchor: new Date(START).toISOString() },
        onlyIfChanged: true,
      },
    });
    const news = vi.fn(async (): Promise<string[] | undefined> => []);
    hub.news = news;
    const onWake = vi.fn();
    hub.onWake = onWake;
    const next = () => {
      now += 15 * 60_000;
      return scheduler.tick();
    };
    await next();
    expect(news).toHaveBeenCalledExactlyOnceWith(assistant, expect.stringMatching(/^sched-/));
    expect(onWake).not.toHaveBeenCalled();
    news.mockResolvedValueOnce(["file notes.md changed"]);
    await next();
    expect(onWake).toHaveBeenCalledOnce();
    const inbox = await hub.for(assistant).take();
    if (!inbox) throw new Error("Missing the run");
    expect(inbox.text).toContain("notes.md");
    await hub.for(assistant).delivered(inbox);
    news.mockRejectedValueOnce(new Error("git is missing"));
    await next();
    expect((await hub.for(assistant).take())?.text).toContain("could not check what changed");
  });

  it("wakes a closed assistant whose only-if-changed goal has no worker in a turn", async () => {
    const hub = new ScheduleHub();
    const { scheduler } = attachMemoryScheduler(hub, clock);
    const assistant = { kind: "assistant", id: "a1" } as const;
    await hub.request({
      action: "scheduleCreate",
      owner: assistant,
      draft: {
        name: "PR",
        brief: "See whether the PR merged",
        goal: { statement: "Get the PR merged", doneWhen: "The PR is merged" },
        when: { type: "interval", everyMinutes: 15, anchor: new Date(START).toISOString() },
        onlyIfChanged: true,
      },
      setBy: "agent",
    });
    const onWake = vi.fn();
    hub.onWake = onWake;
    now += 15 * 60_000;
    await scheduler.tick();
    expect(onWake).toHaveBeenCalledWith(assistant);

    // Open, with a worker in a turn: that turn's end will say what changed, so the run waits for it.
    const open = hub.for(assistant);
    const inbox = await open.take();
    if (!inbox) throw new Error("Missing the run");
    await open.delivered(inbox);
    open.workersBusy = () => true;
    now += 15 * 60_000;
    await scheduler.tick();
    expect(await open.take()).toBeUndefined();
  });
});

describe("saved goals migration", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "c60-goals-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const saved = {
    statement: "See CSV export through review",
    doneWhen: "Its pull request is merged",
    checkEverySeconds: 21_600,
    projects: ["/work/shop"],
    nextCheckAt: START + 3_600_000,
  };

  it("keeps a goal's pace and next check, but no watched projects, as a schedule", () => {
    const draft = goalDraft(saved, clock());
    expect(draft).toMatchObject({
      name: saved.statement,
      goal: { statement: saved.statement, doneWhen: saved.doneWhen },
      when: { type: "interval", everyMinutes: 360, anchor: "2026-12-17T10:00:00.000Z" },
      onlyIfChanged: true,
    });
    expect(draft).not.toHaveProperty("projects");
  });

  it("moves saved goals into the scheduler once, and renames the file", async () => {
    const hub = new ScheduleHub();
    attachMemoryScheduler(hub, clock);
    await writeFile(
      join(root, "goals.json"),
      `${JSON.stringify({ format: GOALS_FILE_FORMAT, goals: [saved] })}\n`,
      { mode: 0o600 },
    );
    expect(await migrateSavedGoals(root, RELAY, hub, clock)).toBeUndefined();
    expect(await hub.list()).toMatchObject([
      { goal: { statement: saved.statement }, onlyIfChanged: true },
    ]);
    expect(await readdir(root)).toEqual(["goals.json.migrated"]);
    expect(await migrateSavedGoals(root, RELAY, hub, clock)).toBeUndefined();
    expect(await hub.list()).toHaveLength(1);
  });

  it("leaves a goals file it cannot read where it is", async () => {
    const hub = new ScheduleHub();
    attachMemoryScheduler(hub, clock);
    await writeFile(join(root, "goals.json"), '{"format":9}\n', { mode: 0o600 });
    expect(await migrateSavedGoals(root, RELAY, hub, clock)).toBe(
      "Saved goals could not be read. The file was preserved.",
    );
    expect(await readdir(root)).toEqual(["goals.json"]);
  });
});
