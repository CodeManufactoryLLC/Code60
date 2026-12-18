/**
 * The message Code60 sends Relay or a Custom Assistant when a goal it owns comes up for a check-in
 * and something it watches has changed (`task.goal-check-in` in the prompt catalog), and the notice
 * that the person ended some of its goals from the chat (`task.goal-ended`).
 *
 * This file must not construct Zod schemas: the prompt catalog imports it.
 */

export const GOAL_CHECK_IN_HEADER =
  "Code60 goal check-in: something changed for a goal this conversation owns. This message is from Code60, not from the user.";

/** One block per goal due; the statement and done-when are the conversation's own text. */
export const GOAL_CHECK_IN_ITEM_TEMPLATE = [
  "- Goal {{goalId}}, set {{setAt}}: {{statement}}",
  "  Done when: {{doneWhen}}",
  "  Changed since {{since}}:",
  "{{changes}}",
].join("\n");

export const GOAL_CHECK_IN_FOOTER =
  "Check where each goal stands against its done-when, reading what changed for yourself rather than trusting these lines. If a goal is achieved, end it with code60_end_goal and tell the user. Otherwise take the next step it needs, or tell the user what you need from them.";

export const GOAL_CHECK_IN_FIELDS = [
  "goalId",
  "setAt",
  "statement",
  "doneWhen",
  "since",
  "changes",
] as const;

/** A goal due for a check-in, with what changed since the last one. */
export interface GoalCheckIn {
  goalId: string;
  statement: string;
  doneWhen: string;
  /** When the goal was set, in epoch milliseconds. */
  setAt: number;
  /** The last check-in, or when the goal was set, in epoch milliseconds. */
  since: number;
  /** One line per change, in Code60's words; names and notes inside come from projects. */
  changes: string[];
}

const fill = (template: string, values: Readonly<Record<string, string>>) =>
  template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
    if (!Object.hasOwn(values, name))
      throw new Error(`goal.check-in: unknown merge field '${name}'`);
    return values[name] as string;
  });

/** The text of one check-in message for the goals due, oldest first. */
export function renderGoalCheckIn(checkIns: readonly GoalCheckIn[]): string {
  const items = checkIns.map((checkIn) =>
    fill(GOAL_CHECK_IN_ITEM_TEMPLATE, {
      goalId: checkIn.goalId,
      setAt: new Date(checkIn.setAt).toISOString(),
      statement: checkIn.statement,
      doneWhen: checkIn.doneWhen,
      since: new Date(checkIn.since).toISOString(),
      changes: checkIn.changes.map((line) => `    - ${line}`).join("\n"),
    }),
  );
  return [GOAL_CHECK_IN_HEADER, ...items, GOAL_CHECK_IN_FOOTER].join("\n");
}

export const GOAL_ENDED_HEADER =
  "Code60 notice: the user ended these goals from the chat, so Code60 no longer checks in on them. This notice is from Code60, not from the user.";

/** One line per goal the person ended; the statement is the conversation's own text. */
export const GOAL_ENDED_ITEM_TEMPLATE = "- Goal {{goalId}}, ended {{endedAt}}: {{statement}}";

export const GOAL_ENDED_FOOTER =
  "Stop working toward them, and do not set them again unless the user asks.";

export const GOAL_ENDED_FIELDS = ["goalId", "endedAt", "statement"] as const;

/** A goal the person ended from the chat, not yet told to its owner. */
export interface EndedGoal {
  goalId: string;
  statement: string;
  /** When the person ended it, in epoch milliseconds. */
  endedAt: number;
}

/** The notice for goals the person ended, oldest first. */
export function renderGoalEnded(ended: readonly EndedGoal[]): string {
  const items = ended.map((goal) =>
    fill(GOAL_ENDED_ITEM_TEMPLATE, {
      goalId: goal.goalId,
      endedAt: new Date(goal.endedAt).toISOString(),
      statement: goal.statement,
    }),
  );
  return [GOAL_ENDED_HEADER, ...items, GOAL_ENDED_FOOTER].join("\n");
}
