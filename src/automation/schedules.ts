import { randomBytes } from "node:crypto";
import {
  type AutomationState,
  type ConversationSchedule,
  type PendingRun,
  SCHEDULE_LIMITS,
  type ScheduleDraft,
  type ScheduleInbox,
  type ScheduleNotice,
  type ScheduleOwner,
  type ScheduleRun,
  type ScheduleSummary,
  sameOwner,
  scheduleDraftSchema,
  scheduleRun,
  summarizeSchedule,
} from "../contracts/index.js";
import { nextOccurrence } from "../core/index.js";
import { AutomationError } from "./errors.js";

/**
 * How the scheduler reaches the conversations that own schedules. The gateway supplies it, so this
 * module never imports the application. Calls must be quick and must not throw.
 */
export interface ScheduleSignals {
  /** Trusted delivery identity, never supplied by an agent or socket caller. */
  inFlight?(owner: ScheduleOwner, id: string): ScheduleRun | undefined;
  /**
   * Whether a worker of the owner is in a turn, so a worker turn can still end. Absent or false,
   * nothing can report a change to the owner's schedules.
   */
  workersBusy?(owner: ScheduleOwner): boolean;
  /**
   * What the owner watches outside its own workers that changed since this was last asked for the
   * schedule, or undefined when it watches only them.
   */
  changes?(owner: ScheduleOwner, scheduleId: string): Promise<readonly string[] | undefined>;
  /**
   * The person paused or ended a schedule while a run of it waited for the owner and was not in a
   * turn yet. A message already carrying that run must be withdrawn, not delivered; the runs still
   * due are offered again.
   */
  withdrawn?(owner: ScheduleOwner, scheduleId: string): void;
  /**
   * The owner's schedules changed; `due` is true when a run now waits for its next free turn, and
   * `released` when the person asked for that run, which ends the hold their Stop left.
   */
  changed(owner: ScheduleOwner, due: boolean, released?: boolean): void;
}

/** How late a recurring run may come after a restart before it counts as missed. */
const MISSED_GRACE_MS = 2 * 60_000;
const MAX_COUNTED_MISSES = 1_000;
const MAX_WORKER_TURNS = 100_000;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * Whether a one-time schedule has had its one check: a run waits or was delivered, or its check
 * found nothing to watch. A quiet check is consumed, so it never stays due or fires on a later
 * change.
 */
const spentOnce = (schedule: ConversationSchedule) =>
  !!schedule.pending || !!schedule.lastRun || (!!schedule.onlyIfChanged && schedule.quietSkips > 0);

/** When a schedule runs next after `after`, or null when it runs no more. */
export function nextScheduleRun(schedule: ConversationSchedule, after: Date): string | null {
  if (!schedule.enabled || schedule.runsLeft === 0) return null;
  if (schedule.when.type === "once")
    return spentOnce(schedule)
      ? null
      : new Date(Math.max(Date.parse(schedule.when.at), after.getTime())).toISOString();
  return nextOccurrence(schedule.when, after).toISOString();
}

const owned = (state: AutomationState, owner: ScheduleOwner) =>
  state.schedules.filter((schedule) => sameOwner(schedule.owner, owner));

function find(state: AutomationState, id: string, owner?: ScheduleOwner): ConversationSchedule {
  const schedule = state.schedules.find(
    (entry) => entry.id === id && (!owner || sameOwner(entry.owner, owner)),
  );
  if (!schedule)
    throw new AutomationError(
      "not_found",
      owner ? `This conversation has no schedule ${id}` : "Schedule not found.",
    );
  return schedule;
}

/** Checks a new schedule against who owns it and the limits, before anything is read. */
export function checkScheduleDraft(
  state: AutomationState,
  owner: ScheduleOwner,
  draft: ScheduleDraft,
  now: Date,
) {
  const valid = scheduleDraftSchema.parse(draft);
  const mine = owned(state, owner);
  if (mine.length >= SCHEDULE_LIMITS.perOwner)
    throw new AutomationError(
      "refused",
      `This conversation already owns ${SCHEDULE_LIMITS.perOwner} schedules. End one with code60_end_schedule first.`,
    );
  if (state.schedules.length >= SCHEDULE_LIMITS.total)
    throw new AutomationError("refused", "Schedule limit reached.");
  if (valid.goal) {
    if (owner.kind === "chat")
      throw new AutomationError(
        "refused",
        "Only Relay and Custom Assistants own goals. Leave goal out.",
      );
    if (mine.filter((entry) => entry.goal).length >= SCHEDULE_LIMITS.goalsPerOwner)
      throw new AutomationError(
        "refused",
        `This conversation already owns ${SCHEDULE_LIMITS.goalsPerOwner} schedules with a goal. End one first.`,
      );
  }
  if (valid.when.type === "once") {
    const at = Date.parse(valid.when.at);
    // A second of slack covers the time between the agent's call and this check.
    if (at < now.getTime() + (SCHEDULE_LIMITS.minDelaySeconds - 1) * 1000)
      throw new AutomationError("invalid", "A one-time schedule must be at least 10 seconds away.");
    if (at > now.getTime() + (SCHEDULE_LIMITS.maxDelaySeconds + 1) * 1000)
      throw new AutomationError("invalid", "A one-time schedule must be at most 7 days away.");
  }
  return valid;
}

/** Builds the saved schedule from a checked draft. */
export function newSchedule(
  state: AutomationState,
  owner: ScheduleOwner,
  valid: ReturnType<typeof checkScheduleDraft>,
  setBy: "agent" | "person",
  setByTask: string | undefined,
  now: Date,
): ConversationSchedule {
  let id: string;
  do id = `sched-${randomBytes(4).toString("hex")}`;
  while (state.schedules.some((entry) => entry.id === id));
  const schedule: ConversationSchedule = {
    id,
    owner,
    name: valid.name,
    brief: valid.brief,
    ...(valid.eachRunDoneWhen ? { eachRunDoneWhen: valid.eachRunDoneWhen } : {}),
    ...(valid.goal ? { goal: valid.goal } : {}),
    when: valid.when,
    ...(valid.times === undefined ? {} : { runsLeft: valid.times }),
    ...(valid.onlyIfChanged ? { onlyIfChanged: true as const } : {}),
    setAt: now.toISOString(),
    setBy,
    ...(setByTask ? { setByTask } : {}),
    enabled: true,
    nextRunAt: null,
    pending: null,
    quietSkips: 0,
    workerTurns: 0,
  };
  schedule.nextRunAt = nextScheduleRun(schedule, now);
  return schedule;
}

/**
 * A schedule came due: sends nothing when it watches for changes and none happened, otherwise
 * saves a pending run or merges into the one still waiting. A quiet run is skipped only while
 * `workersBusy`: with no worker in a turn no change could ever be seen, and the schedule would
 * never run again. An owner that watches more gives what changed as `watched`, and its quiet runs
 * are always skipped. Returns whether a run now waits.
 */
export function runDue(
  schedule: ConversationSchedule,
  now: Date,
  workersBusy = false,
  watched?: readonly string[],
): boolean {
  const dueAt = schedule.nextRunAt ?? now.toISOString();
  const after = new Date(Math.max(now.getTime(), Date.parse(dueAt)));
  if (schedule.onlyIfChanged) {
    const changes = changesSeen(schedule, watched);
    if (!changes.length && (workersBusy || watched)) {
      // A one-time check is spent by this: the caller retires it (`retireExhausted`).
      schedule.quietSkips += 1;
      schedule.nextRunAt = nextScheduleRun(schedule, after);
      return false;
    }
    addRun(schedule, dueAt, changes);
    schedule.workerTurns = 0;
  } else addRun(schedule, dueAt, []);
  schedule.quietSkips = 0;
  if (schedule.runsLeft !== undefined) schedule.runsLeft = Math.max(0, schedule.runsLeft - 1);
  schedule.nextRunAt = nextScheduleRun(schedule, after);
  return true;
}

/** What changed for a schedule since its last run, one line each. */
const changesSeen = (schedule: ConversationSchedule, watched: readonly string[] | undefined) => [
  ...(schedule.workerTurns
    ? [`${plural(schedule.workerTurns, "worker turn")} ended in this conversation`]
    : []),
  ...(watched ?? []).map((change) => change.slice(0, 500)),
];

/**
 * The person runs a schedule now: a run waits even when nothing changed or the schedule is paused.
 * It is extra, so the next run and the runs left stay as they were; a one-time schedule runs now
 * instead of later. A run that already waits is the one they get.
 */
export function runNow(
  state: AutomationState,
  id: string,
  now: Date,
  watched?: readonly string[],
): ConversationSchedule {
  const schedule = find(state, id);
  setHeld(state, schedule.owner, false);
  if (schedule.pending) return schedule;
  addRun(schedule, now.toISOString(), schedule.onlyIfChanged ? changesSeen(schedule, watched) : []);
  schedule.workerTurns = 0;
  schedule.quietSkips = 0;
  if (schedule.when.type === "once") schedule.nextRunAt = null;
  // An untold pause would tell the owner, in the same message, not to do this run.
  state.notices = state.notices.filter(
    (entry) => entry.scheduleId !== id || entry.change !== "paused",
  );
  return schedule;
}

function addRun(schedule: ConversationSchedule, dueAt: string, changes: string[]) {
  const shown =
    changes.length > SCHEDULE_LIMITS.changes
      ? [
          ...changes.slice(0, SCHEDULE_LIMITS.changes - 1),
          `${changes.length - SCHEDULE_LIMITS.changes + 1} more changes`,
        ]
      : changes;
  // A run still waiting takes the newer changes, never a second message.
  if (schedule.pending) {
    schedule.pending.merged += 1;
    schedule.pending.changes = [...schedule.pending.changes, ...shown].slice(
      -SCHEDULE_LIMITS.changes,
    );
    return;
  }
  schedule.pending = {
    dueAt,
    since: schedule.lastRun?.at ?? schedule.setAt,
    merged: 0,
    changes: shown,
  };
}

/**
 * After a restart: a recurring run missed while the backend was stopped is recorded once and not
 * replayed; a one-time run whose time passed is still delivered once.
 */
export function reconcileOnStart(schedule: ConversationSchedule, now: Date): void {
  if (schedule.when.type === "once") {
    // Its time may have passed while the backend was stopped; the next tick delivers it.
    schedule.nextRunAt = schedule.enabled && !spentOnce(schedule) ? schedule.when.at : null;
    return;
  }
  if (!schedule.enabled || !schedule.nextRunAt) {
    schedule.nextRunAt = nextScheduleRun(schedule, now);
    return;
  }
  const saved = Date.parse(schedule.nextRunAt);
  if (now.getTime() - saved <= MISSED_GRACE_MS) return;
  let count = 0;
  let cursor = new Date(saved - 1);
  while (count < MAX_COUNTED_MISSES) {
    cursor = nextOccurrence(schedule.when, cursor);
    if (cursor.getTime() > now.getTime()) break;
    count += 1;
  }
  schedule.missed = { at: new Date(saved).toISOString(), count: Math.max(1, count) };
  schedule.nextRunAt = nextScheduleRun(schedule, now);
}

/** The owner's waiting runs, oldest first, the person's changes and whether it is held. */
export function inbox(state: AutomationState, owner: ScheduleOwner): ScheduleInbox {
  const runs = owned(state, owner)
    .map(scheduleRun)
    .filter((run): run is ScheduleRun => !!run)
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
    .slice(0, SCHEDULE_LIMITS.perDelivery);
  return {
    runs,
    notices: state.notices.filter((notice) => sameOwner(notice.owner, owner)),
    held: state.held.some((entry) => sameOwner(entry, owner)),
  };
}

/** Clears the runs and notices the owner delivered; a run merged since stays waiting. */
export function delivered(
  state: AutomationState,
  owner: ScheduleOwner,
  runs: readonly { id: string; dueAt: string; merged: number }[],
  notices: readonly ScheduleNotice[],
  now: Date,
): void {
  for (const run of runs) {
    const schedule = state.schedules.find(
      (entry) => entry.id === run.id && sameOwner(entry.owner, owner),
    );
    const pending = schedule?.pending;
    if (!schedule || !pending || pending.dueAt !== run.dueAt || pending.merged !== run.merged)
      continue;
    schedule.pending = null;
    // A report made during this turn was saved against its due time. A
    // different occurrence must never inherit the previous run's outcome.
    const reported = schedule.lastRun?.at === pending.dueAt ? schedule.lastRun : undefined;
    schedule.lastRun = { ...reported, at: now.toISOString() };
    // A paused schedule the person ran has no next run, but may be resumed.
    const over = schedule.enabled || schedule.when.type === "once" || schedule.runsLeft === 0;
    if (schedule.nextRunAt === null && over)
      state.schedules = state.schedules.filter((entry) => entry !== schedule);
  }
  state.notices = state.notices.filter(
    (notice) =>
      !notices.some(
        (told) =>
          sameOwner(told.owner, owner) &&
          told.scheduleId === notice.scheduleId &&
          told.at === notice.at &&
          told.change === notice.change,
      ),
  );
}

export function report(
  state: AutomationState,
  owner: ScheduleOwner,
  id: string,
  outcome: "done" | "not_done",
  note: string,
  current?: ScheduleRun,
): ScheduleSummary {
  const schedule = find(state, id, owner);
  // The mailbox acknowledges only at turn end. Keep its claim outstanding
  // while saving the in-turn report, even if a subsequent tick has merged.
  if (current && current.dueAt === schedule.pending?.dueAt) {
    schedule.lastRun = { at: current.dueAt, outcome, note };
    return summarizeSchedule(schedule);
  }
  if (!schedule.lastRun)
    throw new AutomationError("refused", `Schedule ${id} has no delivered run to report on yet.`);
  schedule.lastRun = { at: schedule.lastRun.at, outcome, note };
  return summarizeSchedule(schedule);
}

/** Notes a worker turn that ended in the owner conversation; true when any schedule counts it. */
export function noteWorkerTurn(state: AutomationState, owner: ScheduleOwner): boolean {
  let counted = false;
  for (const schedule of owned(state, owner))
    if (schedule.onlyIfChanged) {
      schedule.workerTurns = Math.min(MAX_WORKER_TURNS, schedule.workerTurns + 1);
      counted = true;
    }
  return counted;
}

export function setHeld(state: AutomationState, owner: ScheduleOwner, held: boolean): boolean {
  const was = state.held.some((entry) => sameOwner(entry, owner));
  if (was === held) return false;
  state.held = held
    ? [...state.held, owner].slice(-SCHEDULE_LIMITS.total)
    : state.held.filter((entry) => !sameOwner(entry, owner));
  return true;
}

/** Ends the owner's schedules set by requests not in `tasks`, or all of them. Returns how many. */
export function retain(
  state: AutomationState,
  owner: ScheduleOwner,
  tasks: readonly string[] | undefined,
): number {
  const before = state.schedules.length;
  state.schedules = state.schedules.filter(
    (schedule) =>
      !sameOwner(schedule.owner, owner) ||
      (tasks !== undefined && (!schedule.setByTask || tasks.includes(schedule.setByTask))),
  );
  if (tasks === undefined) state.notices = state.notices.filter((n) => !sameOwner(n.owner, owner));
  return before - state.schedules.length;
}

function notice(
  state: AutomationState,
  schedule: ConversationSchedule,
  change: ScheduleNotice["change"],
  now: Date,
) {
  // The newest change to a schedule replaces an untold older one.
  state.notices = [
    ...state.notices.filter((entry) => entry.scheduleId !== schedule.id),
    {
      owner: schedule.owner,
      scheduleId: schedule.id,
      name: schedule.name,
      change,
      at: now.toISOString(),
    },
  ].slice(-SCHEDULE_LIMITS.total);
}

/** Ends a schedule: by its owner, or by the person, whose change the owner is told about. */
export function end(
  state: AutomationState,
  id: string,
  owner: ScheduleOwner | undefined,
  now: Date,
): ConversationSchedule {
  const schedule = find(state, id, owner);
  state.schedules = state.schedules.filter((entry) => entry !== schedule);
  if (!owner) notice(state, schedule, "ended", now);
  return schedule;
}

/**
 * A schedule that can never run again, whether enabled or paused, and has no run waiting: one with
 * a set number of runs that has spent them all, or a one-time schedule whose one check was spent,
 * such as a quiet check that found nothing changed.
 */
const exhausted = (schedule: ConversationSchedule) =>
  !schedule.pending &&
  (schedule.runsLeft === 0 || (schedule.when.type === "once" && spentOnce(schedule)));

/**
 * Whether a waiting run was counted against the runs left. A run the person asked for is extra
 * and not counted, but a due run merged into it is; a due run waits from one of its occurrences.
 */
const countedRun = (schedule: ConversationSchedule, pending: PendingRun) =>
  schedule.when.type !== "once" &&
  (pending.merged > 0 ||
    nextOccurrence(schedule.when, new Date(Date.parse(pending.dueAt) - 1)).toISOString() ===
      pending.dueAt);

/**
 * Ends every exhausted schedule, so none is ever shown that cannot run or counts against the
 * limits. Returns how many.
 */
export function retireExhausted(state: AutomationState): number {
  const before = state.schedules.length;
  state.schedules = state.schedules.filter((schedule) => !exhausted(schedule));
  return before - state.schedules.length;
}

/**
 * Whether the owner's turn already carries the schedule's waiting run, given what the mailbox is
 * carrying. Such a run can no longer be taken back.
 */
export const runInTurn = (schedule: ConversationSchedule, carried: ScheduleRun | undefined) =>
  !!schedule.pending && !!carried && carried.dueAt === schedule.pending.dueAt;

/**
 * The person pauses or resumes a schedule; a paused schedule keeps no run waiting. A waiting run
 * was already counted against the runs left, so pausing gives that run back and resuming delivers
 * it at the next due time. A run already in the owner's turn (`inTurn`) is being delivered: it
 * stays, counted, and a one-time schedule is spent by it. A schedule resumed with no runs left
 * ends, and its owner is told.
 */
export function setEnabled(
  state: AutomationState,
  id: string,
  enabled: boolean,
  now: Date,
  inTurn = false,
): ConversationSchedule {
  const schedule = find(state, id);
  if (schedule.enabled === enabled) return schedule;
  schedule.enabled = enabled;
  if (!enabled && schedule.pending && !inTurn) {
    if (schedule.runsLeft !== undefined && countedRun(schedule, schedule.pending))
      schedule.runsLeft = Math.min(SCHEDULE_LIMITS.maxRuns, schedule.runsLeft + 1);
    schedule.pending = null;
  }
  if (exhausted(schedule)) {
    state.schedules = state.schedules.filter((entry) => entry !== schedule);
    notice(state, schedule, "ended", now);
    return schedule;
  }
  schedule.nextRunAt = nextScheduleRun(schedule, now);
  notice(state, schedule, enabled ? "resumed" : "paused", now);
  return schedule;
}

export function list(state: AutomationState, owner?: ScheduleOwner): ScheduleSummary[] {
  return state.schedules
    .filter((schedule) => !owner || sameOwner(schedule.owner, owner))
    .toSorted(
      (a, b) =>
        (a.nextRunAt ? Date.parse(a.nextRunAt) : Number.MAX_SAFE_INTEGER) -
        (b.nextRunAt ? Date.parse(b.nextRunAt) : Number.MAX_SAFE_INTEGER),
    )
    .map(summarizeSchedule);
}
