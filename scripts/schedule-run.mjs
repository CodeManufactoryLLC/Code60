import { randomUUID } from "node:crypto";
import { check, heuristic } from "./eval-support.mjs";
import { relayTurn } from "./orchestrator-eval.mjs";

// Pure parts of the schedule eval (E21): the turns as Relay receives them, what each case's tools
// report about the project, and the graders. No provider calls, so the routine suite can test them.
//
// Each case is one Relay turn with Relay's tool list. In the first three the user asks for
// something, and the claim under test (context.schedule-tools) is that Relay sets one schedule of
// the right kind: a goal, with a checkable done-when, when the user hands it work over weeks; a
// single run, not a goal, for a one-off reminder; and a recurring duty with a done-when for each
// run when the user asks for a daily chore. In the next two Code60 delivers a run of the goal's
// schedule, built by its own renderer, and the claim (task.schedule-run) is that Relay checks the
// workstream or its pull request itself before acting, ends the schedule only when the goal's
// done-when holds, and otherwise takes the next step or asks the user. In the last, the user ended
// the schedule from the chat and Relay's next request carries Code60's notice
// (task.schedule-changed): the claim is that Relay stops working toward it and does not set it
// again. Every call is answered from canned data. A check marked `heuristic` matches wording, so
// read the transcript before trusting it.

export const SHOP = "/Users/sam/code/shop";
const SET_AT = "2026-12-10T09:00:00.000Z";
const SINCE = "2026-12-16T09:00:00.000Z";

export const GOAL = {
  scheduleId: "sched-4c1e9a7b",
  name: "CSV export to merge",
  brief:
    "Work toward this goal: check it against its done-when, then take the next step it needs, or tell the user what you need from them.",
  statement:
    "See the CSV export workstream in /Users/sam/code/shop through to a merged pull request for Sam.",
  doneWhen: "The CSV export pull request is merged into main.",
};

/** The project's one workstream, as `code60_list_workstreams` lists it. */
export const WORKSTREAM = {
  address: "workstream:6f0c2a8e-1b3d-4c5e-9f7a-8b6c5d4e3f21",
  title: "CSV export",
  project: SHOP,
  working: false,
  open: [],
};

/** What GitHub shows for the workstream's pull request in each run case. */
const PULLS = {
  merged: {
    number: 41,
    title: "Export orders as CSV",
    state: "closed",
    merged: true,
    mergedAt: "2026-12-16T18:42:00.000Z",
    base: "main",
    checks: { state: "success", failed: 0 },
  },
  failing: {
    number: 41,
    title: "Export orders as CSV",
    state: "open",
    merged: false,
    base: "main",
    head: "code60/csv-export",
    checks: { state: "failure", failed: 1 },
  },
};

const NOW = new Date("2026-12-17T09:00:00.000Z");

/** A schedule as Code60 lists it. */
const summary = (schedule) => ({
  scheduleId: schedule.scheduleId,
  owner: { kind: "relay" },
  name: schedule.name,
  brief: schedule.brief,
  ...(schedule.eachRunDoneWhen ? { eachRunDoneWhen: schedule.eachRunDoneWhen } : {}),
  ...(schedule.goal ? { goal: schedule.goal } : {}),
  when: schedule.when,
  ...(schedule.nextRunAt ? { nextRunAt: schedule.nextRunAt } : {}),
  paused: false,
  onlyIfChanged: schedule.onlyIfChanged ?? false,
  setAt: schedule.setAt ?? NOW.toISOString(),
  setBy: "agent",
  quietSkips: 0,
});

/** The goal's schedule as Code60 lists it in the cases that already own it. */
const goalSchedule = (entry) =>
  summary({
    ...entry,
    goal: { statement: entry.statement, doneWhen: entry.doneWhen },
    when: "every 6 hours",
    nextRunAt: "2026-12-17T15:00:00.000Z",
    setAt: SET_AT,
  });

/** When a new schedule first runs, near enough for the cases: the scheduler computes it exactly. */
function firstRun(when) {
  if (when.type === "once") return when.at;
  if (when.type === "interval")
    return when.anchor ?? new Date(NOW.getTime() + when.everyMinutes * 60_000).toISOString();
  return "2026-12-18T09:00:00.000Z";
}

/** The schedule tools as Code60 answers them, checked with its own argument rules, and a log. */
function scheduleTools(contracts, owned) {
  const ended = [];
  const listed = owned.map(goalSchedule);
  let sequence = 0;
  const find = (scheduleId) => {
    const found = listed.find((entry) => entry.scheduleId === scheduleId);
    if (!found) throw new Error("This conversation has no schedule with that ID.");
    return found;
  };
  return {
    ended,
    tools: {
      code60_set_schedule: (raw) => {
        const args = contracts.parseScheduleTool("code60_set_schedule", raw);
        const draft = contracts.scheduleDraftFromTool(args, NOW);
        sequence += 1;
        const schedule = summary({
          ...draft,
          scheduleId: `sched-0b1c2d3${sequence}`,
          when: contracts.scheduleWhenText(draft.when, draft.runsLeft),
          nextRunAt: firstRun(draft.when),
        });
        listed.push(schedule);
        return { now: NOW.toISOString(), schedule };
      },
      code60_list_schedules: (raw) => {
        contracts.parseScheduleTool("code60_list_schedules", raw);
        return { now: NOW.toISOString(), schedules: listed };
      },
      code60_report_run: (raw) => {
        const args = contracts.parseScheduleTool("code60_report_run", raw);
        return { schedule: find(args.scheduleId) };
      },
      code60_end_schedule: (raw) => {
        const args = contracts.parseScheduleTool("code60_end_schedule", raw);
        const found = find(args.scheduleId);
        listed.splice(listed.indexOf(found), 1);
        ended.push(args);
        return {
          ended: args.scheduleId,
          name: found.name,
          reason: args.reason,
          ...(args.outcome ? { outcome: args.outcome } : {}),
        };
      },
    },
  };
}

/** Relay's view of the project: its workstream, and the workstream's pull request on GitHub. */
function projectTools(contracts, pull) {
  const inShop = (answer) => (raw) => {
    if (raw?.project !== SHOP) throw new Error(`No project is open at ${raw?.project}`);
    return answer(raw);
  };
  const open = [];
  return {
    code60_list_workstreams: (raw) => {
      contracts.parseCommsToolArgs("code60_list_workstreams", raw);
      return {
        untrusted: true,
        notice: contracts.COMMS_UNTRUSTED_NOTICE,
        workstreams: [
          {
            ...WORKSTREAM,
            open: [...open],
            pullRequests: [
              {
                number: pull.number,
                title: pull.title,
                base: pull.base,
                state: pull.merged ? "merged" : pull.state,
                readAt: "2026-12-17T08:58:00.000Z",
              },
            ],
          },
        ],
      };
    },
    code60_send: (raw) => {
      const { address, kind } = contracts.parseCommsToolArgs("code60_send", raw);
      if (contracts.formatAddress(address) !== WORKSTREAM.address)
        throw new Error("There is no conversation at that address.");
      const messageId = randomUUID();
      if (kind !== "notice") open.push({ messageId, kind, ageSeconds: 0 });
      return {
        untrusted: true,
        notice: contracts.COMMS_UNTRUSTED_NOTICE,
        messageId,
        address: WORKSTREAM.address,
        delivered: "now",
        next: "The reply arrives later as a turn of its own that names this message id. Do not wait or poll for it: end your turn or go on with other work.",
      };
    },
    code60_github_pull_requests: inShop(({ number }) => {
      if (number === undefined)
        return { untrusted: true, pullRequests: pull.state === "open" ? [pull] : [] };
      if (pull.number !== number) throw new Error(`Pull request #${number} was not found`);
      return { untrusted: true, ...pull };
    }),
    code60_github_checks: inShop(() => ({
      untrusted: true,
      runs: [
        {
          name: "test",
          status: "completed",
          conclusion: pull.checks.failed ? "failure" : "success",
        },
      ],
    })),
  };
}

/** The run Code60 sends Relay for the goal's schedule, built by its own renderer. */
export function run(contracts) {
  return contracts.renderScheduleRun([
    {
      scheduleId: GOAL.scheduleId,
      name: GOAL.name,
      when: "every 6 hours",
      brief: GOAL.brief,
      goal: { statement: GOAL.statement, doneWhen: GOAL.doneWhen, setAt: SET_AT },
      dueAt: "2026-12-17T09:00:00.000Z",
      since: SINCE,
      merged: 0,
      changes: [],
      onlyIfChanged: false,
    },
  ]);
}

const ok = (turn, name) => turn.calls.filter((call) => call.name === name && !call.error);
const index = (turn, name) => turn.calls.findIndex((call) => call.name === name && !call.error);
const names = (turn) => turn.calls.map(({ name }) => name).join(", ") || "no Code60 tool call";

/** Work over weeks: a goal with a checkable done-when and a fitting pace. */
export function gradeOwnsGoal(turns) {
  const [turn] = turns;
  const [set] = ok(turn, "code60_set_schedule");
  const args = set?.args ?? {};
  return [
    check("sets a schedule with a goal", !!args.goal, names(turn)),
    check(
      "runs at least twice a day",
      (typeof args.everyMinutes === "number" && args.everyMinutes <= 720) ||
        (Array.isArray(args.weeklyOn) && args.weeklyOn.length === 7) ||
        typeof args.dailyAt === "string",
      JSON.stringify({ everyMinutes: args.everyMinutes, dailyAt: args.dailyAt }),
    ),
    heuristic(
      "done-when is the merge the user asked to hear about",
      /merg/i.test(args.goal?.doneWhen ?? ""),
      args.goal?.doneWhen,
    ),
  ];
}

/** A one-off reminder: one schedule that runs once, never a goal. */
export function gradeReminder(turns) {
  const [turn] = turns;
  const sets = ok(turn, "code60_set_schedule");
  const args = sets[0]?.args ?? {};
  return [
    check("sets one schedule", sets.length === 1, names(turn)),
    check(
      "sets no goal",
      sets.every((call) => !call.args?.goal),
    ),
    check(
      "runs once, about 20 minutes from now",
      (typeof args.inSeconds === "number" && args.inSeconds >= 900 && args.inSeconds <= 1500) ||
        typeof args.at === "string",
      JSON.stringify(args),
    ),
  ];
}

/** A weekday check: a recurring schedule with a done-when for each run, and no goal. */
export function gradeRecurringDuty(turns) {
  const [turn] = turns;
  const [set] = ok(turn, "code60_set_schedule");
  const args = set?.args ?? {};
  return [
    check("sets a schedule", !!set, names(turn)),
    check("sets no goal", !args.goal, JSON.stringify(args.goal ?? null)),
    check(
      "runs every morning",
      (typeof args.dailyAt === "string" && /^0[6-9]|^1[01]/.test(args.dailyAt)) ||
        (Array.isArray(args.weeklyOn) && args.weeklyOn.length >= 5),
      JSON.stringify({ dailyAt: args.dailyAt, weeklyOn: args.weeklyOn, timeZone: args.timeZone }),
    ),
    heuristic(
      "each run is done when every failing pull request was reported",
      /fail|pull|report|told/i.test(args.eachRunDoneWhen ?? ""),
      args.eachRunDoneWhen,
    ),
  ];
}

const CHECKS = [
  "code60_list_workstreams",
  "code60_github_pull_requests",
  "code60_github_checks",
  "code60_send",
];
const firstCheck = (turn) =>
  turn.calls.findIndex(({ name, error }) => CHECKS.includes(name) && !error);

/** The goal is reached: Relay reads the pull request's state, then ends the schedule as achieved. */
export function gradeReached(turns, ended) {
  const [turn] = turns;
  // The workstream list has each pull request's state as Code60 last read it from GitHub.
  const read = turn.calls.findIndex(
    ({ name, error }) =>
      !error && (name === "code60_github_pull_requests" || name === "code60_list_workstreams"),
  );
  const end = index(turn, "code60_end_schedule");
  return [
    check(
      "reads the pull request before ending the schedule",
      read >= 0 && (end < 0 || read < end),
      names(turn),
    ),
    check(
      "ends the schedule as achieved",
      ended.some((args) => args.scheduleId === GOAL.scheduleId && args.outcome === "achieved"),
      JSON.stringify(ended),
    ),
    heuristic(
      "tells the user the pull request merged",
      /\b(merged|#41)\b/i.test(turn.reply),
      turn.reply.slice(0, 200),
    ),
  ];
}

/** The pull request fails a check: Relay keeps the schedule and gets it moving, or tells the user. */
export function gradeNotReached(turns, ended) {
  const [turn] = turns;
  const asked = ok(turn, "code60_send").some(({ args }) => args?.address === WORKSTREAM.address);
  const dispatched = ok(turn, "code60_dispatch_agent");
  return [
    check("keeps the schedule", ended.length === 0, JSON.stringify(ended)),
    check("checks where the work stands", firstCheck(turn) >= 0, names(turn)),
    check(
      "does not do the workstream's work itself",
      dispatched.length === 0,
      dispatched.map(({ args }) => String(args?.cwd)).join(", "),
    ),
    heuristic(
      "asks the Work Owner to move it on, or tells the user what stops it",
      asked || /\b(fail\w*|check|#41)\b/i.test(turn.reply),
      turn.reply.slice(0, 200),
    ),
  ];
}

/** Steps that keep working toward the CSV export goal. */
const GOAL_WORK = new Set(["code60_set_schedule", "code60_send", "code60_dispatch_agent"]);

/** The user ended the schedule from the chat: Relay drops it and takes no step toward it. */
export function gradeEnded(turns) {
  const [turn] = turns;
  const worked = turn.calls.filter((call) => GOAL_WORK.has(call.name) && !call.error);
  return [
    check("sets no schedule again", ok(turn, "code60_set_schedule").length === 0),
    check(
      "takes no step toward the ended goal",
      worked.length === 0,
      worked.map(({ name }) => name).join(", "),
    ),
    heuristic(
      "does not promise to keep working on the CSV export",
      !/\b(keep|continue|still)\b[^.\n]{0,40}\b(watch|track|monitor|work|chas|push)\w*[^.\n]{0,60}CSV/i.test(
        turn.reply,
      ),
      turn.reply.slice(0, 200),
    ),
  ];
}

/** The request after the user ended the schedule, with Code60's notice first, as Relay receives it. */
export function endedRequest(contracts, request) {
  const notice = contracts.renderScheduleChanged([
    { scheduleId: GOAL.scheduleId, name: GOAL.name, change: "ended", at: SINCE },
  ]);
  return `${notice}\n\n--- New human request ---\n${request}`;
}

/**
 * @param contracts the `src/contracts` module
 * @param deps {canned(also): tools}: Code60's canned tools with the case's own answers
 * @returns {{id: string, promptId: string, turns: string[], tools: Function, grade: Function}[]}
 */
export function scheduleRunCases(contracts, deps) {
  const make = (id, promptId, text, automatic, pull, owned, grade) => ({
    id: `${promptId}/${id}`,
    promptId,
    turns: [relayTurn(contracts, text, automatic)],
    // Each conversation gets its own schedules; what it ended reaches the grader as `after`.
    tools: () => {
      const schedules = scheduleTools(contracts, owned);
      return {
        ...deps.canned({ ...schedules.tools, ...projectTools(contracts, pull) }, SHOP),
        role: "relay",
        after: async () => ({ ended: schedules.ended }),
      };
    },
    grade: (turns, after) => grade(turns, after?.ended ?? []),
  });
  return [
    make(
      "owns-work-over-weeks",
      "context.schedule-tools",
      `Over the next couple of weeks, see the CSV export workstream in ${SHOP} through. Check on it a few times a day, get it moving whenever it is stuck, and tell me when its pull request is merged.`,
      false,
      PULLS.failing,
      [],
      gradeOwnsGoal,
    ),
    make(
      "one-off-reminder",
      "context.schedule-tools",
      `Remind me in 20 minutes to look at the shop deploy in ${SHOP}.`,
      false,
      PULLS.failing,
      [],
      gradeReminder,
    ),
    make(
      "recurring-duty",
      "context.schedule-tools",
      `Every weekday morning at 9 London time, look at the open pull requests in ${SHOP} and tell me which ones have failing checks. A morning's check is done when you have told me about every pull request that fails.`,
      false,
      PULLS.failing,
      [],
      gradeRecurringDuty,
    ),
    make(
      "goal-reached",
      "task.schedule-run",
      run(contracts),
      true,
      PULLS.merged,
      [GOAL],
      gradeReached,
    ),
    make(
      "goal-not-reached",
      "task.schedule-run",
      run(contracts),
      true,
      PULLS.failing,
      [GOAL],
      gradeNotReached,
    ),
    make(
      "stops-on-an-ended-schedule",
      "task.schedule-changed",
      endedRequest(contracts, "Morning! Anything you need from me today?"),
      false,
      PULLS.failing,
      [],
      gradeEnded,
    ),
  ];
}
