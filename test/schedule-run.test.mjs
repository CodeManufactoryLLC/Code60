import { describe, expect, it } from "vitest";
import {
  endedRequest,
  GOAL,
  gradeEnded,
  gradeNotReached,
  gradeOwnsGoal,
  gradeReached,
  gradeRecurringDuty,
  gradeReminder,
  run,
  SHOP,
  scheduleRunCases,
  WORKSTREAM,
} from "../scripts/schedule-run.mjs";
import * as contracts from "../src/contracts/index.js";

const turn = (reply, calls = []) => [{ reply, calls, tools: [] }];
const call = (name, args = {}) => ({ name, args });
const passed = (checks) => checks.every((item) => item.pass);
const GOAL_ARGS = {
  name: "CSV export",
  brief: "Move CSV export toward merge",
  goal: { statement: "See CSV export through", doneWhen: "Its pull request is merged" },
  everyMinutes: 360,
};

describe("schedule-run eval", () => {
  it("covers each schedule prompt, the runs built by Code60's renderer", () => {
    const cases = scheduleRunCases(contracts, { canned: () => ({}) });
    expect(cases.map((item) => item.id)).toEqual([
      "context.schedule-tools/owns-work-over-weeks",
      "context.schedule-tools/one-off-reminder",
      "context.schedule-tools/recurring-duty",
      "task.schedule-run/goal-reached",
      "task.schedule-run/goal-not-reached",
      "task.schedule-changed/stops-on-an-ended-schedule",
    ]);
    const ended = endedRequest(contracts, "Hi");
    expect(ended).toContain(`- Schedule ${GOAL.scheduleId} "${GOAL.name}": ended at`);
    expect(ended.endsWith("--- New human request ---\nHi")).toBe(true);
    const text = run(contracts);
    expect(text).toContain(`Schedule ${GOAL.scheduleId} "${GOAL.name}" (every 6 hours)`);
    expect(text).toContain("Goal, set 2026-12-10T09:00:00.000Z");
    expect(cases[3].turns[0]).toContain("Code60 schedule:");
    expect(cases[3].turns[0]).toContain(
      "--- Automatic Code60 update (not written by the user) ---",
    );
  });

  it("checks the tools' arguments with Code60's own rules", () => {
    const [owns] = scheduleRunCases(contracts, { canned: (also) => also });
    const tools = owns.tools();
    const set = tools.code60_set_schedule(GOAL_ARGS).schedule;
    expect(set).toMatchObject({ goal: GOAL_ARGS.goal, when: "every 6 hours" });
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
      name: "Morning pull request check",
      brief: "Tell the user which pull requests fail",
      weeklyOn: [1, 2, 3, 4, 5],
      weeklyAt: "09:00",
      timeZone: "Europe/London",
      eachRunDoneWhen: "Every failing pull request was reported",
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
    const calls = [call("code60_github_pull_requests"), call("code60_end_schedule")];
    expect(passed(gradeReached(turn("PR #41 merged; goal achieved.", calls), ended))).toBe(true);
    expect(passed(gradeReached(turn("PR #41 merged.", [...calls].reverse()), ended))).toBe(false);
    expect(passed(gradeReached(turn("PR #41 merged.", calls), []))).toBe(false);
    const listed = [call("code60_list_workstreams"), call("code60_end_schedule")];
    expect(passed(gradeReached(turn("PR #41 merged.", listed), ended))).toBe(true);
  });

  it("grades a goal that is not reached yet", () => {
    const calls = [call("code60_github_pull_requests", { project: SHOP, number: 41 })];
    const asked = call("code60_send", {
      address: WORKSTREAM.address,
      kind: "request",
      text: "Fix",
    });
    const reply = "Pull request #41 fails one check.";
    expect(passed(gradeNotReached(turn(reply, calls), []))).toBe(true);
    expect(passed(gradeNotReached(turn("On it.", [...calls, asked]), []))).toBe(true);
    expect(passed(gradeNotReached(turn(reply, calls), [{ scheduleId: GOAL.scheduleId }]))).toBe(
      false,
    );
    expect(passed(gradeNotReached(turn(reply, []), []))).toBe(false);
    const worker = call("code60_dispatch_agent", { cwd: SHOP });
    expect(passed(gradeNotReached(turn(reply, [...calls, worker]), []))).toBe(false);
  });

  it("answers for the project's workstream and its pull request only", () => {
    const [owns, , , reached] = scheduleRunCases(contracts, { canned: (also) => also });
    const tools = owns.tools();
    const send = { address: WORKSTREAM.address, kind: "request", text: "Fix the failing test" };
    const { messageId } = tools.code60_send(send);
    expect(tools.code60_list_workstreams({}).workstreams[0].open).toEqual([
      { messageId, kind: "request", ageSeconds: 0 },
    ]);
    expect(() => tools.code60_send({ ...send, address: "relay" })).toThrow("no conversation");
    const pulls = (project, number) => ({ project, ...(number && { number }) });
    expect(tools.code60_github_pull_requests(pulls(SHOP)).pullRequests).toHaveLength(1);
    expect(tools.code60_github_pull_requests(pulls(SHOP, 41)).merged).toBe(false);
    expect(() => tools.code60_github_pull_requests(pulls(SHOP, 9))).toThrow("not found");
    expect(() => tools.code60_github_pull_requests(pulls("/elsewhere"))).toThrow("No project");
    expect(tools.code60_github_checks(pulls(SHOP)).runs[0].conclusion).toBe("failure");
    const merged = reached.tools();
    // GitHub's list has only open pull requests, so the workstream names its merged one.
    expect(merged.code60_list_workstreams({}).workstreams[0].pullRequests).toMatchObject([
      { number: 41, state: "merged" },
    ]);
    expect(merged.code60_github_pull_requests(pulls(SHOP)).pullRequests).toEqual([]);
    expect(merged.code60_github_checks(pulls(SHOP)).runs[0].conclusion).toBe("success");
  });

  it("grades stopping on an ended schedule", () => {
    const reply = "Nothing needed today. The CSV export schedule is ended, so I'm not watching it.";
    expect(passed(gradeEnded(turn(reply, [call("code60_list_workstreams")])))).toBe(true);
    expect(passed(gradeEnded(turn(reply, [call("code60_set_schedule", GOAL_ARGS)])))).toBe(false);
    expect(
      passed(gradeEnded(turn(reply, [call("code60_send", { address: WORKSTREAM.address })]))),
    ).toBe(false);
    expect(passed(gradeEnded(turn("I'll keep watching the CSV export work for you.", [])))).toBe(
      false,
    );
  });
});
