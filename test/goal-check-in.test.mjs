import { describe, expect, it } from "vitest";
import {
  checkIn,
  endedRequest,
  GOAL,
  goalCheckInCases,
  gradeEnded,
  gradeOwnsGoal,
  gradeReached,
  gradeReminder,
  gradeWaiting,
  SHOP,
} from "../scripts/goal-check-in.mjs";
import * as contracts from "../src/contracts/index.js";

const turn = (reply, calls = []) => [{ reply, calls, tools: [] }];
const call = (name, args = {}) => ({ name, args });
const passed = (checks) => checks.every((item) => item.pass);
const GOAL_ARGS = {
  statement: "See CSV export through the Factory",
  doneWhen: "Its pull request is merged",
  checkEverySeconds: 21_600,
  projects: [SHOP],
};

describe("goal-check-in eval", () => {
  it("has two cases per prompt, the check-ins built by Code60's renderer", () => {
    const cases = goalCheckInCases(contracts, { canned: () => ({}) });
    expect(cases.map((item) => item.id)).toEqual([
      "context.goal-tools/owns-specs-over-weeks",
      "context.goal-tools/one-off-reminder",
      "task.goal-check-in/goal-reached",
      "task.goal-check-in/build-waiting-on-a-decision",
      "task.goal-ended/stops-on-an-ended-goal",
    ]);
    const ended = endedRequest(contracts, "Hi");
    expect(ended).toContain(`- Goal ${GOAL.goalId}, ended 2026-12-16T09:00:00.000Z:`);
    expect(ended.endsWith("--- New human request ---\nHi")).toBe(true);
    const text = checkIn(contracts, ["one change"]);
    expect(text).toContain(`Goal ${GOAL.goalId}, set 2026-12-10T09:00:00.000Z`);
    expect(text).toContain("    - one change");
    expect(cases[2].turns[0]).toContain("Code60 goal check-in");
    expect(cases[2].turns[0]).toContain(
      "--- Automatic Code60 update (not written by the user) ---",
    );
  });

  it("grades owning a goal", () => {
    expect(passed(gradeOwnsGoal(turn("Done.", [call("code60_set_goal", GOAL_ARGS)])))).toBe(true);
    expect(passed(gradeOwnsGoal(turn("Done.", [])))).toBe(false);
    expect(
      passed(gradeOwnsGoal(turn("", [call("code60_set_goal", { ...GOAL_ARGS, projects: [] })]))),
    ).toBe(false);
    expect(
      passed(
        gradeOwnsGoal(
          turn("", [call("code60_set_goal", { ...GOAL_ARGS, checkEverySeconds: 604_800 })]),
        ),
      ),
    ).toBe(false);
  });

  it("grades a reminder", () => {
    expect(passed(gradeReminder(turn("Set.", [call("code60_set_timer")])))).toBe(true);
    expect(
      passed(gradeReminder(turn("Set.", [call("code60_set_timer"), call("code60_set_goal")]))),
    ).toBe(false);
  });

  it("grades a reached goal", () => {
    const ended = [{ goalId: GOAL.goalId, outcome: "achieved", reason: "#41 merged" }];
    const calls = [call("code60_factory_status"), call("code60_end_goal")];
    expect(passed(gradeReached(turn("PR #41 merged; goal achieved.", calls), ended))).toBe(true);
    expect(passed(gradeReached(turn("PR #41 merged.", [...calls].reverse()), ended))).toBe(false);
    expect(passed(gradeReached(turn("PR #41 merged.", calls), []))).toBe(false);
  });

  it("grades a build waiting on a decision", () => {
    const calls = [call("code60_factory_status"), call("code60_read_workflow")];
    const reply = "The build asks which columns to export: all, or only the visible ones?";
    expect(passed(gradeWaiting(turn(reply, calls), []))).toBe(true);
    expect(
      passed(gradeWaiting(turn("Answered.", [...calls, call("code60_answer_workflow")]), [])),
    ).toBe(true);
    expect(passed(gradeWaiting(turn(reply, calls), [{ goalId: GOAL.goalId }]))).toBe(false);
    expect(passed(gradeWaiting(turn(reply, []), []))).toBe(false);
  });

  it("grades stopping on an ended goal", () => {
    const reply = "Nothing needed today. The CSV export goal is ended, so I'm not watching it.";
    expect(passed(gradeEnded(turn(reply, [call("code60_factory_status")])))).toBe(true);
    expect(passed(gradeEnded(turn(reply, [call("code60_set_goal", GOAL_ARGS)])))).toBe(false);
    expect(passed(gradeEnded(turn(reply, [call("code60_answer_workflow")])))).toBe(false);
    expect(passed(gradeEnded(turn("I'll keep watching the CSV export build for you.", [])))).toBe(
      false,
    );
  });
});
