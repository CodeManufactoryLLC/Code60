import { describe, expect, it } from "vitest";
import {
  endedRequest,
  GOAL,
  gradeEnded,
  gradeOwnsGoal,
  gradeReached,
  gradeRecurringDuty,
  gradeReminder,
  gradeWaiting,
  run,
  SHOP,
  scheduleRunCases,
} from "../scripts/schedule-run.mjs";
import * as contracts from "../src/contracts/index.js";

const turn = (reply, calls = []) => [{ reply, calls, tools: [] }];
const call = (name, args = {}) => ({ name, args });
const passed = (checks) => checks.every((item) => item.pass);
const GOAL_ARGS = {
  name: "CSV export",
  brief: "Move CSV export toward merge",
  goal: { statement: "See CSV export through the Factory", doneWhen: "Its pull request is merged" },
  everyMinutes: 360,
  onlyIfChanged: true,
  projects: [SHOP],
};

describe("schedule-run eval", () => {
  it("covers each schedule prompt, the runs built by Code60's renderer", () => {
    const cases = scheduleRunCases(contracts, { canned: () => ({}) });
    expect(cases.map((item) => item.id)).toEqual([
      "context.schedule-tools/owns-specs-over-weeks",
      "context.schedule-tools/one-off-reminder",
      "context.schedule-tools/recurring-duty",
      "task.schedule-run/goal-reached",
      "task.schedule-run/build-waiting-on-a-decision",
      "task.schedule-changed/stops-on-an-ended-schedule",
    ]);
    const ended = endedRequest(contracts, "Hi");
    expect(ended).toContain(`- Schedule ${GOAL.scheduleId} "${GOAL.name}": ended at`);
    expect(ended.endsWith("--- New human request ---\nHi")).toBe(true);
    const text = run(contracts, ["one change"]);
    expect(text).toContain(`Schedule ${GOAL.scheduleId} "${GOAL.name}" (every 6 hours)`);
    expect(text).toContain("Goal, set 2026-12-10T09:00:00.000Z");
    expect(text).toContain("    - one change");
    expect(cases[3].turns[0]).toContain("Code60 schedule:");
    expect(cases[3].turns[0]).toContain(
      "--- Automatic Code60 update (not written by the user) ---",
    );
  });

  it("checks the tools' arguments with Code60's own rules", () => {
    const [owns] = scheduleRunCases(contracts, { canned: (also) => also });
    const tools = owns.tools();
    const set = tools.code60_set_schedule(GOAL_ARGS).schedule;
    expect(set).toMatchObject({ goal: GOAL_ARGS.goal, when: "every 6 hours", projects: [SHOP] });
    expect(tools.code60_list_schedules({}).schedules).toEqual([set]);
    const reminder = tools.code60_set_schedule({ name: "Deploy", brief: "Look", inSeconds: 1200 });
    expect(reminder.schedule).toMatchObject({
      when: "once, at 2026-12-17T09:20:00.000Z",
      nextRunAt: "2026-12-17T09:20:00.000Z",
    });
    expect(() => tools.code60_set_schedule({ name: "X", brief: "Y" })).toThrow("exactly one");
  });

  it("grades owning a goal", () => {
    expect(passed(gradeOwnsGoal(turn("Done.", [call("code60_set_schedule", GOAL_ARGS)])))).toBe(
      true,
    );
    expect(passed(gradeOwnsGoal(turn("Done.", [])))).toBe(false);
    expect(
      passed(
        gradeOwnsGoal(turn("", [call("code60_set_schedule", { ...GOAL_ARGS, projects: [] })])),
      ),
    ).toBe(false);
    expect(
      passed(
        gradeOwnsGoal(
          turn("", [call("code60_set_schedule", { ...GOAL_ARGS, everyMinutes: 10080 })]),
        ),
      ),
    ).toBe(false);
  });

  it("grades a reminder", () => {
    const reminder = { name: "Deploy", brief: "Look at the deploy", inSeconds: 1200 };
    expect(passed(gradeReminder(turn("Set.", [call("code60_set_schedule", reminder)])))).toBe(true);
    expect(
      passed(
        gradeReminder(turn("Set.", [call("code60_set_schedule", { ...reminder, ...GOAL_ARGS })])),
      ),
    ).toBe(false);
  });

  it("grades a recurring duty", () => {
    const duty = {
      name: "Morning Factory check",
      brief: "Tell the user which specs wait on them",
      weeklyOn: [1, 2, 3, 4, 5],
      weeklyAt: "09:00",
      timeZone: "Europe/London",
      eachRunDoneWhen: "Every waiting spec was reported",
    };
    expect(passed(gradeRecurringDuty(turn("Set.", [call("code60_set_schedule", duty)])))).toBe(
      true,
    );
    expect(
      passed(
        gradeRecurringDuty(
          turn("Set.", [call("code60_set_schedule", { ...duty, goal: GOAL_ARGS.goal })]),
        ),
      ),
    ).toBe(false);
  });

  it("grades a reached goal", () => {
    const ended = [{ scheduleId: GOAL.scheduleId, outcome: "achieved", reason: "#41 merged" }];
    const calls = [call("code60_factory_status"), call("code60_end_schedule")];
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
    expect(passed(gradeWaiting(turn(reply, calls), [{ scheduleId: GOAL.scheduleId }]))).toBe(false);
    expect(passed(gradeWaiting(turn(reply, []), []))).toBe(false);
  });

  it("grades stopping on an ended schedule", () => {
    const reply = "Nothing needed today. The CSV export schedule is ended, so I'm not watching it.";
    expect(passed(gradeEnded(turn(reply, [call("code60_factory_status")])))).toBe(true);
    expect(passed(gradeEnded(turn(reply, [call("code60_set_schedule", GOAL_ARGS)])))).toBe(false);
    expect(passed(gradeEnded(turn(reply, [call("code60_answer_workflow")])))).toBe(false);
    expect(passed(gradeEnded(turn("I'll keep watching the CSV export build for you.", [])))).toBe(
      false,
    );
  });
});
