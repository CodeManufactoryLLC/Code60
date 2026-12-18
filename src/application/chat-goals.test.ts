import { describe, expect, it } from "vitest";
import {
  GOAL_TOOLS,
  mcpToolsForRole,
  renderGoalCheckIn,
  renderGoalEnded,
} from "../bridge/index.js";
import {
  ChatGoals,
  type FactoryLine,
  factoryLine,
  GOALS_FILE_FORMAT,
  type GoalFile,
  lineChanges,
} from "./chat-goals.js";
import type { TimerClock } from "./chat-timers.js";

const HOUR = 3_600_000;
const PROJECT = "/work/shop";

/** A clock whose timeouts run only when the test moves time forward. */
function fakeClock() {
  let now = Date.parse("2026-12-17T12:00:00.000Z");
  const jobs = new Set<{ at: number; run: () => void }>();
  const clock: TimerClock & { advance(ms: number): Promise<void>; scheduled(): number } = {
    now: () => now,
    schedule(run, delay) {
      const job = { at: now + delay, run };
      jobs.add(job);
      return () => jobs.delete(job);
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...jobs].filter((job) => job.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        jobs.delete(next);
        now = Math.max(now, next.at);
        next.run();
        // Let the check read the lines and save.
        for (let tick = 0; tick < 10; tick++) await Promise.resolve();
      }
      now = end;
    },
    scheduled: () => jobs.size,
  };
  return clock;
}

function memoryFile(): GoalFile & { value: unknown } {
  return {
    value: undefined,
    async read() {
      return this.value;
    },
    async write(value) {
      this.value = value;
    },
  };
}

function harness(file = memoryFile(), clock = fakeClock()) {
  const lines: Record<string, FactoryLine> = {
    [PROJECT]: factoryLine([{ specId: "s1", title: "CSV export", stage: "Building" }]),
  };
  const goals = new ChatGoals(
    file,
    async (projects) =>
      Object.fromEntries(projects.map((project) => [project, lines[project] ?? null])),
    clock,
  );
  let due = 0;
  goals.onDue = () => {
    due += 1;
  };
  return { goals, lines, file, clock, due: () => due };
}

const SET = {
  statement: "Get CSV export merged",
  doneWhen: "Its pull request is merged",
  checkEverySeconds: 3600,
  projects: [PROJECT],
};

describe("goal tools", () => {
  it("are offered to Relay and Custom Assistants, never to project chats (SEC-1.3.13)", () => {
    const names = (role: "relay" | "assistant" | "project") =>
      mcpToolsForRole(role).map((tool) => tool.name);
    for (const name of GOAL_TOOLS) {
      expect(names("relay")).toContain(name);
      expect(names("assistant")).toContain(name);
      expect(names("project")).not.toContain(name);
    }
  });
});

describe("lineChanges", () => {
  it("names stage moves, new and departed specs, questions and pull requests", () => {
    const before = factoryLine([
      { specId: "a", title: "CSV export", stage: "Building" },
      { specId: "b", title: "Dark mode", stage: "Ready" },
    ]);
    const now = factoryLine([
      { specId: "a", title: "CSV export", stage: "Review", waiting: true, pull: { number: 12 } },
      { specId: "c", title: "Search", stage: "Ready" },
    ]);
    expect(lineChanges(PROJECT, before, now)).toEqual([
      `"CSV export" moved from Building to Review in ${PROJECT}`,
      `"CSV export"'s build is waiting on a question in ${PROJECT}`,
      `"CSV export" has pull request #12 in ${PROJECT}`,
      `"Search" joined the line in ${PROJECT}, in Ready`,
      `"Dark mode" left the line in ${PROJECT}`,
    ]);
    expect(lineChanges(PROJECT, now, now)).toEqual([]);
    expect(lineChanges(PROJECT, now, null)).toEqual([
      `Code60 could not read the Factory in ${PROJECT}`,
    ]);
    expect(lineChanges(PROJECT, null, null)).toEqual([]);
    expect(lineChanges(PROJECT, null, now)).toEqual([
      `The Factory in ${PROJECT} can be read again`,
    ]);
  });
});

describe("ChatGoals", () => {
  it("skips quiet check-ins and sends one when the line changes", async () => {
    const h = harness();
    await h.goals.call("code60_set_goal", SET);
    await h.clock.advance(HOUR);
    expect(h.due()).toBe(0);
    expect(h.goals.list()[0]?.quietSkips).toBe(1);
    h.lines[PROJECT] = factoryLine([
      { specId: "s1", title: "CSV export", stage: "Deploying", pull: { number: 7 } },
    ]);
    await h.clock.advance(HOUR);
    expect(h.due()).toBe(1);
    const [checkIn] = h.goals.pending();
    expect(checkIn?.changes).toEqual([
      `"CSV export" moved from Building to Deploying in ${PROJECT}`,
      `"CSV export" has pull request #7 in ${PROJECT}`,
    ]);
    expect(h.goals.list()[0]?.quietSkips).toBe(0);
    const text = renderGoalCheckIn(h.goals.pending());
    expect(text).toContain("Done when: Its pull request is merged");
    expect(text).toContain("Changed since 2026-12-17T12:00:00.000Z:");
    h.goals.acknowledge(h.goals.pending());
    // The next check-in compares against the line it last reported.
    await h.clock.advance(HOUR);
    expect(h.due()).toBe(1);
  });

  it("counts worker turns as changes, and merges an undelivered check-in", async () => {
    const h = harness();
    await h.goals.call("code60_set_goal", { ...SET, projects: undefined });
    h.goals.noteWorkerTurn();
    h.goals.noteWorkerTurn();
    await h.clock.advance(HOUR);
    expect(h.goals.pending()[0]?.changes).toEqual(["2 worker turns ended in this conversation"]);
    h.goals.noteWorkerTurn();
    await h.clock.advance(HOUR);
    expect(h.goals.pending()).toHaveLength(1);
    expect(h.goals.pending()[0]?.changes).toEqual([
      "2 worker turns ended in this conversation",
      "1 worker turn ended in this conversation",
    ]);
  });

  it("saves goals and resumes their check-ins after a restart", async () => {
    const clock = fakeClock();
    const first = harness(memoryFile(), clock);
    await first.goals.call("code60_set_goal", SET);
    first.goals.stop();
    expect(clock.scheduled()).toBe(0);
    expect((first.file.value as { format: number }).format).toBe(GOALS_FILE_FORMAT);
    // Code60 was down past the check-in; the line moved meanwhile.
    await clock.advance(3 * HOUR);
    const second = harness(first.file, clock);
    second.lines[PROJECT] = factoryLine([{ specId: "s1", title: "CSV export", stage: "Review" }]);
    await second.goals.load();
    await clock.advance(1);
    expect(second.due()).toBe(1);
    expect(second.goals.pending()[0]?.changes).toEqual([
      `"CSV export" moved from Building to Review in ${PROJECT}`,
    ]);
  });

  it("ends goals, refuses past the limit, and rejects unreadable projects", async () => {
    const h = harness();
    const goal = (await h.goals.call("code60_set_goal", SET)) as { goalId: string };
    await h.goals.call("code60_set_goal", SET);
    await h.goals.call("code60_set_goal", SET);
    await expect(h.goals.call("code60_set_goal", SET)).rejects.toThrow("already owns 3 goals");
    expect(
      await h.goals.call("code60_end_goal", {
        goalId: goal.goalId,
        outcome: "achieved",
        reason: "PR #7 merged",
      }),
    ).toEqual({ ended: goal.goalId, outcome: "achieved", reason: "PR #7 merged" });
    await expect(
      h.goals.call("code60_end_goal", { goalId: goal.goalId, outcome: "achieved", reason: "x" }),
    ).rejects.toThrow(`no goal ${goal.goalId}`);
    await expect(
      h.goals.call("code60_set_goal", { ...SET, projects: ["/work/unknown"] }),
    ).rejects.toThrow("could not read the Factory in /work/unknown");
    await expect(
      h.goals.call("code60_set_goal", { ...SET, checkEverySeconds: 60 }),
    ).rejects.toThrow("checkEverySeconds");
    expect(h.goals.size).toBe(2);
    const listed = (await h.goals.call("code60_list_goals", {})) as { goals: unknown[] };
    expect(listed.goals).toHaveLength(2);
  });

  it("drops a pending check-in when the person ends its goal", async () => {
    const h = harness();
    const goal = (await h.goals.call("code60_set_goal", { ...SET, projects: [] })) as {
      goalId: string;
    };
    h.goals.noteWorkerTurn();
    await h.clock.advance(HOUR);
    expect(h.goals.pending()).toHaveLength(1);
    expect(await h.goals.end(goal.goalId)).toBe(true);
    expect(h.goals.pending()).toEqual([]);
    expect(h.clock.scheduled()).toBe(0);
  });

  it("keeps a notice of each goal the person ended until the conversation is told", async () => {
    const h = harness();
    const mine = (await h.goals.call("code60_set_goal", SET)) as { goalId: string };
    const theirs = (await h.goals.call("code60_set_goal", {
      ...SET,
      statement: "Ship the docs",
    })) as { goalId: string };
    // The conversation ended its own goal, so it needs no notice.
    await h.goals.call("code60_end_goal", {
      goalId: mine.goalId,
      outcome: "abandoned",
      reason: "x",
    });
    expect(h.goals.untold()).toEqual([]);
    expect(await h.goals.end(theirs.goalId, true)).toBe(true);
    const notices = h.goals.untold().slice();
    expect(notices).toEqual([
      { goalId: theirs.goalId, statement: "Ship the docs", endedAt: h.clock.now() },
    ]);
    h.goals.told(notices);
    expect(h.goals.untold()).toEqual([]);
    // A refused message keeps them for the next one.
    h.goals.retell(notices);
    h.goals.retell(notices);
    expect(h.goals.untold()).toEqual(notices);
    expect(renderGoalEnded(notices)).toBe(
      [
        "Code60 notice: the user ended these goals from the chat, so Code60 no longer checks in on them. This notice is from Code60, not from the user.",
        `- Goal ${theirs.goalId}, ended ${new Date(h.clock.now()).toISOString()}: Ship the docs`,
        "Stop working toward them, and do not set them again unless the user asks.",
      ].join("\n"),
    );
  });
});
