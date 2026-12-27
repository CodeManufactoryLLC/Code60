import { createHash } from "node:crypto";
import type { ScheduleSignals } from "../automation/index.js";
import {
  type AutomationRequest,
  parseScheduleTool,
  renderScheduleChanged,
  renderScheduleRun,
  SCHEDULE_ID_PATTERN,
  type ScheduleInbox,
  type ScheduleNotice,
  type ScheduleOwner,
  type ScheduleSummary,
  type ScheduleTool,
  scheduleDraftFromTool,
} from "../bridge/index.js";
import type { MailRecord } from "./mailbox-store.js";

/** What the sender key of every `schedule.run` message starts with. */
const SCHEDULE_MAIL_PREFIX = "schedule:";

/** The durable mailbox as the hub reaches it, to withdraw a run's message for a chat not open. */
export interface ScheduleMail {
  /** The sender's waiting messages whose key starts with the prefix; may throw while off. */
  waiting(from: "code60", keyPrefix: typeof SCHEDULE_MAIL_PREFIX): MailRecord[];
  settle(id: string): unknown;
}

/** Whether a mailbox message is a `schedule.run` message Code60 posted for the runs of a chat. */
export const isScheduleRunMail = (row: Pick<MailRecord, "from" | "key">): boolean =>
  row.from === "code60" && !!row.key?.startsWith(SCHEDULE_MAIL_PREFIX);

type KeyedRun = Pick<ScheduleInbox["runs"][number], "scheduleId" | "dueAt" | "merged">;

const runsDigest = (runs: readonly KeyedRun[]) =>
  createHash("sha256")
    .update(runs.map((run) => `${run.scheduleId}@${run.dueAt}#${run.merged}`).join(","))
    .digest("hex");

/** What every schedule id starts with, before its 8 hex digits (`SCHEDULE_ID_PATTERN`). */
const SCHEDULE_ID_PREFIX = "sched-";

/** A key that names the schedules of its runs: `schedule:<digest>:<id>,<id>`, ids without `sched-`. */
const SCHEDULE_MAIL_KEY = /^schedule:[0-9a-f]{16}:([0-9a-f]{8}(?:,[0-9a-f]{8})*)$/;

/**
 * The sender key of a `schedule.run` message: a digest of its runs with how many merged, so a
 * later merge is new, and the schedules whose runs it carries, so a pause or end finds the message
 * from its key alone, never its text, which holds the owner's own names and briefs. At most
 * `SCHEDULE_LIMITS.perDelivery` (16) runs: 9 + 16 + 1 + 16 * 9 - 1 = 169 characters, within the
 * 200 a sender key may have.
 */
export function scheduleMailKey(runs: readonly KeyedRun[]): string {
  // Every id the scheduler gives has that form; any other is keyed as before, naming none.
  if (!runs.length || !runs.every((run) => SCHEDULE_ID_PATTERN.test(run.scheduleId)))
    return legacyScheduleMailKey(runs);
  const ids = runs.map((run) => run.scheduleId.slice(SCHEDULE_ID_PREFIX.length)).join(",");
  return `schedule:${runsDigest(runs).slice(0, 16)}:${ids}`;
}

/** The key an earlier Code60 gave the same runs, which names no schedules. */
export const legacyScheduleMailKey = (runs: readonly KeyedRun[]): string =>
  `schedule:${runsDigest(runs)}`;

/** The schedules whose runs a `schedule.run` message carries, from its key; undefined for an older key. */
export function scheduleMailRuns(key: string | undefined): string[] | undefined {
  const ids = key?.match(SCHEDULE_MAIL_KEY)?.[1];
  return ids?.split(",").map((id) => `${SCHEDULE_ID_PREFIX}${id}`);
}

/** The scheduler as the application reaches it; the gateway attaches it once it starts. */
export interface ScheduleService {
  request(request: AutomationRequest): Promise<unknown>;
}

const ownerKey = (owner: ScheduleOwner) =>
  owner.kind === "relay" ? "relay" : `${owner.kind}:${owner.id}`;

/**
 * Routes the scheduler's signals to the conversations that own schedules, and gives each one its
 * view of them. Every timed thing a conversation asked for lives in the scheduler;
 * this is only the way to it.
 */
export class ScheduleHub implements ScheduleSignals {
  private service: ScheduleService | undefined;
  private unavailable = "Schedules are unavailable until the Scheduling Service starts.";
  private readonly owners = new Map<string, ConversationSchedules>();
  private readonly waiting: (() => void)[] = [];
  /** The durable mailbox, once the host has one. */
  mail: ScheduleMail | undefined;
  /** Opens an owner that is not open, such as a Custom Assistant, when a run waits for it. */
  onWake: ((owner: ScheduleOwner) => void) | undefined;
  /** What a campaign's assistant watches that changed; undefined for any other owner. */
  news: ((owner: ScheduleOwner, scheduleId: string) => Promise<string[] | undefined>) | undefined;
  /** Supply the scheduler with the occurrence the mailbox is actually carrying. */
  inFlight(owner: ScheduleOwner, id: string) {
    return this.owners
      .get(ownerKey(owner))
      ?.currentDelivery?.()
      ?.inbox.runs.find((run) => run.scheduleId === id);
  }

  /** Whether a worker of the owner is in a turn; an owner that is not open has none. */
  workersBusy(owner: ScheduleOwner): boolean {
    return this.owners.get(ownerKey(owner))?.workersBusy?.() ?? false;
  }

  /** Asked before a run that waits for changes, so a quiet one starts no turn. */
  async changes(owner: ScheduleOwner, scheduleId: string): Promise<string[] | undefined> {
    return this.news?.(owner, scheduleId);
  }

  /** The scheduler is running; every open conversation reads what waits for it. */
  attach(service: ScheduleService): void {
    this.service = service;
    for (const run of this.waiting.splice(0)) run();
    for (const schedules of this.owners.values()) void schedules.refresh();
    // Runs that waited across a restart wake owners that are not open yet.
    void this.list().then(
      (all) => {
        for (const entry of all)
          if (entry.pending && !this.owners.has(ownerKey(entry.owner))) this.onWake?.(entry.owner);
      },
      () => {},
    );
  }

  /** Runs `work` once the scheduler is attached: now if it already is. */
  whenAttached(work: () => void): void {
    if (this.service) work();
    else this.waiting.push(work);
  }

  /** Runs `work` once the scheduler is attached; false, running nothing, when it already is. */
  afterAttach(work: () => void): boolean {
    if (this.service) return false;
    this.waiting.push(work);
    return true;
  }

  /** The scheduler could not start: schedule tools say why. */
  fail(reason: string): void {
    this.unavailable = reason;
  }

  async request<T>(request: AutomationRequest): Promise<T> {
    if (!this.service) throw new Error(this.unavailable);
    return (await this.service.request(request)) as T;
  }

  /** The one view of an owner's schedules; a conversation opened again gets the same one. */
  for(owner: ScheduleOwner): ConversationSchedules {
    const key = ownerKey(owner);
    let schedules = this.owners.get(key);
    if (!schedules) {
      schedules = new ConversationSchedules(owner, this);
      this.owners.set(key, schedules);
      if (this.service) void schedules.refresh();
    }
    return schedules;
  }

  /** A schedule was paused or ended while its run waited: a message carrying it is withdrawn. */
  withdrawn(owner: ScheduleOwner, scheduleId: string): void {
    const schedules = this.owners.get(ownerKey(owner));
    schedules?.onWithdraw?.(scheduleId);
    // The open chat knows only the message it posted in this launch. One posted before a restart,
    // or for a chat whose project is not loaded, waits in the durable mailbox all the same.
    if (owner.kind === "chat" && this.settleWaiting(scheduleId, schedules?.address?.()))
      // The runs of other schedules that message also carried are posted again.
      schedules?.onDue?.();
  }

  /**
   * Settles every waiting `schedule.run` message whose key names the schedule. A schedule has one
   * owner, so its id finds that chat's messages even while its project is not loaded; while it
   * is open, only messages to its address. A message from an earlier Code60, whose key names no
   * schedules, is left to the check before delivery. Returns whether any was settled.
   */
  private settleWaiting(scheduleId: string, address: string | undefined): boolean {
    let settled = false;
    try {
      // Only waiting schedule messages are read, never the rest of Code60's mail.
      for (const row of this.mail?.waiting("code60", SCHEDULE_MAIL_PREFIX) ?? [])
        if (
          row.to.startsWith("chat:") &&
          (address === undefined || row.to === address) &&
          isScheduleRunMail(row) &&
          scheduleMailRuns(row.key)?.includes(scheduleId)
        ) {
          this.mail?.settle(row.id);
          settled = true;
        }
    } catch {
      // The mailbox is off: nothing of it can be delivered, and delivery checks the runs again.
    }
    return settled;
  }

  /** The scheduler says an owner's schedules changed; `due` when a run waits for it. */
  changed(owner: ScheduleOwner, due: boolean, released = false): void {
    const schedules = this.owners.get(ownerKey(owner));
    if (schedules) schedules.signal(due, released);
    else if (due) this.onWake?.(owner);
  }

  /** The owner is gone, such as an archived assistant: its schedules end. */
  endAll(owner: ScheduleOwner): Promise<unknown> {
    return this.request({ action: "scheduleRetain", owner }).catch(() => undefined);
  }

  /** Every schedule, for the Schedules page. */
  list(): Promise<ScheduleSummary[]> {
    return this.request({ action: "schedules" });
  }

  /** The person ends a schedule; its owner is told before its next message. */
  end(id: string): Promise<unknown> {
    return this.request({ action: "scheduleEnd", id });
  }

  /** The person pauses or resumes a schedule; its owner is told before its next message. */
  setEnabled(id: string, enabled: boolean): Promise<unknown> {
    return this.request({ action: "scheduleSetEnabled", id, enabled });
  }

  /** The person runs a schedule now; its owner gets the run at its next free turn. */
  runNow(id: string): Promise<unknown> {
    return this.request({ action: "scheduleRunNow", id });
  }
}

/** What a delivery sends: the person's changes first, then the runs that came due. */
export interface ScheduleDelivery {
  text: string;
  inbox: ScheduleInbox;
}

/** One conversation's schedules: its tools, what waits for it, and the hold a Stop leaves. */
export class ConversationSchedules {
  /** The owner's schedules as last read; the chat shows them. */
  list: ScheduleSummary[] = [];
  /** A run waits for the owner's next free turn. */
  due = false;
  /** The person stopped this conversation: runs wait until they write again. Saved. */
  held = false;
  /** The person's changes the owner has not been told yet, as last read. */
  private notices: ScheduleNotice[] = [];
  /** Schedules whose waiting run the person started with Run now, until it is delivered. */
  private readonly startedByPerson = new Set<string>();
  currentDelivery?: () => ScheduleDelivery | undefined;
  /** Whether one of this conversation's workers is in a turn. */
  workersBusy?: () => boolean;
  /** Called when a run comes due, so the owner tries to deliver it. */
  onDue: (() => void) | undefined;
  /** Called when the person runs a schedule, which ends the hold their Stop left. */
  onRelease: (() => void) | undefined;
  /**
   * Called when the person paused or ended a schedule whose run waited, so a message carrying it
   * is withdrawn before it is delivered. An owner that reads its runs when its turn starts needs
   * none.
   */
  onWithdraw: ((scheduleId: string) => void) | undefined;
  /** The mailbox address of the open chat that owns these schedules, once it has one. */
  address?: () => string | undefined;
  /** Called when the list changes, so the chat redraws. */
  onChange: (() => void) | undefined;

  constructor(
    readonly owner: ScheduleOwner,
    private readonly hub: ScheduleHub,
  ) {}

  signal(due: boolean, released = false): void {
    if (released) {
      this.held = false;
      this.onRelease?.();
    }
    if (due && (!this.due || released)) {
      this.due = true;
      this.onDue?.();
    }
    void this.refresh();
  }

  /** Reads the owner's list and what waits for it: runs from before a restart wake it. */
  async refresh(): Promise<void> {
    try {
      const [list, inbox] = await Promise.all([
        this.hub.request<ScheduleSummary[]>({ action: "schedules", owner: this.owner }),
        this.inbox(),
      ]);
      this.list = list;
      this.held = inbox.held;
      this.notices = inbox.notices;
      const due = inbox.runs.length > 0;
      const woke = due && !this.due;
      this.due = due;
      if (woke) this.onDue?.();
    } catch {
      return;
    }
    this.onChange?.();
  }

  /** Runs `work` once the scheduler is attached; false, running nothing, when it already is. */
  afterAttach(work: () => void): boolean {
    return this.hub.afterAttach(work);
  }

  inbox(): Promise<ScheduleInbox> {
    return this.hub.request<ScheduleInbox>({ action: "scheduleInbox", owner: this.owner });
  }

  /**
   * What to send for the runs that wait, or undefined when none does (the scheduler may have
   * ended or paused them since). The notices go with them.
   */
  async take(): Promise<ScheduleDelivery | undefined> {
    const inbox = await this.inbox();
    this.held = inbox.held;
    if (!inbox.runs.length) {
      this.due = false;
      return undefined;
    }
    const told = inbox.notices.length ? `${renderScheduleChanged(inbox.notices)}\n\n` : "";
    // A run the person started with Run now says so; it did not come due by itself.
    const runs = inbox.runs.map((run) =>
      this.startedByPerson.has(run.scheduleId) ? { ...run, startedByPerson: true } : run,
    );
    return { text: `${told}${renderScheduleRun(runs)}`, inbox };
  }

  /**
   * The person's changes to tell the owner before their message, as last read, or undefined.
   * Call `delivered` once the message went; a refused one tells them next time.
   */
  pendingNotices(): ScheduleDelivery | undefined {
    if (!this.notices.length) return undefined;
    return {
      text: renderScheduleChanged(this.notices),
      inbox: { runs: [], notices: this.notices, held: this.held },
    };
  }

  /** The message went: its runs and notices are cleared, later merges still wait. */
  async delivered(delivery: ScheduleDelivery): Promise<void> {
    await this.hub.request({
      action: "scheduleDelivered",
      owner: this.owner,
      runs: delivery.inbox.runs.map((run) => ({
        id: run.scheduleId,
        dueAt: run.dueAt,
        merged: run.merged,
      })),
      notices: delivery.inbox.notices,
    });
    for (const run of delivery.inbox.runs) this.startedByPerson.delete(run.scheduleId);
    await this.refresh();
  }

  /** The person stopped the conversation (`true`) or wrote to it (`false`). Saved. */
  hold(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    void this.hub.request({ action: "scheduleHold", owner: this.owner, held }).catch(() => {});
    if (!held && this.due) this.onDue?.();
  }

  /** Undo or rewind: ends the schedules set by requests no longer kept; none kept ends all. */
  retain(tasks?: readonly string[]): Promise<unknown> {
    return this.hub
      .request({
        action: "scheduleRetain",
        owner: this.owner,
        ...(tasks ? { tasks: [...tasks] } : {}),
      })
      .catch(() => undefined);
  }

  /** A worker turn of this conversation ended: something a goal watches changed. */
  workerTurn(): void {
    void this.hub.request({ action: "scheduleWorkerTurn", owner: this.owner }).catch(() => {});
  }

  /** The person ends one of this conversation's schedules from the chat. */
  async end(id: string): Promise<void> {
    if (!this.list.some((entry) => entry.scheduleId === id))
      throw new Error("This schedule has already ended.");
    await this.hub.end(id);
  }

  /** The person pauses or resumes one of this conversation's schedules from the chat. */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    if (!this.list.some((entry) => entry.scheduleId === id))
      throw new Error("This schedule has already ended.");
    await this.hub.setEnabled(id, enabled);
  }

  /** The person runs one of this conversation's schedules now, from the chat. */
  async runNow(id: string): Promise<void> {
    if (!this.list.some((entry) => entry.scheduleId === id))
      throw new Error("This schedule has already ended.");
    await this.hub.runNow(id);
    this.startedByPerson.add(id);
  }

  /** Runs one of the schedule tools for this conversation. */
  async call(
    name: ScheduleTool,
    args: unknown,
    context: { taskId?: string | undefined; now: Date },
  ): Promise<unknown> {
    switch (name) {
      case "code60_set_schedule": {
        const draft = scheduleDraftFromTool(parseScheduleTool(name, args), context.now);
        const created = await this.hub.request<ScheduleSummary>({
          action: "scheduleCreate",
          owner: this.owner,
          draft,
          setBy: "agent",
          ...(context.taskId ? { setByTask: context.taskId } : {}),
        });
        await this.refresh();
        return { now: context.now.toISOString(), schedule: created };
      }
      case "code60_list_schedules":
        parseScheduleTool(name, args);
        // Read directly, so an unavailable scheduler is an error rather than an empty list.
        this.list = await this.hub.request<ScheduleSummary[]>({
          action: "schedules",
          owner: this.owner,
        });
        this.onChange?.();
        return { now: context.now.toISOString(), schedules: this.list };
      case "code60_report_run": {
        const report = parseScheduleTool(name, args);
        const schedule = await this.hub.request<ScheduleSummary>({
          action: "scheduleReport",
          owner: this.owner,
          id: report.scheduleId,
          outcome: report.outcome,
          note: report.note,
        });
        await this.refresh();
        return { schedule };
      }
      case "code60_end_schedule": {
        const end = parseScheduleTool(name, args);
        const ended = await this.hub.request<{ ended: string; name: string }>({
          action: "scheduleEnd",
          id: end.scheduleId,
          owner: this.owner,
        });
        await this.refresh();
        return { ...ended, reason: end.reason, ...(end.outcome ? { outcome: end.outcome } : {}) };
      }
    }
  }
}
