import { z } from "zod";
import { isAbsoluteLocalPath } from "./values.js";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * Goals Relay or a Custom Assistant owns over days or weeks. Code60 checks in with the
 * conversation on the goal's schedule until it is ended, skips a check-in in code when nothing it
 * watches has changed, and keeps goals on disk so check-ins resume after a restart (`SEC-1.3.13`).
 * Project chats and workers get none of these tools.
 */
export const GOAL_TOOLS = ["code60_set_goal", "code60_list_goals", "code60_end_goal"] as const;
export type GoalTool = (typeof GOAL_TOOLS)[number];

export const isGoalTool = (name: string): name is GoalTool =>
  (GOAL_TOOLS as readonly string[]).includes(name);

const DAY_SECONDS = 24 * 60 * 60;

export const GOAL_LIMITS = {
  /** Goals one conversation may own at a time. */
  goals: 3,
  statement: 600,
  doneWhen: 600,
  reason: 600,
  /** Project folders whose Factory one goal watches. */
  projects: 5,
  minCheckSeconds: 15 * 60,
  maxCheckSeconds: 7 * DAY_SECONDS,
} as const;

/** A goal's ID, as `code60_set_goal` returns it. */
export const GOAL_ID_PATTERN = /^goal-[0-9a-f]{8}$/;
const goalId = z.string().regex(GOAL_ID_PATTERN);

const projectFolder = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) => !path.includes("\0") && isAbsoluteLocalPath(path),
    "projects must be absolute project folders",
  );

const goalToolSchemas = {
  code60_set_goal: z.strictObject({
    statement: z.string().trim().min(1).max(GOAL_LIMITS.statement),
    doneWhen: z.string().trim().min(1).max(GOAL_LIMITS.doneWhen),
    checkEverySeconds: z
      .number()
      .int()
      .min(GOAL_LIMITS.minCheckSeconds)
      .max(GOAL_LIMITS.maxCheckSeconds),
    projects: z
      .array(projectFolder)
      .max(GOAL_LIMITS.projects)
      .refine((folders) => new Set(folders).size === folders.length, "projects must be unique")
      .optional(),
  }),
  code60_list_goals: z.strictObject({}),
  code60_end_goal: z.strictObject({
    goalId,
    outcome: z.enum(["achieved", "abandoned"]),
    reason: z.string().trim().min(1).max(GOAL_LIMITS.reason),
  }),
};

export type GoalToolArgs<T extends GoalTool> = z.infer<(typeof goalToolSchemas)[T]>;

/** Checks a goal tool's arguments; a failure names the first problem in one line. */
export function parseGoalTool<T extends GoalTool>(name: T, value: unknown): GoalToolArgs<T> {
  const result = goalToolSchemas[name].safeParse(value ?? {});
  if (result.success) return result.data as GoalToolArgs<T>;
  const issue = result.error.issues[0];
  throw new Error(`${issue?.path.join(".") || name}: ${issue?.message ?? "invalid arguments"}`);
}

/** One goal as the tools and the chat report it. */
export interface GoalSummary {
  goalId: string;
  statement: string;
  doneWhen: string;
  /** Seconds between check-ins. */
  checkEverySeconds: number;
  projects: string[];
  setAt: string;
  nextCheckAt: string;
  lastCheckAt?: string;
  /** Check-ins skipped in a row because nothing the goal watches had changed. */
  quietSkips: number;
}

const WATCHES =
  "Before each check-in Code60 looks, in code, at what changed since the last one: turns of this conversation's workers that ended, and the Factory of each project folder named in projects (a spec moving to another stage, joining or leaving the line, opening a pull request, or a build waiting on a question). When nothing changed it skips the check-in without waking you; when something did, it sends you a check-in with the goal and what changed.";
const LIFETIME = `A conversation can own at most ${GOAL_LIMITS.goals} goals. Goals are saved: their check-ins resume after Code60 restarts, and a check-in waits while the user has stopped this conversation.`;

export const MCP_GOAL_TOOL_DEFINITIONS = [
  {
    name: "code60_set_goal" as const,
    title: "Own a goal",
    description: `Take ownership of a goal that takes days or weeks, such as getting a set of specs through a project's Factory: Code60 checks in with this conversation on a schedule until you end the goal with code60_end_goal. ${WATCHES} Set a goal only when the user asks you to own or see through something over time; for a single reminder use code60_set_timer. ${LIFETIME}`,
    properties: {
      statement: {
        type: "string",
        minLength: 1,
        maxLength: GOAL_LIMITS.statement,
        description:
          "The goal, written to your future self: what you are responsible for and for whom. It is sent back to you at every check-in.",
      },
      doneWhen: {
        type: "string",
        minLength: 1,
        maxLength: GOAL_LIMITS.doneWhen,
        description:
          "What must be true for the goal to be achieved, as something you can check, such as which pull requests are merged.",
      },
      checkEverySeconds: {
        type: "integer",
        minimum: GOAL_LIMITS.minCheckSeconds,
        maximum: GOAL_LIMITS.maxCheckSeconds,
        description:
          "Seconds between check-ins, from 900 (15 minutes) to 604800 (7 days). Pick the slowest pace that still catches what you watch in time.",
      },
      projects: {
        type: "array",
        maxItems: GOAL_LIMITS.projects,
        items: { type: "string" },
        description:
          "Absolute project folders whose Factory the check-ins watch. Leave it out when the goal involves no Factory.",
      },
    },
    required: ["statement", "doneWhen", "checkEverySeconds"],
    readOnly: false,
  },
  {
    name: "code60_list_goals" as const,
    title: "List goals",
    description:
      "List the goals this conversation owns, with each one's ID, statement, done-when, check-in interval, next check-in and how many quiet check-ins were skipped in a row.",
    properties: {},
    required: [] as string[],
    readOnly: true,
  },
  {
    name: "code60_end_goal" as const,
    title: "End a goal",
    description:
      "End one of this conversation's goals: achieved when its done-when holds, which you have checked; abandoned when it can no longer or should no longer be reached. Say why in reason. Its check-ins stop. Tell the user when you end a goal; the user can also end one from the chat.",
    properties: {
      goalId: {
        type: "string",
        pattern: "^goal-[0-9a-f]{8}$",
        description: "The goal's ID, such as goal-1a2b3c4d.",
      },
      outcome: { type: "string", enum: ["achieved", "abandoned"] },
      reason: {
        type: "string",
        minLength: 1,
        maxLength: GOAL_LIMITS.reason,
        description: "Why the goal ends: the evidence that it is achieved, or why it is abandoned.",
      },
    },
    required: ["goalId", "outcome", "reason"],
    readOnly: false,
  },
].map((tool) => ({
  kind: "goal" as const,
  name: tool.name,
  title: tool.title,
  description: tool.description,
  inputSchema: {
    type: "object" as const,
    properties: tool.properties as Record<string, Record<string, unknown>>,
    required: tool.required,
    additionalProperties: false as const,
  },
  readOnly: tool.readOnly,
  destructive: false,
}));
