import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ChatMail,
  ConversationCoordinator,
} from "../src/application/conversation-coordinator.js";
import {
  legacyScheduleMailKey,
  ScheduleHub,
  scheduleMailKey,
  scheduleMailRuns,
} from "../src/application/conversation-schedules.js";
import {
  GOALS_FILE_FORMAT,
  goalDraft,
  migrateSavedGoals,
} from "../src/application/goal-migration.js";
import {
  ChatMailReceivers,
  chatMailAddresses,
  SCHEDULE_INBOX_TIMEOUT_MS,
} from "../src/application/mailbox-chat-receiver.js";
import { type MailboxStore, openMailboxStore } from "../src/application/mailbox-store.js";
import { sqliteAvailable } from "../src/application/projects.js";
import { type AutomationState, SCHEDULE_LIMITS } from "../src/contracts/index.js";
import type { Orchestrator, RunView } from "../src/core/index.js";
import { attachMemoryScheduler } from "./support/memory-scheduler.js";

const START = Date.parse("2026-12-17T09:00:00.000Z");
const RELAY = { kind: "relay" } as const;
const CHAT = { kind: "chat", id: "chat-1" } as const;

let now = START;
const clock = () => new Date(now);
const reminder = (name: string, inSeconds = 60) => ({ name, brief: `Do ${name}`, inSeconds });

// Every test starts at START: `clock()` reads this shared value, and tests in any describe
// advance it, so it is reset for the whole file rather than per describe.
beforeEach(() => {
  now = START;
});

describe("conversation schedules", () => {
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

describe("schedule mail keys", () => {
  it("names the schedules of up to a full delivery within a sender key's 200 characters", () => {
    const runs = Array.from({ length: SCHEDULE_LIMITS.perDelivery }, (_, index) => ({
      scheduleId: `sched-${index.toString(16).padStart(8, "f")}`,
      dueAt: "2026-12-17T09:01:00.000Z",
      merged: 3,
    }));
    const key = scheduleMailKey(runs);
    expect(key.length).toBeLessThanOrEqual(200);
    expect(scheduleMailRuns(key)).toEqual(runs.map((run) => run.scheduleId));
    // A later merge is a new message.
    expect(scheduleMailKey(runs.map((run) => ({ ...run, merged: 4 })))).not.toBe(key);
    // An earlier Code60's key, or any id the scheduler never gives, names none.
    const odd = [{ scheduleId: "s-1", dueAt: "d", merged: 0 }];
    expect(scheduleMailKey(odd)).toBe(legacyScheduleMailKey(odd));
    expect(scheduleMailRuns(legacyScheduleMailKey(runs))).toBeUndefined();
    expect(scheduleMailRuns(undefined)).toBeUndefined();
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

/**
 * A project chat whose schedule run waits in its mailbox while the chat is mid-turn, on the real
 * scheduler and mailbox store (#1099): pausing or ending the schedule withdraws that message.
 */
describe.skipIf(!sqliteAvailable())("a paused or ended schedule's waiting run (#1099)", () => {
  let mailRoot: string;
  let store: MailboxStore | undefined;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mailRoot = await mkdtemp(join(tmpdir(), "code60-schedule-mail-"));
  });
  afterEach(async () => {
    vi.useRealTimers();
    store?.close();
    store = undefined;
    await rm(mailRoot, { recursive: true, force: true });
  });

  async function waitingRun() {
    const mailStore = openMailboxStore(join(mailRoot, "mail.sqlite"), { exists: () => true });
    store = mailStore;
    const mail: ChatMail = {
      asked: () => false,
      due: () => false,
      kick: () => {},
      closed: () => {},
      post: (post) => mailStore.insert(post),
      open: (session) =>
        chatMailAddresses(session).flatMap((address) =>
          mailStore.list(address, ["waiting", "in_turn"]),
        ),
      list: (address, states) => mailStore.list(address, states),
      settle: (target) => {
        mailStore.settle(target);
      },
    };
    const hub = new ScheduleHub();
    const { scheduler } = attachMemoryScheduler(hub, clock);
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: () => {},
      formatUpdates: JSON.stringify,
      deliver: () => Promise.resolve(true),
      mail: () => mail,
    });
    // The chat is mid-turn, so the run's message waits in its mailbox.
    const chatRun = { id: "chat", status: "running", stopping: false } as RunView;
    const session = coordinator.current;
    session.chat = { runs: () => [chatRun] } as Orchestrator;
    const schedules = hub.for(CHAT);
    coordinator.bindSchedules(session, schedules);
    const set = (await schedules.call("code60_set_schedule", reminder("Check the deploy"), {
      now: clock(),
    })) as { schedule: { scheduleId: string } };
    const settle = async () => {
      for (let pass = 0; pass < 5; pass++) await vi.advanceTimersByTimeAsync(60);
    };
    now += 61_000;
    await scheduler.tick();
    await settle();
    const rows = (state: "waiting" | "delivered" | "settled") =>
      mailStore.list("chat:chat", [state]).length;
    expect(rows("waiting")).toBe(1);
    /** The chat's turn ends: the mailbox delivers what waits, and the coordinator hears it. */
    const turnEnds = async () => {
      const batch = mailStore.takeBatch("chat:chat");
      if (batch) mailStore.markDelivered(batch.id);
      coordinator.scheduleUpdates();
      await settle();
    };
    return { id: set.schedule.scheduleId, hub, scheduler, schedules, rows, settle, turnEnds };
  }

  it("withdraws it on pause, so the paused schedule never runs and Resume runs it once", async () => {
    const t = await waitingRun();
    await t.schedules.setEnabled(t.id, false);
    await t.settle();
    expect(t.rows("waiting")).toBe(0);
    expect(t.rows("settled")).toBe(1);
    await t.turnEnds();
    expect(t.rows("delivered")).toBe(0);
    // Resumed later: the one-time schedule runs once, then ends.
    now += 30 * 60_000;
    await t.schedules.setEnabled(t.id, true);
    await t.scheduler.tick();
    await t.settle();
    await t.turnEnds();
    expect(t.rows("delivered")).toBe(1);
    expect(await t.hub.list()).toEqual([]);
    now += 60 * 60_000;
    await t.scheduler.tick();
    await t.turnEnds();
    expect(t.rows("delivered")).toBe(1);
  });

  it("withdraws it when the person ends the schedule, so it never runs", async () => {
    const t = await waitingRun();
    await t.hub.end(t.id);
    await t.settle();
    expect(t.rows("waiting")).toBe(0);
    await t.turnEnds();
    expect(t.rows("delivered")).toBe(0);
    expect(await t.hub.list()).toEqual([]);
  });
});

/**
 * The same waiting run, but posted by an earlier launch: after a restart the open chat no longer
 * knows the message, or its project is not loaded at all (#1113). The durable mailbox row is
 * withdrawn all the same, so the paused or ended schedule never runs and Resume runs it once.
 */
describe.skipIf(!sqliteAvailable())("a waiting run posted before a restart (#1113)", () => {
  let mailRoot: string;
  let store: MailboxStore | undefined;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mailRoot = await mkdtemp(join(tmpdir(), "code60-schedule-restart-"));
  });
  afterEach(async () => {
    vi.useRealTimers();
    store?.close();
    store = undefined;
    await rm(mailRoot, { recursive: true, force: true });
  });

  const settle = async () => {
    for (let pass = 0; pass < 5; pass++) await vi.advanceTimersByTimeAsync(60);
  };

  /** One launch of Code60: its scheduler over what the last one saved, and the durable mailbox. */
  async function launch(mailStore: MailboxStore, saved?: AutomationState, mailbox = true) {
    const hub = new ScheduleHub();
    if (mailbox)
      hub.mail = {
        waiting: (from, keyPrefix) => mailStore.waitingKeyed(from, keyPrefix),
        settle: (id) => mailStore.settle(id),
      };
    const attached = attachMemoryScheduler(hub, clock, saved);
    if (saved) await attached.scheduler.initialize();
    return { hub, ...attached };
  }

  /** The project opens: its chat, mid-turn or free, with the schedules it owns. */
  function openChat(hub: ScheduleHub, mailStore: MailboxStore) {
    const mail: ChatMail = {
      asked: () => false,
      due: () => false,
      kick: () => {},
      closed: () => {},
      post: (post) => mailStore.insert(post),
      open: (session) =>
        chatMailAddresses(session).flatMap((address) =>
          mailStore.list(address, ["waiting", "in_turn"]),
        ),
      list: (address, states) => mailStore.list(address, states),
      settle: (target) => {
        mailStore.settle(target);
      },
    };
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: () => {},
      formatUpdates: JSON.stringify,
      deliver: () => Promise.resolve(true),
      mail: () => mail,
    });
    const chatRun = { id: "chat", status: "running", stopping: false } as RunView;
    const session = coordinator.current;
    session.chat = { runs: () => [chatRun] } as Orchestrator;
    const schedules = hub.for(CHAT);
    coordinator.bindSchedules(session, schedules);
    let kicks = 0;
    const receivers = new ChatMailReceivers({
      projects: () => [{ closed: false, state: { conversations: coordinator } }],
      run: (_project, operation) => operation(),
      list: (address, states) => mailStore.list(address, states),
      post: (post) => mailStore.insert(post),
      settle: (target) => mailStore.settle(target),
      kick: () => {
        kicks += 1;
      },
      closed: async () => {},
      label: () => "Code60",
    });
    /** The chat is free: the mailbox looks at what waits and delivers the batch the chat picks. */
    const turnEnds = async () => {
      const looking = receivers.receiver("chat:chat", { kind: "chat", runId: "chat" });
      await vi.advanceTimersByTimeAsync(SCHEDULE_INBOX_TIMEOUT_MS);
      const receiver = await looking;
      const ids =
        typeof receiver === "object" && "pick" in receiver
          ? receiver.pick?.(mailStore.list("chat:chat", ["waiting"]))
          : undefined;
      const batch = ids?.length === 0 ? undefined : mailStore.takeBatch("chat:chat", ids);
      if (batch) mailStore.markDelivered(batch.id);
      coordinator.scheduleUpdates();
      await settle();
    };
    return { coordinator, schedules, turnEnds, kicks: () => kicks };
  }

  /** A first launch posts a one-time schedule's run while the chat is busy, then Code60 stops. */
  async function postedBeforeRestart(
    drafts: { name: string; brief: string; inSeconds: number }[] = [reminder("Check the deploy")],
  ) {
    const mailStore = openMailboxStore(join(mailRoot, "mail.sqlite"), { exists: () => true });
    store = mailStore;
    const first = await launch(mailStore);
    const chat = openChat(first.hub, mailStore);
    const ids: string[] = [];
    for (const draft of drafts) {
      const set = (await chat.schedules.call("code60_set_schedule", draft, {
        now: clock(),
      })) as { schedule: { scheduleId: string } };
      ids.push(set.schedule.scheduleId);
    }
    now += 61_000;
    await first.scheduler.tick();
    await settle();
    const rows = (state: "waiting" | "delivered" | "settled") =>
      mailStore.list("chat:chat", [state]).length;
    expect(rows("waiting")).toBe(1);
    await first.scheduler.stop();
    /** The schedules whose runs went to the chat, one list per delivered message. */
    const delivered = () =>
      mailStore.list("chat:chat", ["delivered"]).map((row) => scheduleMailRuns(row.key));
    return { id: ids[0] ?? "", ids, mailStore, saved: first.store.state, rows, delivered };
  }

  /** Resumed later, the one-time schedule runs exactly once, then ends. */
  async function resumesOnce(
    t: Awaited<ReturnType<typeof postedBeforeRestart>>,
    next: Awaited<ReturnType<typeof launch>>,
    chat: ReturnType<typeof openChat>,
  ) {
    now += 30 * 60_000;
    await next.hub.setEnabled(t.id, true);
    await next.scheduler.tick();
    await settle();
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(1);
    expect(await next.hub.list()).toEqual([]);
    now += 60 * 60_000;
    await next.scheduler.tick();
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(1);
  }

  it("settles it when paused while its project is not loaded; Resume runs it once", async () => {
    const t = await postedBeforeRestart();
    const next = await launch(t.mailStore, t.saved);
    await next.hub.setEnabled(t.id, false);
    expect(t.rows("waiting")).toBe(0);
    expect(t.rows("settled")).toBe(1);
    // The project opens and its chat is free: nothing of the paused schedule goes.
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(0);
    await resumesOnce(t, next, chat);
  });

  it("settles it when ended while its project is not loaded, so it never runs", async () => {
    const t = await postedBeforeRestart();
    const next = await launch(t.mailStore, t.saved);
    await next.hub.end(t.id);
    expect(t.rows("waiting")).toBe(0);
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(0);
    expect(await next.hub.list()).toEqual([]);
  });

  it("settles it when paused after the project opens, before the chat posts again", async () => {
    const t = await postedBeforeRestart();
    const next = await launch(t.mailStore, t.saved);
    // Open, but its coordinator has not looked at its schedules yet: it knows no message.
    const chat = openChat(next.hub, t.mailStore);
    await next.hub.setEnabled(t.id, false);
    expect(t.rows("waiting")).toBe(0);
    await settle();
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(0);
    await resumesOnce(t, next, chat);
  });

  it("drops it at delivery when it was paused while the mailbox could not be reached", async () => {
    const t = await postedBeforeRestart();
    // The mailbox had not started when the person paused it, so nothing settled the message.
    const next = await launch(t.mailStore, t.saved, false);
    await next.hub.setEnabled(t.id, false);
    expect(t.rows("waiting")).toBe(1);
    // The project opens: right before delivery the scheduler says the run no longer waits.
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    await chat.turnEnds();
    expect(t.rows("waiting")).toBe(0);
    expect(t.rows("settled")).toBe(1);
    expect(t.rows("delivered")).toBe(0);
    await resumesOnce(t, next, chat);
  });

  it("drops it at delivery when it was ended while the mailbox could not be reached", async () => {
    const t = await postedBeforeRestart();
    const next = await launch(t.mailStore, t.saved, false);
    await next.hub.end(t.id);
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    await chat.turnEnds();
    expect(t.rows("waiting")).toBe(0);
    expect(t.rows("delivered")).toBe(0);
    expect(await next.hub.list()).toEqual([]);
  });

  it("posts again the runs still due that a dropped message also carried", async () => {
    const mailStore = openMailboxStore(join(mailRoot, "mail.sqlite"), { exists: () => true });
    store = mailStore;
    const first = await launch(mailStore);
    const before = openChat(first.hub, mailStore);
    const ids: string[] = [];
    for (const name of ["Check the deploy", "Check the logs"]) {
      const set = (await before.schedules.call("code60_set_schedule", reminder(name), {
        now: clock(),
      })) as { schedule: { scheduleId: string } };
      ids.push(set.schedule.scheduleId);
    }
    now += 61_000;
    await first.scheduler.tick();
    await settle();
    expect(mailStore.list("chat:chat", ["waiting"])).toHaveLength(1);
    await first.scheduler.stop();
    const next = await launch(mailStore, first.store.state, false);
    await next.hub.setEnabled(ids[0] ?? "", false);
    const chat = openChat(next.hub, mailStore);
    await settle();
    await chat.turnEnds();
    // The message carrying both is dropped; the run still due goes alone, and once only.
    await chat.turnEnds();
    const runs = (state: "waiting" | "delivered" | "settled") =>
      mailStore.list("chat:chat", [state]).map((row) => scheduleMailRuns(row.key));
    expect(runs("settled")).toEqual([ids]);
    expect(runs("delivered")).toEqual([[ids[1]]]);
    expect(runs("waiting")).toEqual([]);
    await chat.turnEnds();
    expect(runs("delivered")).toHaveLength(1);
  });

  for (const change of ["paused", "ended"] as const)
    it(`posts nothing ${change} while the chat was reading its runs`, async () => {
      const mailStore = openMailboxStore(join(mailRoot, "mail.sqlite"), { exists: () => true });
      store = mailStore;
      const next = await launch(mailStore);
      const chat = openChat(next.hub, mailStore);
      const set = (await chat.schedules.call("code60_set_schedule", reminder("Check the deploy"), {
        now: clock(),
      })) as { schedule: { scheduleId: string } };
      const id = set.schedule.scheduleId;
      // The chat reads its due runs, and the person pauses or ends the schedule meanwhile.
      const take = chat.schedules.take.bind(chat.schedules);
      let reached: () => void = () => {};
      const reading = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      chat.schedules.take = async () => {
        const delivery = await take();
        reached();
        await gate;
        return delivery;
      };
      now += 61_000;
      await next.scheduler.tick();
      await vi.advanceTimersByTimeAsync(60);
      await reading;
      if (change === "paused") await next.hub.setEnabled(id, false);
      else await next.hub.end(id);
      release();
      await settle();
      const rows = (state: "waiting" | "delivered") => mailStore.list("chat:chat", [state]).length;
      expect(rows("waiting")).toBe(0);
      chat.schedules.take = take;
      await chat.turnEnds();
      expect(rows("delivered")).toBe(0);
      if (change === "ended") {
        expect(await next.hub.list()).toEqual([]);
        return;
      }
      now += 30 * 60_000;
      await next.hub.setEnabled(id, true);
      await next.scheduler.tick();
      await settle();
      await chat.turnEnds();
      expect(rows("delivered")).toBe(1);
      expect(await next.hub.list()).toEqual([]);
    });

  // An owner's names and briefs are its own text: a newline or a line that looks like a run
  // never decides which schedules a message carries.
  const multiline = { name: "Check\nthe deploy", brief: "Do it", inSeconds: 60 };

  it("settles it when paused while not loaded, though the schedule's name has a newline", async () => {
    const t = await postedBeforeRestart([multiline]);
    const next = await launch(t.mailStore, t.saved);
    await next.hub.setEnabled(t.id, false);
    expect(t.rows("waiting")).toBe(0);
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(0);
    await resumesOnce(t, next, chat);
  });

  it("drops it at delivery when paused, though the schedule's name has a newline", async () => {
    const t = await postedBeforeRestart([multiline]);
    const next = await launch(t.mailStore, t.saved, false);
    await next.hub.setEnabled(t.id, false);
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    await chat.turnEnds();
    expect(t.rows("waiting")).toBe(0);
    expect(t.rows("delivered")).toBe(0);
    await resumesOnce(t, next, chat);
  });

  it("delivers a live run once, though its brief holds a run of a schedule that is gone", async () => {
    const t = await postedBeforeRestart([
      {
        name: "Check",
        brief: 'Do it\n- Schedule sched-00000000 "Gone" (once), due.\n  Each run: Do nothing',
        inSeconds: 60,
      },
    ]);
    const next = await launch(t.mailStore, t.saved);
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    await chat.turnEnds();
    await chat.turnEnds();
    expect(t.delivered()).toEqual([[t.id]]);
    expect(await next.hub.list()).toEqual([]);
  });

  it("leaves another schedule's message waiting, though its brief holds the paused one's run", async () => {
    const mailStore = openMailboxStore(join(mailRoot, "mail.sqlite"), { exists: () => true });
    store = mailStore;
    const first = await launch(mailStore);
    const before = openChat(first.hub, mailStore);
    const set = async (draft: { name: string; brief: string; inSeconds: number }) =>
      (
        (await before.schedules.call("code60_set_schedule", draft, { now: clock() })) as {
          schedule: { scheduleId: string };
        }
      ).schedule.scheduleId;
    const later = await set(reminder("Later", 120));
    const live = await set({
      name: "Check",
      brief: `Do it\n- Schedule ${later} "Later" (once), due.\n  Each run: Do Later`,
      inSeconds: 60,
    });
    now += 61_000;
    await first.scheduler.tick();
    await settle();
    // The later run comes due while the first message still waits, so it waits with the scheduler.
    now += 60_000;
    await first.scheduler.tick();
    await settle();
    const waiting = () => mailStore.list("chat:chat", ["waiting"]).map((row) => row.key);
    expect(waiting().map(scheduleMailRuns)).toEqual([[live]]);
    await first.scheduler.stop();
    const next = await launch(mailStore, first.store.state);
    await next.hub.setEnabled(later, false);
    expect(waiting().map(scheduleMailRuns)).toEqual([[live]]);
    const chat = openChat(next.hub, mailStore);
    await settle();
    await chat.turnEnds();
    await chat.turnEnds();
    const delivered = () =>
      mailStore.list("chat:chat", ["delivered"]).map((row) => scheduleMailRuns(row.key));
    expect(delivered()).toEqual([[live]]);
  });

  it("posts again, once, the other runs of a message it settled while not loaded", async () => {
    const t = await postedBeforeRestart([reminder("Check the deploy"), reminder("Check the logs")]);
    const next = await launch(t.mailStore, t.saved);
    await next.hub.setEnabled(t.ids[0] ?? "", false);
    expect(t.rows("waiting")).toBe(0);
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    await chat.turnEnds();
    await chat.turnEnds();
    await chat.turnEnds();
    expect(t.delivered()).toEqual([[t.ids[1]]]);
  });

  it("delivers a message that names its schedules when the scheduler cannot be asked", async () => {
    const t = await postedBeforeRestart();
    // Code60 restarted and the scheduler has not started yet.
    const chat = openChat(new ScheduleHub(), t.mailStore);
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(1);
  });

  /** The run's message as an earlier Code60 keyed it, by a digest that names no schedules. */
  function asLegacy(t: Awaited<ReturnType<typeof postedBeforeRestart>>) {
    const [row] = t.mailStore.list("chat:chat", ["waiting"]);
    if (!row) throw new Error("No run waits");
    const runs = t.saved.schedules.flatMap((entry) =>
      entry.pending
        ? [{ scheduleId: entry.id, dueAt: entry.pending.dueAt, merged: entry.pending.merged }]
        : [],
    );
    t.mailStore.forget("chat:chat");
    const { from, to, kind, trust, text } = row;
    return t.mailStore.insert({ from, to, kind, trust, text, key: legacyScheduleMailKey(runs) });
  }

  it("never delivers an earlier Code60's message for a schedule paused before a restart (#1124)", async () => {
    const t = await postedBeforeRestart();
    const legacy = asLegacy(t);
    // Its key names no schedule, so pausing it in the next launch leaves it waiting.
    const second = await launch(t.mailStore, t.saved);
    await second.hub.setEnabled(t.id, false);
    expect(t.rows("waiting")).toBe(1);
    await second.scheduler.stop();
    // Code60 restarts and the chat is free before the scheduler starts: the message is held.
    const hub = new ScheduleHub();
    const chat = openChat(hub, t.mailStore);
    await chat.turnEnds();
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(0);
    expect(t.rows("waiting")).toBe(1);
    // The scheduler starts and says the run no longer waits: the message is settled, never sent.
    const kicked = chat.kicks();
    const third = { hub, ...attachMemoryScheduler(hub, clock, second.store.state) };
    await third.scheduler.initialize();
    expect(chat.kicks()).toBeGreaterThan(kicked);
    await chat.turnEnds();
    expect(t.mailStore.get(legacy.id)?.state).toBe("settled");
    expect(t.rows("delivered")).toBe(0);
    await resumesOnce(t, third, chat);
  });

  it("delivers the runs of an earlier Code60's message once, under the key that names them", async () => {
    const t = await postedBeforeRestart();
    const legacy = asLegacy(t);
    const next = await launch(t.mailStore, t.saved);
    const chat = openChat(next.hub, t.mailStore);
    await settle();
    for (let turn = 0; turn < 3; turn++) await chat.turnEnds();
    expect(t.mailStore.get(legacy.id)?.state).toBe("settled");
    expect(t.delivered()).toEqual([[t.id]]);
    expect(await next.hub.list()).toEqual([]);
  });

  it("delivers a run merged since a restart once, with its newer count (#1124)", async () => {
    const mailStore = openMailboxStore(join(mailRoot, "mail.sqlite"), { exists: () => true });
    store = mailStore;
    const first = await launch(mailStore);
    const before = openChat(first.hub, mailStore);
    const poll = { name: "Poll", brief: "Poll the queue", everyMinutes: 5 };
    const set = (await before.schedules.call("code60_set_schedule", poll, { now: clock() })) as {
      schedule: { scheduleId: string };
    };
    const id = set.schedule.scheduleId;
    now += 5 * 60_000 + 1_000;
    await first.scheduler.tick();
    await settle();
    expect(mailStore.list("chat:chat", ["waiting"])).toHaveLength(1);
    await first.scheduler.stop();
    const next = await launch(mailStore, first.store.state);
    const chat = openChat(next.hub, mailStore);
    await settle();
    // The next occurrence merges into the run while the message from before the restart waits.
    now += 5 * 60_000;
    await next.scheduler.tick();
    await settle();
    for (let turn = 0; turn < 3; turn++) await chat.turnEnds();
    const delivered = mailStore.list("chat:chat", ["delivered"]);
    expect(delivered.map((row) => scheduleMailRuns(row.key))).toEqual([[id]]);
    expect(mailStore.list("chat:chat", ["waiting"])).toEqual([]);
    // The scheduler heard of the merged run, so nothing of it waits to go again.
    expect((await next.hub.list()).map((entry) => entry.pending)).toEqual([undefined]);
  });

  for (const legacyKey of [true, false])
    it(`gives up on a slow scheduler and ${legacyKey ? "holds an earlier Code60's" : "delivers the"} message`, async () => {
      const t = await postedBeforeRestart();
      const legacy = legacyKey ? asLegacy(t) : undefined;
      const next = await launch(t.mailStore, t.saved);
      const chat = openChat(next.hub, t.mailStore);
      const inbox = chat.schedules.inbox.bind(chat.schedules);
      const answers: (() => void)[] = [];
      // The scheduler is slow to say what waits, though it already posted the run (#1124).
      await settle();
      chat.schedules.inbox = () =>
        new Promise((resolve) => {
          answers.push(() => resolve(inbox()));
        });
      await chat.turnEnds();
      // A message that names its schedules goes: a pause would have settled it by its key.
      expect(t.delivered()).toEqual([[t.id]]);
      if (!legacy) return;
      // One that names none waits, and goes no further, until the scheduler answers.
      expect(t.mailStore.get(legacy.id)?.state).toBe("waiting");
      chat.schedules.inbox = inbox;
      const kicked = chat.kicks();
      for (const answer of answers.splice(0)) answer();
      await settle();
      expect(chat.kicks()).toBeGreaterThan(kicked);
      await chat.turnEnds();
      expect(t.mailStore.get(legacy.id)?.state).toBe("settled");
      expect(t.delivered()).toEqual([[t.id]]);
    });

  it("settles it when ended after the project opens, before the chat posts again", async () => {
    const t = await postedBeforeRestart();
    const next = await launch(t.mailStore, t.saved);
    const chat = openChat(next.hub, t.mailStore);
    await next.hub.end(t.id);
    expect(t.rows("waiting")).toBe(0);
    await settle();
    await chat.turnEnds();
    expect(t.rows("delivered")).toBe(0);
  });
});
