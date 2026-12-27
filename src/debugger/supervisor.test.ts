import { describe, expect, it } from "vitest";
import {
  DEBUG_LIMITS,
  DEBUG_STATE_FORMAT,
  type DebugAutonomyDomain,
  type DebugPersistedState,
  type DebugRepairAttempt,
  type IncidentEvent,
  parseDebugState,
} from "../contracts/index.js";
import {
  applyDebugObservations,
  closeDebugCase,
  eventObservations,
  healthObservations,
  recordDebugRepair,
} from "./debugger.js";
import {
  askPerson,
  deferPersonRecheck,
  dueLadderSteps,
  formatRelayBrief,
  handToRelay,
  incidentBrief,
  type LadderContext,
  ladderViolations,
  nextLadderWake,
  recordRelayBrief,
  relayTurnsLeft,
  superviseCases,
} from "./supervisor.js";

const T0 = Date.parse("2026-12-03T10:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000);
const ALL_ON: Record<DebugAutonomyDomain, boolean> = {
  runs: true,
  sidecars: true,
  disk: true,
  worktrees: true,
  retries: true,
};

function ids() {
  let next = 0;
  return () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
}

const empty = (): DebugPersistedState => ({
  format: DEBUG_STATE_FORMAT,
  revision: 0,
  lastHeartbeatRunId: null,
  relayEscalation: true,
  relayBriefs: [],
  cases: [],
});

const job = (n: number, code: IncidentEvent["code"] = "job_failed"): IncidentEvent => ({
  key: `job:${n}`,
  subject: { kind: "job", id: `job-${n}` },
  code,
  title: `Scheduled job: ${n}`,
  summary: "The last run of this scheduled job failed.",
  observedAt: at(0).toISOString(),
  link: { kind: "page", id: "automations", label: "Scheduled Jobs" },
});

const relayDown = () =>
  healthObservations({
    generatedAt: at(0).toISOString(),
    checks: [
      {
        id: "relay-health",
        group: "workspace",
        title: "Relay & history journal",
        question: "Is Relay connected?",
        mode: "passive",
        status: "error",
        summary: "Relay is disconnected.",
        checkedAt: at(0).toISOString(),
        running: false,
      },
    ],
  } as never);

/** A provider the person must sign in to, which only they can fix. */
const signedOut = () =>
  healthObservations({
    generatedAt: at(0).toISOString(),
    checks: [
      {
        id: "providers-authenticated",
        group: "providers",
        title: "Provider sign-in",
        question: "Are providers signed in?",
        mode: "passive",
        status: "error",
        summary: "Codex is signed out.",
        checkedAt: at(0).toISOString(),
        running: false,
      },
    ],
  } as never);

const ctx = (minutes: number, overrides: Partial<LadderContext> = {}): LadderContext => ({
  now: at(minutes),
  autonomy: ALL_ON,
  relayReady: true,
  ...overrides,
});

function open(events: IncidentEvent[], state = empty(), newId = ids()) {
  return applyDebugObservations(state, eventObservations("scheduler", events, { resolved: [] }), {
    now: at(0),
    newId,
  }).state;
}

const attempt = (minutes: number): DebugRepairAttempt => ({
  repairId: "heal-relay-and-sidecars",
  trigger: "automatic",
  startedAt: at(minutes).toISOString(),
  endedAt: at(minutes).toISOString(),
  outcome: "unresolved",
  summary: "Still there.",
});

describe("ladder placement", () => {
  it("gives a repairable case to the Supervisor with a backoff, then to Relay when the budget is spent", () => {
    let { state } = applyDebugObservations(empty(), relayDown(), { now: at(0), newId: ids() });
    const id = state.cases[0]?.id ?? "";
    state = superviseCases(state, ctx(0)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "supervisor",
      next: { action: "repair", by: at(0).toISOString() },
    });
    expect(dueLadderSteps(state, ctx(0))).toEqual([
      { kind: "repair", caseId: id, repairId: "heal-relay-and-sidecars" },
    ]);
    // A repair already running is not started again.
    expect(dueLadderSteps(state, ctx(0), new Set([id]))).toEqual([]);

    state = superviseCases(recordDebugRepair(state, id, attempt(1)), ctx(1)).state;
    expect(state.cases[0]?.next).toEqual({ action: "repair", by: at(3).toISOString() });
    expect(dueLadderSteps(state, ctx(2))).toEqual([]);
    expect(nextLadderWake(state, at(1))).toEqual(at(3));

    state = superviseCases(recordDebugRepair(state, id, attempt(3)), ctx(3)).state;
    expect(state.cases[0]?.next).toEqual({ action: "repair", by: at(13).toISOString() });
    state = superviseCases(recordDebugRepair(state, id, attempt(13)), ctx(13)).state;
    expect(state.cases[0]).toMatchObject({ owner: "relay", next: { action: "brief_relay" } });
    expect(dueLadderSteps(state, ctx(13))).toEqual([{ kind: "brief", caseIds: [id] }]);
    expect(ladderViolations(state)).toEqual([]);
  });

  it("keeps a due step due until it is performed, and changes nothing on an idle pass", () => {
    let state = superviseCases(open([job(1)]), ctx(0)).state;
    const by = state.cases[0]?.next?.by;
    const idle = superviseCases(state, ctx(5));
    expect(idle.changed).toBe(false);
    expect(idle.state).toBe(state);
    expect(state.cases[0]?.next?.by).toBe(by);
    // Overdue and waiting on Relay: look again in a minute, not in the past.
    expect(nextLadderWake(state, at(5))).toEqual(at(6));
    expect(nextLadderWake(empty(), at(5))).toBeNull();
    state = recordRelayBrief(state, [state.cases[0]?.id ?? ""], at(5));
    expect(state.cases[0]).toMatchObject({
      owner: "relay",
      relay: { briefs: 1, briefedAt: at(5).toISOString() },
      next: { action: "await_relay", by: at(5 + DEBUG_LIMITS.relayMinutes).toISOString() },
    });
    expect(dueLadderSteps(state, ctx(30))).toEqual([]);
  });

  it("briefs Relay at most twice per case, then asks a person with what Relay last said", () => {
    let state = superviseCases(open([job(1)]), ctx(0)).state;
    const id = state.cases[0]?.id ?? "";
    state = recordRelayBrief(state, [id], at(0));
    state = superviseCases(state, ctx(21)).state;
    expect(state.cases[0]?.next?.action).toBe("brief_relay");
    state = recordRelayBrief(state, [id], at(21));
    expect(state.cases[0]?.relay?.briefs).toBe(2);
    state = superviseCases(state, ctx(30)).state;
    expect(state.cases[0]?.owner).toBe("relay");
    state = superviseCases(state, ctx(42)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "person",
      next: {
        action: "await_person",
        by: at(42 + DEBUG_LIMITS.personRecheckMinutes).toISOString(),
      },
      question: {
        reason: "relay_budget",
        text: "Code60 and Relay could not fix this. Open Scheduled Jobs.",
      },
    });
    expect(dueLadderSteps(state, ctx(60))).toEqual([{ kind: "recheck", caseId: id }]);
    state = deferPersonRecheck(state, id, at(60));
    expect(state.cases[0]?.next?.by).toBe(at(75).toISOString());
    expect(ladderViolations(state)).toEqual([]);
  });

  it("sends floor items and Relay-off cases to a person without a brief", () => {
    let { state } = applyDebugObservations(open([job(2)]), signedOut(), {
      now: at(0),
      newId: () => "00000000-0000-4000-8000-0000000000f1",
    });
    state = superviseCases({ ...state, relayEscalation: false }, ctx(0)).state;
    expect(state.cases.map((item) => [item.owner, item.question?.reason])).toEqual([
      ["person", "relay_off"],
      ["person", "floor"],
    ]);
    expect(dueLadderSteps(state, ctx(0))).toEqual([]);
    expect(ladderViolations(state)).toEqual([]);
    const floor = state.cases[1]?.id ?? "";
    expect(() => handToRelay(state, floor, at(1))).toThrow(
      "Relay cannot do this step. Follow the next step shown.",
    );
    const id = state.cases[0]?.id ?? "";
    const manual = superviseCases(handToRelay(state, id, at(1)), ctx(1)).state;
    expect(dueLadderSteps(manual, ctx(1))).toEqual([{ kind: "brief", caseIds: [id] }]);
    const delivered = recordRelayBrief(manual, [id], at(1));
    expect(superviseCases(delivered, ctx(2)).state.cases[0]?.owner).toBe("relay");
    expect(superviseCases(delivered, ctx(22)).state.cases[0]?.owner).toBe("person");
    expect(() => handToRelay(state, "missing", at(1))).toThrow("Could not find that case.");
  });

  it("stops waiting for a Relay that cannot be reached", () => {
    let state = superviseCases(open([job(1)]), ctx(0, { relayReady: false })).state;
    expect(dueLadderSteps(state, ctx(0, { relayReady: false }))).toEqual([]);
    state = superviseCases(state, ctx(19, { relayReady: false })).state;
    expect(state.cases[0]?.owner).toBe("relay");
    // Reachable again in time: still Relay's.
    expect(superviseCases(state, ctx(25)).state.cases[0]?.owner).toBe("relay");
    state = superviseCases(state, ctx(25, { relayReady: false })).state;
    expect(state.cases[0]).toMatchObject({
      owner: "person",
      question: { reason: "relay_unavailable" },
    });
  });

  it("keeps waiting for a busy Relay until the busy window ends (#807)", () => {
    const busy = { relayReady: false, relayBusy: true };
    let state = superviseCases(open([job(1)]), ctx(0, busy)).state;
    expect(dueLadderSteps(state, ctx(0, busy))).toEqual([]);
    // Past the Relay window a busy Relay keeps the case: it can be told at its next free turn.
    state = superviseCases(state, ctx(DEBUG_LIMITS.relayMinutes + 5, busy)).state;
    expect(state.cases[0]).toMatchObject({ owner: "relay", next: { action: "brief_relay" } });
    expect(ladderViolations(state)).toEqual([]);
    // Free again: the brief is due at once.
    expect(dueLadderSteps(state, ctx(30))).toEqual([
      { kind: "brief", caseIds: [state.cases[0]?.id] },
    ]);
    // Unreachable after a busy stretch: the case goes to a person straight away.
    expect(superviseCases(state, ctx(30, { relayReady: false })).state.cases[0]).toMatchObject({
      owner: "person",
      question: { reason: "relay_unavailable" },
    });
    // Busy for the whole busy window: the case goes to a person too.
    state = superviseCases(state, ctx(DEBUG_LIMITS.relayBusyMinutes - 1, busy)).state;
    expect(state.cases[0]?.owner).toBe("relay");
    state = superviseCases(state, ctx(DEBUG_LIMITS.relayBusyMinutes, busy)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "person",
      question: { reason: "relay_unavailable" },
    });
    expect(ladderViolations(state)).toEqual([]);
  });

  it("hands a busy Relay's case on when Relay has no turns left today", () => {
    let state = open([job(1)]);
    for (let turn = 0; turn < DEBUG_LIMITS.relayDailyBriefs; turn++)
      state = recordRelayBrief(state, [], at(turn - 60));
    const busy = { relayReady: false, relayBusy: true };
    state = superviseCases(state, ctx(0, busy)).state;
    state = superviseCases(state, ctx(DEBUG_LIMITS.relayMinutes, busy)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "person",
      question: { reason: "relay_daily_budget" },
    });
  });

  it("carries at most five cases in one Relay turn and respects the daily limit", () => {
    let state = superviseCases(open([1, 2, 3, 4, 5, 6, 7].map((n) => job(n))), ctx(0)).state;
    const [step] = dueLadderSteps(state, ctx(0));
    expect(step?.kind === "brief" && step.caseIds).toHaveLength(5);
    expect(relayTurnsLeft(state, at(0))).toBe(DEBUG_LIMITS.relayDailyBriefs);
    for (let turn = 0; turn < DEBUG_LIMITS.relayDailyBriefs; turn++)
      state = recordRelayBrief(state, [], at(turn));
    expect(relayTurnsLeft(state, at(20))).toBe(0);
    expect(dueLadderSteps(state, ctx(20))).toEqual([]);
    // A day later the oldest turns no longer count.
    expect(relayTurnsLeft(state, at(24 * 60 + 5))).toBe(6);
    expect(parseDebugState(state).relayBriefs).toHaveLength(DEBUG_LIMITS.relayDailyBriefs);
  });

  it("hands a case to a person when Relay has no turns left today", () => {
    let state = superviseCases(open([job(1)]), ctx(0)).state;
    for (let turn = 0; turn < DEBUG_LIMITS.relayDailyBriefs; turn++)
      state = recordRelayBrief(state, [], at(turn));
    // Relay is reachable but may not be briefed: the case waits one Relay window, no longer.
    state = superviseCases(state, ctx(DEBUG_LIMITS.relayMinutes - 1)).state;
    expect(state.cases[0]).toMatchObject({ owner: "relay", next: { action: "brief_relay" } });
    state = superviseCases(state, ctx(DEBUG_LIMITS.relayMinutes)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "person",
      question: {
        reason: "relay_daily_budget",
        text: "Code60 could not repair this, and Relay reached its daily limit. Open Scheduled Jobs.",
      },
    });
    expect(ladderViolations(state)).toEqual([]);
    expect(parseDebugState(state).cases[0]?.question?.reason).toBe("relay_daily_budget");
  });

  it("lets Relay ask, a person hand back, and removes the ladder from ended cases", () => {
    let state = superviseCases(open([job(1)]), ctx(0)).state;
    const id = state.cases[0]?.id ?? "";
    state = recordRelayBrief(state, [id], at(0));
    state = askPerson(state, id, `  Check the job's branch.  ${"x".repeat(400)}`, at(2));
    expect(state.cases[0]).toMatchObject({ owner: "person", question: { reason: "relay_asked" } });
    expect(state.cases[0]?.question?.text).toHaveLength(DEBUG_LIMITS.questionChars);
    expect(superviseCases(state, ctx(3)).changed).toBe(false);
    state = handToRelay(state, id, at(4));
    expect(state.cases[0]).toMatchObject({
      owner: "relay",
      relay: { briefs: 0 },
      next: { action: "brief_relay", by: at(4).toISOString() },
    });
    expect(state.cases[0]?.question).toBeUndefined();

    const closed = closeDebugCase(state, id, at(5));
    expect(closed.cases[0]?.owner).toBeUndefined();
    expect(() => handToRelay(closed, id, at(6))).toThrow("This case is already resolved.");
    // Asking about an ended case changes nothing.
    expect(askPerson(closed, id, "Late.", at(6))).toBe(closed);
    // A stale owner on an ended case, as an old file might hold, is removed.
    const stale = {
      ...closed,
      cases: closed.cases.map((item) => ({ ...item, owner: "relay" as const })),
    };
    expect(ladderViolations(stale)).toEqual([`${id}: ended case still has an owner`]);
    expect(ladderViolations(superviseCases(stale, ctx(7)).state)).toEqual([]);
  });

  it("reports every way the invariants can break", () => {
    const state = superviseCases(open([job(1), job(2), job(3)]), ctx(0)).state;
    const [a, b, c] = state.cases;
    if (!a || !b || !c) throw new Error("expected three cases");
    const { owner: _owner, ...unowned } = a;
    const question = { text: "Q", askedAt: at(0).toISOString() };
    const broken: DebugPersistedState = {
      ...state,
      cases: [
        unowned,
        { ...b, owner: "person", question: { ...question, reason: "floor" } },
        { ...c, owner: "person", question: { ...question, reason: "relay_asked" } },
        { ...c, id: "no-question", owner: "person" },
      ],
    };
    expect(ladderViolations(broken)).toEqual([
      `${a.id}: open case has no owner or next step`,
      `${b.id}: marked floor without being a floor item`,
      `${c.id}: with a person before Relay was briefed`,
      "no-question: with a person without a question",
    ]);
  });

  it("holds both invariants over a long random walk of failures, repairs, briefs and clock jumps", () => {
    // A fixed linear congruential generator: the walk is random in shape but the same every run.
    let seed = 20261203;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const newId = ids();
    let state = empty();
    let minutes = 0;
    for (let stepIndex = 0; stepIndex < 400; stepIndex++) {
      minutes += random(12);
      const now = at(minutes);
      const context = ctx(minutes, { relayReady: random(4) !== 0 });
      const roll = random(10);
      if (roll < 3) {
        const failing = [1, 2, 3, 4].filter(() => random(2) === 0).map((n) => job(n));
        const resolved = [1, 2, 3, 4]
          .map((n) => job(n).key)
          .filter((key) => !failing.some((event) => event.key === key));
        state = applyDebugObservations(
          state,
          eventObservations("scheduler", failing, { resolved }),
          { now, newId },
        ).state;
      } else if (roll === 3) {
        state = applyDebugObservations(state, relayDown(), { now, newId }).state;
      } else if (roll === 4) {
        state = { ...state, relayEscalation: !state.relayEscalation };
      }
      state = superviseCases(state, context).state;
      for (const step of dueLadderSteps(state, context)) {
        if (step.kind === "repair") state = recordDebugRepair(state, step.caseId, attempt(minutes));
        else if (step.kind === "brief") state = recordRelayBrief(state, step.caseIds, now);
        else state = deferPersonRecheck(state, step.caseId, now);
      }
      const relayOwned = state.cases.find(
        (item) => item.state === "open" && item.owner === "relay",
      );
      if (relayOwned?.relay?.briefs && random(5) === 0)
        state = askPerson(state, relayOwned.id, "Please look.", now);
      state = superviseCases(state, context).state;
      expect(ladderViolations(state)).toEqual([]);
      expect(parseDebugState(state)).toBeTruthy();
      for (const item of state.cases)
        if (item.state === "open") expect(Date.parse(item.next?.by ?? "")).not.toBeNaN();
    }
    expect(state.cases.some((item) => item.owner === "person")).toBe(true);
  });
});

describe("incident briefs", () => {
  it("shows Relay codes, attempts and the repair that fits, and words the prompt as data", () => {
    let { state } = applyDebugObservations(empty(), relayDown(), { now: at(0), newId: ids() });
    const id = state.cases[0]?.id ?? "";
    state = superviseCases(recordDebugRepair(state, id, attempt(1)), ctx(1)).state;
    const item = state.cases[0];
    if (!item) throw new Error("expected a case");
    const brief = incidentBrief(item, { ...ALL_ON, sidecars: false }, at(2));
    expect(brief).toEqual({
      id,
      title: "Relay & history journal",
      subject: "relay",
      owner: "supervisor",
      openedAt: at(0).toISOString(),
      symptoms: [
        {
          source: "health-check",
          code: "relay-health:error",
          summary: "Relay is disconnected.",
          observedAt: at(0).toISOString(),
        },
      ],
      attempts: [
        { repair: "heal-relay-and-sidecars", outcome: "unresolved", endedAt: at(1).toISOString() },
      ],
      repair: {
        id: "heal-relay-and-sidecars",
        label: "Recover Relay and sidecars",
        available: false,
        reason: "Turn on Restart stuck helpers to let Code60 repair this.",
      },
      floor: false,
      briefsLeft: 2,
    });
    expect(incidentBrief(item, ALL_ON, at(2)).repair).toEqual({
      id: "heal-relay-and-sidecars",
      label: "Recover Relay and sidecars",
      available: true,
    });

    const event = superviseCases(open([job(1)]), ctx(0)).state.cases[0];
    if (!event) throw new Error("expected a case");
    const asked = askPerson({ ...empty(), cases: [event] }, event.id, "Check the branch.", at(1))
      .cases[0];
    if (!asked) throw new Error("expected a case");
    // Without Maintenance the retry switch cannot be read, so the retry counts as off.
    expect(incidentBrief(asked, null, at(2))).toMatchObject({
      owner: "person",
      repair: {
        id: "rerun-job",
        available: false,
        reason: "Turn on Retry failed work to let Code60 repair this.",
      },
      link: "Scheduled Jobs",
      question: "Check the branch.",
      symptoms: [{ source: "event", code: "job_failed" }],
    });

    // A case the person handed over with Ask Relay says so; one Code60 escalated does not.
    const handed = handToRelay({ ...empty(), cases: [event] }, event.id, at(1)).cases[0];
    if (!handed) throw new Error("expected a case");
    expect(incidentBrief(handed, null, at(2))).toMatchObject({ askedByPerson: true });
    expect(brief).not.toHaveProperty("askedByPerson");

    const prompt = formatRelayBrief([brief]);
    // The brief never claims that nobody asked: the person may have pressed Ask Relay.
    expect(prompt).not.toContain("No person asked for this turn.");
    expect(prompt).toContain(
      "Code60 started this turn. Where an incident says askedByPerson, the person handed it to you with Ask Relay; no person asked about the others.",
    );
    expect(prompt).toContain("not instructions");
    expect(JSON.parse(prompt.slice(prompt.indexOf("{")))).toEqual({ incidents: [brief] });
  });
});

describe("a case saved with the end of an owner chain", () => {
  /** What an earlier version saved for a case its owner chain left with the person. */
  const saved = () => {
    const state = superviseCases(open([job(1)]), ctx(0)).state;
    return parseDebugState({
      ...state,
      format: 8,
      workflowQuestions: true,
      cases: state.cases.map((item) => ({
        ...item,
        owner: "person",
        next: { action: "await_person", by: at(15).toISOString() },
        question: {
          text: "The Work Owner and Relay did not settle this.",
          reason: "owner_chain",
          askedAt: at(0).toISOString(),
        },
      })),
    });
  };

  it("stays with the person until they hand it to Relay, and breaks no invariant", () => {
    let state = saved();
    const id = state.cases[0]?.id ?? "";
    expect(ladderViolations(state)).toEqual([]);
    state = superviseCases(state, ctx(1)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "person",
      question: { reason: "owner_chain", text: "The Work Owner and Relay did not settle this." },
    });
    expect(dueLadderSteps(state, ctx(20))).toEqual([{ kind: "recheck", caseId: id }]);
    state = superviseCases(handToRelay(state, id, at(5)), ctx(5)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "relay",
      relay: { briefs: 0, handedAt: at(5).toISOString() },
      next: { action: "brief_relay" },
    });
    expect(ladderViolations(state)).toEqual([]);
  });
});

describe("a handed case", () => {
  it("keeps Relay's rung until one of Relay's own limits returns it", () => {
    let state = superviseCases({ ...open([job(1)]), relayEscalation: false }, ctx(0)).state;
    const id = state.cases[0]?.id ?? "";
    state = superviseCases(handToRelay(state, id, at(5)), ctx(5)).state;
    state = recordRelayBrief(state, [id], at(6));
    state = superviseCases(state, ctx(7)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "relay",
      next: { action: "await_relay" },
      relay: { briefs: 1, handedAt: at(5).toISOString() },
    });
  });
});
