import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  type EndedGoal,
  GOAL_ID_PATTERN,
  GOAL_LIMITS,
  type GoalCheckIn,
  type GoalSummary,
  type GoalTool,
  parseGoalTool,
} from "../bridge/index.js";
import type { TimerClock } from "./chat-timers.js";

/** Version of the saved goals file (`chat-goals` in the version registry). */
export const GOALS_FILE_FORMAT = 1;

/** What a goal remembers of one spec on a Factory line, to tell what changed. */
const specLineSchema = z.strictObject({
  title: z.string().max(200),
  stage: z.string().max(100),
  waiting: z.literal(true).optional(),
  pull: z.number().int().positive().optional(),
});
type SpecLine = z.infer<typeof specLineSchema>;

/** One project's Factory line by spec id, or null when Code60 could not read it. */
const lineSchema = z.record(z.string().max(100), specLineSchema).nullable();
export type FactoryLine = z.infer<typeof lineSchema>;

const instant = z.number().int().nonnegative();
const storedGoalSchema = z.strictObject({
  id: z.string().regex(GOAL_ID_PATTERN),
  statement: z.string().min(1).max(GOAL_LIMITS.statement),
  doneWhen: z.string().min(1).max(GOAL_LIMITS.doneWhen),
  checkEverySeconds: z
    .number()
    .int()
    .min(GOAL_LIMITS.minCheckSeconds)
    .max(GOAL_LIMITS.maxCheckSeconds),
  projects: z.array(z.string().min(1).max(4096)).max(GOAL_LIMITS.projects),
  setAt: instant,
  nextCheckAt: instant,
  lastCheckAt: instant.optional(),
  quietSkips: z.number().int().nonnegative(),
  /** The Factory lines as they were at the last check-in, or when the goal was set. */
  lines: z.record(z.string().max(4096), lineSchema),
});
type StoredGoal = z.infer<typeof storedGoalSchema>;

const goalsFileSchema = z.strictObject({
  format: z.literal(GOALS_FILE_FORMAT),
  goals: z.array(storedGoalSchema).max(GOAL_LIMITS.goals),
});

/** Where a conversation's goals are saved, as one JSON value. */
export interface GoalFile {
  /** The saved value, or undefined when nothing was saved yet. */
  read(): Promise<unknown>;
  /** Replaces the saved value whole. */
  write(value: unknown): Promise<void>;
}

/** Reads the Factory line of each project folder; a folder it cannot read maps to null. */
export type ReadFactoryLines = (
  projects: readonly string[],
) => Promise<Record<string, FactoryLine>>;

/** A spec's name in a change line, quoted and bounded, since it is a project's text. */
const named = (title: string) =>
  JSON.stringify(title.length > 80 ? `${title.slice(0, 79)}…` : title);
const MAX_CHANGES = 20;

/** What changed between two readings of one project's Factory line, one line per change. */
export function lineChanges(project: string, before: FactoryLine, now: FactoryLine): string[] {
  if (now === null)
    return before === null ? [] : [`Code60 could not read the Factory in ${project}`];
  if (before === null) return [`The Factory in ${project} can be read again`];
  const changes: string[] = [];
  for (const [id, spec] of Object.entries(now)) {
    const was = Object.hasOwn(before, id) ? before[id] : undefined;
    if (!was) {
      changes.push(`${named(spec.title)} joined the line in ${project}, in ${spec.stage}`);
      continue;
    }
    if (was.stage !== spec.stage)
      changes.push(`${named(spec.title)} moved from ${was.stage} to ${spec.stage} in ${project}`);
    if (spec.waiting && !was.waiting)
      changes.push(`${named(spec.title)}'s build is waiting on a question in ${project}`);
    if (spec.pull !== undefined && spec.pull !== was.pull)
      changes.push(`${named(spec.title)} has pull request #${spec.pull} in ${project}`);
  }
  for (const [id, spec] of Object.entries(before))
    if (!Object.hasOwn(now, id)) changes.push(`${named(spec.title)} left the line in ${project}`);
  return changes;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * The goals one Relay or Custom Assistant conversation owns. They are saved whole on every
 * change, so check-ins resume after a restart. When a goal comes due, its check-in is sent only
 * if something it watches changed since the last one; a quiet one is skipped in code, with no
 * model turn. A check-in waits in `pending` until the conversation delivers it between turns.
 */
export class ChatGoals {
  private goals: StoredGoal[] = [];
  /** Worker turns that ended in the conversation since each goal's last check-in. */
  private readonly workerTurns = new Map<string, number>();
  private readonly cancels = new Map<string, () => void>();
  private readonly checking = new Set<string>();
  private checkIns: GoalCheckIn[] = [];
  /** Goals the person ended from the chat, until the conversation is told. Not saved. */
  private endedByPerson: EndedGoal[] = [];
  private stopped = false;
  /** Serializes saves so the file always holds the latest goals. */
  private saving: Promise<void> = Promise.resolve();

  /** Called when a check-in is waiting; the owner delivers it at its next free turn. */
  onDue: () => void = () => {};
  /** Called whenever the goals change, so the chat can show them. */
  onChange: () => void = () => {};

  constructor(
    private readonly file: GoalFile,
    private readonly readLines: ReadFactoryLines,
    private readonly clock: TimerClock,
  ) {}

  /** Loads the saved goals and arms their check-ins; an overdue one is checked at once. */
  async load(): Promise<void> {
    const value = await this.file.read();
    if (value === undefined) return;
    const saved = goalsFileSchema.parse(value);
    this.goals = saved.goals;
    for (const goal of this.goals) this.arm(goal);
    this.onChange();
  }

  get size(): number {
    return this.goals.length;
  }

  list(): GoalSummary[] {
    return this.goals
      .toSorted((a, b) => a.nextCheckAt - b.nextCheckAt)
      .map((goal) => ({
        goalId: goal.id,
        statement: goal.statement,
        doneWhen: goal.doneWhen,
        checkEverySeconds: goal.checkEverySeconds,
        projects: goal.projects,
        setAt: new Date(goal.setAt).toISOString(),
        nextCheckAt: new Date(goal.nextCheckAt).toISOString(),
        ...(goal.lastCheckAt === undefined
          ? {}
          : { lastCheckAt: new Date(goal.lastCheckAt).toISOString() }),
        quietSkips: goal.quietSkips,
      }));
  }

  /** Check-ins waiting for delivery, oldest first. */
  pending(): readonly GoalCheckIn[] {
    return this.checkIns;
  }

  /** Drops check-ins once the conversation accepted them. */
  acknowledge(delivered: readonly GoalCheckIn[]): void {
    this.checkIns = this.checkIns.filter((checkIn) => !delivered.includes(checkIn));
  }

  /** Goals the person ended that the conversation has not been told about, oldest first. */
  untold(): readonly EndedGoal[] {
    return this.endedByPerson;
  }

  /** Drops notices once the conversation accepted the message that carried them. */
  told(notices: readonly EndedGoal[]): void {
    this.endedByPerson = this.endedByPerson.filter((goal) => !notices.includes(goal));
  }

  /** Keeps notices whose message was refused, for the conversation's next message. */
  retell(notices: readonly EndedGoal[]): void {
    this.endedByPerson = [
      ...notices.filter((goal) => !this.endedByPerson.includes(goal)),
      ...this.endedByPerson,
    ];
  }

  /** Notes a worker turn that ended in the conversation, for every goal's next check-in. */
  noteWorkerTurn(): void {
    for (const goal of this.goals)
      this.workerTurns.set(goal.id, (this.workerTurns.get(goal.id) ?? 0) + 1);
  }

  async call(name: GoalTool, args: unknown): Promise<unknown> {
    if (name === "code60_list_goals") {
      parseGoalTool(name, args);
      return { now: new Date(this.clock.now()).toISOString(), goals: this.list() };
    }
    if (name === "code60_end_goal") {
      const { goalId, outcome, reason } = parseGoalTool(name, args);
      if (!(await this.end(goalId))) throw new Error(`This conversation has no goal ${goalId}`);
      return { ended: goalId, outcome, reason };
    }
    return this.set(parseGoalTool(name, args));
  }

  private async set(args: {
    statement: string;
    doneWhen: string;
    checkEverySeconds: number;
    projects?: string[] | undefined;
  }): Promise<GoalSummary> {
    if (this.goals.length >= GOAL_LIMITS.goals)
      throw new Error(
        `This conversation already owns ${GOAL_LIMITS.goals} goals. End one with code60_end_goal first.`,
      );
    const projects = args.projects ?? [];
    // The first check-in compares against the line as it is now.
    const lines = await this.readLines(projects);
    const unread = projects.filter((project) => lines[project] === null);
    if (unread.length)
      throw new Error(
        `Code60 could not read the Factory in ${unread.join(", ")}. Name a known project's folder, or leave projects out.`,
      );
    if (this.goals.length >= GOAL_LIMITS.goals)
      throw new Error(
        `This conversation already owns ${GOAL_LIMITS.goals} goals. End one with code60_end_goal first.`,
      );
    const now = this.clock.now();
    let id: string;
    do id = `goal-${randomBytes(4).toString("hex")}`;
    while (this.goals.some((goal) => goal.id === id));
    const goal: StoredGoal = {
      id,
      statement: args.statement,
      doneWhen: args.doneWhen,
      checkEverySeconds: args.checkEverySeconds,
      projects,
      setAt: now,
      nextCheckAt: now + args.checkEverySeconds * 1000,
      quietSkips: 0,
      lines,
    };
    this.goals.push(goal);
    await this.save();
    this.arm(goal);
    this.onChange();
    return this.list().find((summary) => summary.goalId === id) as GoalSummary;
  }

  /**
   * Ends a goal, by its owner's tool or by the person; its check-ins stop. A goal the person ended
   * waits in `untold` until the conversation is told, since it did not end it itself.
   */
  async end(goalId: string, byPerson = false): Promise<boolean> {
    const index = this.goals.findIndex((goal) => goal.id === goalId);
    const goal = this.goals[index];
    if (!goal) return false;
    this.goals.splice(index, 1);
    if (byPerson)
      this.endedByPerson.push({
        goalId,
        statement: goal.statement,
        endedAt: this.clock.now(),
      });
    this.cancels.get(goalId)?.();
    this.cancels.delete(goalId);
    this.workerTurns.delete(goalId);
    this.checkIns = this.checkIns.filter((checkIn) => checkIn.goalId !== goalId);
    await this.save();
    this.onChange();
    return true;
  }

  /** Stops every check-in; the goals stay saved for the next start. */
  stop(): void {
    this.stopped = true;
    for (const cancel of this.cancels.values()) cancel();
    this.cancels.clear();
  }

  private arm(goal: StoredGoal): void {
    if (this.stopped) return;
    this.cancels.get(goal.id)?.();
    const delay = Math.max(0, goal.nextCheckAt - this.clock.now());
    this.cancels.set(
      goal.id,
      this.clock.schedule(() => {
        this.cancels.delete(goal.id);
        void this.check(goal.id).catch(() => {});
      }, delay),
    );
  }

  /** A goal came due: sends a check-in if anything it watches changed, else skips it. */
  async check(goalId: string): Promise<void> {
    if (this.stopped || this.checking.has(goalId)) return;
    this.checking.add(goalId);
    try {
      const goal = this.goals.find((entry) => entry.id === goalId);
      if (!goal) return;
      const lines = await this.readLines(goal.projects);
      // Ended while the lines were read.
      if (this.stopped || !this.goals.includes(goal)) return;
      const workerTurns = this.workerTurns.get(goal.id) ?? 0;
      const changes = goal.projects.flatMap((project) =>
        lineChanges(project, goal.lines[project] ?? null, lines[project] ?? null),
      );
      if (workerTurns)
        changes.push(`${plural(workerTurns, "worker turn")} ended in this conversation`);
      const now = this.clock.now();
      goal.nextCheckAt = now + goal.checkEverySeconds * 1000;
      if (!changes.length) goal.quietSkips += 1;
      else {
        const shown =
          changes.length > MAX_CHANGES
            ? [...changes.slice(0, MAX_CHANGES), `${changes.length - MAX_CHANGES} more changes`]
            : changes;
        const waiting = this.checkIns.find((checkIn) => checkIn.goalId === goal.id);
        // A check-in still waiting for delivery takes the newer changes, never a second message.
        if (waiting) waiting.changes = [...waiting.changes, ...shown].slice(-MAX_CHANGES);
        else
          this.checkIns.push({
            goalId: goal.id,
            statement: goal.statement,
            doneWhen: goal.doneWhen,
            setAt: goal.setAt,
            since: goal.lastCheckAt ?? goal.setAt,
            changes: shown,
          });
        goal.lines = lines;
        goal.lastCheckAt = now;
        goal.quietSkips = 0;
        this.workerTurns.delete(goal.id);
      }
      await this.save();
      this.arm(goal);
      this.onChange();
      if (changes.length) this.onDue();
    } finally {
      this.checking.delete(goalId);
    }
  }

  private save(): Promise<void> {
    const value = structuredClone({ format: GOALS_FILE_FORMAT, goals: this.goals });
    const next = this.saving.then(() => this.file.write(value));
    this.saving = next.catch(() => {});
    return next;
  }
}

/** The line Code60 keeps of one Factory status reading. */
export function factoryLine(
  specs: readonly {
    specId: string;
    title: string;
    stage: string;
    waiting?: true;
    pull?: { number: number };
  }[],
): Exclude<FactoryLine, null> {
  return Object.fromEntries(
    specs.map((spec): [string, SpecLine] => [
      spec.specId,
      {
        title: spec.title.slice(0, 200),
        stage: spec.stage.slice(0, 100),
        ...(spec.waiting ? { waiting: true as const } : {}),
        ...(spec.pull ? { pull: spec.pull.number } : {}),
      },
    ]),
  );
}
