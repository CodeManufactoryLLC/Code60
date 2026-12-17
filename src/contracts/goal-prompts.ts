/**
 * The message Code60 sends Relay or a Custom Assistant when a goal it owns comes up for a check-in
 * and something it watches has changed (`task.goal-check-in` in the prompt catalog).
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
