import { rename } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { SCHEDULE_LIMITS, type ScheduleDraft, type ScheduleOwner } from "../bridge/index.js";
import type { ScheduleHub } from "./conversation-schedules.js";
import { readRelayState } from "./relay-storage.js";

/**
 * Version of the goals file Relay and Custom Assistants saved before schedules replaced goals
 * (`chat-goals` in the version registry). Code60 only reads it once, to move its goals into the
 * scheduler, and then renames it.
 */
export const GOALS_FILE_FORMAT = 1;

const MAX_GOALS_FILE_BYTES = 1024 * 1024;

const savedGoalsSchema = z.object({
  format: z.literal(GOALS_FILE_FORMAT),
  goals: z
    .array(
      z.object({
        statement: z.string().min(1).max(SCHEDULE_LIMITS.statement),
        doneWhen: z.string().min(1).max(SCHEDULE_LIMITS.doneWhen),
        checkEverySeconds: z.number().int().positive(),
        projects: z.array(z.string().min(1).max(4096)).max(SCHEDULE_LIMITS.projects),
        nextCheckAt: z.number().int().nonnegative(),
      }),
    )
    .max(SCHEDULE_LIMITS.goalsPerOwner),
});

const GOAL_BRIEF =
  "Work toward this goal: check it against its done-when, then take the next step it needs, or tell the user what you need from them.";

/** The schedule a saved goal becomes: the same goal, pace and watched projects. */
export function goalDraft(
  goal: z.infer<typeof savedGoalsSchema>["goals"][number],
  owner: ScheduleOwner,
  now: Date,
): ScheduleDraft {
  const everyMinutes = Math.min(
    SCHEDULE_LIMITS.maxEveryMinutes,
    Math.max(SCHEDULE_LIMITS.minGoalEveryMinutes, Math.round(goal.checkEverySeconds / 60)),
  );
  const projects = owner.kind === "relay" ? goal.projects : [];
  const name = goal.statement.replace(/\s+/g, " ").trim();
  return {
    name: name.length > SCHEDULE_LIMITS.name ? `${name.slice(0, SCHEDULE_LIMITS.name - 1)}…` : name,
    brief: GOAL_BRIEF,
    goal: { statement: goal.statement, doneWhen: goal.doneWhen },
    when: {
      type: "interval",
      everyMinutes,
      anchor: new Date(Math.max(goal.nextCheckAt, now.getTime())).toISOString(),
    },
    onlyIfChanged: true,
    ...(projects.length ? { projects } : {}),
  };
}

/**
 * Moves the goals a conversation saved in `goals.json` into the scheduler, once, then renames the
 * file to `goals.json.migrated`. A file Code60 cannot read stays where it is, and the error says so.
 */
export async function migrateSavedGoals(
  root: string,
  owner: ScheduleOwner,
  hub: ScheduleHub,
  now: () => Date,
): Promise<string | undefined> {
  const path = join(root, "goals.json");
  let saved: unknown;
  try {
    saved = await readRelayState(path, MAX_GOALS_FILE_BYTES);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return "Saved goals could not be read. The file was preserved.";
  }
  const parsed = savedGoalsSchema.safeParse(saved);
  if (!parsed.success) return "Saved goals could not be read. The file was preserved.";
  const failed: string[] = [];
  for (const goal of parsed.data.goals) {
    const draft = goalDraft(goal, owner, now());
    const create = (next: ScheduleDraft) =>
      hub.request({ action: "scheduleCreate", owner, draft: next, setBy: "agent" });
    try {
      await create(draft);
    } catch (cause) {
      // A project Code60 can no longer read: keep the goal, without watching that Factory.
      const { projects: _, ...unwatched } = draft;
      const kept = draft.projects
        ? await create(unwatched).then(
            () => true,
            () => false,
          )
        : false;
      failed.push(
        `${goal.statement.slice(0, 60)}: ${(cause as Error).message}${kept ? " It was kept without watching a project." : ""}`,
      );
    }
  }
  await rename(path, `${path}.migrated`);
  return failed.length
    ? `Some saved goals could not become schedules: ${failed.join("; ")}`
    : undefined;
}
