import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScheduleDraft } from "../bridge/index.js";
import { ScheduleHub } from "./conversation-schedules.js";
import { GOALS_FILE_FORMAT, migrateSavedGoals } from "./goal-migration.js";

const NOW = new Date("2026-12-17T09:00:00.000Z");
const goal = {
  statement: "See CSV export merged",
  doneWhen: "Its pull request is merged",
  checkEverySeconds: 21_600,
  nextCheckAt: NOW.getTime() + 3_600_000,
};

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-goal-migration-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Moves these saved goals, and returns the drafts the scheduler was asked to set. */
async function migrate(goals: object[]) {
  await writeFile(
    join(root, "goals.json"),
    `${JSON.stringify({ format: GOALS_FILE_FORMAT, goals })}\n`,
    { mode: 0o600 },
  );
  const drafts: ScheduleDraft[] = [];
  const request = vi.fn(async (value: { action: string; draft?: ScheduleDraft }) => {
    if (value.action === "scheduleCreate" && value.draft) drafts.push(value.draft);
    return [];
  });
  const hub = new ScheduleHub();
  hub.attach({ request } as unknown as Parameters<ScheduleHub["attach"]>[0]);
  const error = await migrateSavedGoals(root, { kind: "relay" }, hub, () => NOW);
  return { drafts, error };
}

it("ignores the projects a goal watched, whatever they hold, and keeps the goal", async () => {
  const watched = [["/work/shop"], Array.from({ length: 9 }, (_, n) => `/work/${n}`)];
  const { drafts, error } = await migrate([
    ...watched.map((projects) => ({ ...goal, projects })),
    goal,
  ]);
  expect(error).toBeUndefined();
  expect(drafts).toHaveLength(watched.length + 1);
  for (const draft of drafts)
    expect(draft).toEqual({
      name: goal.statement,
      brief: expect.any(String),
      goal: { statement: goal.statement, doneWhen: goal.doneWhen },
      when: { type: "interval", everyMinutes: 360, anchor: "2026-12-17T10:00:00.000Z" },
      onlyIfChanged: true,
    });
  expect(await readdir(root)).toEqual(["goals.json.migrated"]);
});
