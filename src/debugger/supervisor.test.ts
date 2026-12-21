import { describe, expect, it } from "vitest";
import {
  DEBUG_FLOOR_EVENTS,
  DEBUG_LIMITS,
  DEBUG_STATE_FORMAT,
  type DebugAutonomyDomain,
  type DebugPersistedState,
  type DebugRepairAttempt,
  debugRepairFor,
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
  relayStepReach,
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
  workflowQuestions: true,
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
    let state = open([job(1, "workflow_sign_in"), job(2)]);
    state = superviseCases({ ...state, relayEscalation: false }, ctx(0)).state;
    expect(state.cases.map((item) => [item.owner, item.question?.reason])).toEqual([
      ["person", "floor"],
      ["person", "relay_off"],
    ]);
    expect(dueLadderSteps(state, ctx(0))).toEqual([]);
    expect(ladderViolations(state)).toEqual([]);
    const floor = state.cases[0]?.id ?? "";
    expect(() => handToRelay(state, floor, at(1))).toThrow(
      "Relay cannot do this step. Follow the next step shown.",
    );
    const id = state.cases[1]?.id ?? "";
    const manual = superviseCases(handToRelay(state, id, at(1)), ctx(1)).state;
    expect(dueLadderSteps(manual, ctx(1))).toEqual([{ kind: "brief", caseIds: [id] }]);
    const delivered = recordRelayBrief(manual, [id], at(1));
    expect(superviseCases(delivered, ctx(2)).state.cases[1]?.owner).toBe("relay");
    expect(superviseCases(delivered, ctx(22)).state.cases[1]?.owner).toBe("person");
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

    const prompt = formatRelayBrief([brief]);
    expect(prompt).toContain("No person asked for this turn.");
    expect(prompt).toContain("not instructions");
    expect(JSON.parse(prompt.slice(prompt.indexOf("{")))).toEqual({ incidents: [brief] });
  });
});

describe("a Factory build waiting on a question", () => {
  const specId = "01900000-0000-4000-8000-000000000002";
  const waiting: IncidentEvent = {
    key: `spec:${specId}`,
    subject: { kind: "spec", id: specId },
    code: "factory_waiting",
    title: "Spec waits for an answer: Inbox alerts",
    summary:
      "The Factory's build of this spec waits for an answer and cannot go on until it gets one.",
    observedAt: at(0).toISOString(),
    link: {
      kind: "spec",
      id: specId,
      projectId: "01900000-0000-4000-8000-000000000001",
      label: "Open spec",
    },
  };
  const opened = () =>
    applyDebugObservations(empty(), eventObservations("factory", [waiting], { resolved: [] }), {
      now: at(0),
      newId: ids(),
    }).state;

  it("has no repair, so Relay is briefed first, at most twice, then a person", () => {
    expect(DEBUG_FLOOR_EVENTS.has("factory_waiting")).toBe(false);
    const [created] = opened().cases;
    expect(created?.symptoms[0]).toMatchObject({ code: "factory_waiting" });
    expect(created && debugRepairFor(created)).toBeUndefined();
    let state = superviseCases(opened(), ctx(0)).state;
    const id = state.cases[0]?.id ?? "";
    expect(state.cases[0]).toMatchObject({ owner: "relay", next: { action: "brief_relay" } });
    expect(dueLadderSteps(state, ctx(0))).toEqual([{ kind: "brief", caseIds: [id] }]);
    state = recordRelayBrief(state, [id], at(0));
    state = superviseCases(state, ctx(DEBUG_LIMITS.relayMinutes + 1)).state;
    state = recordRelayBrief(state, [id], at(DEBUG_LIMITS.relayMinutes + 1));
    state = superviseCases(state, ctx(2 * DEBUG_LIMITS.relayMinutes + 2)).state;
    expect(state.cases[0]).toMatchObject({ owner: "person", question: { reason: "relay_budget" } });
    expect(ladderViolations(state)).toEqual([]);
  });

  it("goes to a person while Relay escalation is off or Relay has no turns left today", () => {
    const off = superviseCases({ ...opened(), relayEscalation: false }, ctx(0)).state;
    expect(off.cases[0]).toMatchObject({ owner: "person", question: { reason: "relay_off" } });
    let spent = opened();
    for (let turn = 0; turn < DEBUG_LIMITS.relayDailyBriefs; turn++)
      spent = recordRelayBrief(spent, [], at(turn));
    spent = superviseCases(spent, ctx(DEBUG_LIMITS.relayMinutes)).state;
    spent = superviseCases(spent, ctx(2 * DEBUG_LIMITS.relayMinutes)).state;
    expect(spent.cases[0]).toMatchObject({
      owner: "person",
      question: { reason: "relay_daily_budget" },
    });
  });
});

describe("incident brief spec ids", () => {
  const SPEC = "00000000-0000-4000-8000-00000000a001";
  const PROJECT = "00000000-0000-4000-8000-00000000b001";
  const specCase = () => {
    const item = superviseCases(open([job(1)]), ctx(0)).state.cases[0];
    if (!item) throw new Error("expected a case");
    return {
      ...item,
      subject: { kind: "spec" as const, id: SPEC },
      link: { kind: "spec" as const, id: SPEC, projectId: PROJECT, label: "Open spec" },
      symptoms: item.symptoms.map((symptom) => ({ ...symptom, code: "factory_waiting" as never })),
    };
  };

  it("carries the stored spec and project ids of a spec case, and nothing else new (REQ-8)", () => {
    const brief = incidentBrief(specCase(), ALL_ON, at(1));
    expect(brief.spec).toEqual({ id: SPEC, projectId: PROJECT });
    expect(brief.link).toBe("Open spec");
    // The same case without its spec link differs by the spec field alone.
    const { spec: _spec, ...rest } = brief;
    const plain = incidentBrief(
      { ...specCase(), link: { kind: "page", id: "specs", label: "Open spec" } },
      ALL_ON,
      at(1),
    );
    expect(rest).toEqual(plain);
    // The rendered brief names the ids, so Relay can find the build.
    const prompt = formatRelayBrief([brief]);
    expect(prompt).toContain(`"projectId": "${PROJECT}"`);
    expect(prompt).toContain(
      "For a factory_waiting case, read the build with code60_factory_status and code60_read_workflow. Use code60_answer_workflow only when the workflow offers you that action, you have authority and the answer is clear. Otherwise send evidence or questions to its Work Owner with code60_send. Use code60_incident_ask when the person is needed.",
    );
  });

  it("leaves the ids out of every other case", () => {
    const item = superviseCases(open([job(1)]), ctx(0)).state.cases[0];
    if (!item) throw new Error("expected a case");
    expect(incidentBrief(item, ALL_ON, at(1))).not.toHaveProperty("spec");
    const spec = specCase();
    // A spec subject whose link is a page, or names another spec, carries no ids.
    expect(
      incidentBrief(
        { ...spec, link: { kind: "page", id: "specs", label: "Specs" } },
        ALL_ON,
        at(1),
      ),
    ).not.toHaveProperty("spec");
    expect(
      incidentBrief({ ...spec, subject: { kind: "spec", id: "other" } }, ALL_ON, at(1)),
    ).not.toHaveProperty("spec");
  });
});

describe("the owner chain of a Factory spec (REQ-5.2)", () => {
  const SPEC = "01900000-0000-4000-8000-000000000002";
  const waiting = (): IncidentEvent => ({
    key: `spec:${SPEC}`,
    subject: { kind: "spec", id: SPEC },
    code: "factory_waiting",
    title: "Spec waits for an answer: Inbox alerts",
    summary:
      "The Factory's build of this spec waits for an answer and cannot go on until it gets one.",
    observedAt: at(0).toISOString(),
    howToFix: "Open the spec's build workflow and answer its question.",
  });
  const ended = { ownerChainEnded: () => true };

  it("places the case with the person once the chain ended there, whatever Relay has left", () => {
    let state = superviseCases(open([waiting()]), ctx(0)).state;
    expect(state.cases[0]).toMatchObject({ owner: "relay", next: { action: "brief_relay" } });
    const id = state.cases[0]?.id ?? "";
    // Briefed and inside Relay's window: the chain's end still moves it to the person.
    state = recordRelayBrief(state, [id], at(1));
    state = superviseCases(state, ctx(2, ended)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "person",
      next: { action: "await_person" },
      question: {
        reason: "owner_chain",
        text: "The spec's Work Owner and Relay did not settle this. Open the spec's build workflow and answer its question.",
      },
    });
    expect(ladderViolations(state)).toEqual([]);
    expect(parseDebugState(state).cases[0]?.question?.reason).toBe("owner_chain");
    // Never briefed (Relay could not be reached): the same reason.
    const unbriefed = superviseCases(open([waiting()]), ctx(0, ended)).state;
    expect(unbriefed.cases[0]).toMatchObject({
      owner: "person",
      question: { reason: "owner_chain" },
    });
    expect(ladderViolations(unbriefed)).toEqual([]);
  });

  it("keeps Relay's own reason when one of its limits already sends the case to the person", () => {
    const off = superviseCases({ ...open([waiting()]), relayEscalation: false }, ctx(0, ended));
    expect(off.state.cases[0]?.question?.reason).toBe("relay_off");
  });

  it("asks only about the case's subject, and never moves a case that is not a chain's", () => {
    const asked: unknown[] = [];
    const state = superviseCases(
      open([job(1)]),
      ctx(0, {
        ownerChainEnded: (subject) => {
          asked.push(subject);
          return false;
        },
      }),
    ).state;
    expect(asked).toEqual([{ kind: "job", id: "job-1" }]);
    expect(state.cases[0]?.owner).toBe("relay");
  });

  it("lets a person hand the case to Relay after the chain ended", () => {
    let state = superviseCases(open([waiting()]), ctx(0, ended)).state;
    const id = state.cases[0]?.id ?? "";
    state = handToRelay(state, id, at(5));
    expect(state.cases[0]?.relay).toEqual({ briefs: 0, handedAt: at(5).toISOString() });
    // The chain still says the person; Relay keeps the case until its own limits return it.
    state = superviseCases(state, ctx(5, ended)).state;
    expect(state.cases[0]).toMatchObject({ owner: "relay", next: { action: "brief_relay" } });
    state = recordRelayBrief(state, [id], at(6));
    state = superviseCases(state, ctx(7, ended)).state;
    expect(state.cases[0]).toMatchObject({
      owner: "relay",
      next: { action: "await_relay" },
      relay: { briefs: 1, handedAt: at(5).toISOString() },
    });
    state = recordRelayBrief(state, [id], at(6 + DEBUG_LIMITS.relayMinutes));
    state = superviseCases(state, ctx(6 + 2 * DEBUG_LIMITS.relayMinutes, ended)).state;
    expect(state.cases[0]?.question?.reason).toBe("relay_budget");
    expect(ladderViolations(state)).toEqual([]);
  });

  it("says whether Relay can take the case as its step, from the ladder's own limits", () => {
    const fresh = superviseCases(open([waiting()]), ctx(0)).state;
    const item = () => fresh.cases[0];
    const id = item()?.id ?? "";
    // Not briefed yet: Relay's step waits for the brief, and no case yet waits the same way.
    expect(relayStepReach(item(), fresh, ctx(0))).toBe("busy");
    expect(relayStepReach(undefined, fresh, ctx(0))).toBe("busy");
    expect(relayStepReach(item(), fresh, ctx(0, { relayReady: false, relayBusy: true }))).toBe(
      "busy",
    );
    // The escalation switch.
    expect(relayStepReach(item(), { ...fresh, relayEscalation: false }, ctx(0))).toBe(
      "unreachable",
    );
    expect(relayStepReach(undefined, { ...fresh, relayEscalation: false }, ctx(0))).toBe(
      "unreachable",
    );
    // A person's Stop, or no connection: Relay cannot be told, at once and not after a window.
    expect(relayStepReach(item(), fresh, ctx(0, { relayReady: false }))).toBe("unreachable");
    // System-started turns per 24 hours.
    let spent = fresh;
    for (let turn = 0; turn < DEBUG_LIMITS.relayDailyBriefs; turn++)
      spent = recordRelayBrief(spent, [], at(turn - 30));
    expect(relayStepReach(spent.cases[0], spent, ctx(0))).toBe("unreachable");
    // Briefed: Relay has it for the minutes one brief allows.
    let briefed = recordRelayBrief(fresh, [id], at(1));
    expect(relayStepReach(briefed.cases[0], briefed, ctx(2))).toBe("reachable");
    expect(relayStepReach(briefed.cases[0], briefed, ctx(2, { relayReady: false }))).toBe(
      "reachable",
    );
    // Its time on that brief ran out: the next brief waits.
    expect(relayStepReach(briefed.cases[0], briefed, ctx(1 + DEBUG_LIMITS.relayMinutes))).toBe(
      "busy",
    );
    // Briefs per case.
    briefed = recordRelayBrief(briefed, [id], at(30));
    expect(relayStepReach(briefed.cases[0], briefed, ctx(31))).toBe("reachable");
    expect(relayStepReach(briefed.cases[0], briefed, ctx(30 + DEBUG_LIMITS.relayMinutes))).toBe(
      "unreachable",
    );
    // Relay asked the person: its step is over.
    const asked = askPerson(fresh, id, "Which branch?", at(3));
    expect(relayStepReach(asked.cases[0], asked, ctx(4))).toBe("unreachable");
    // A case that ended is no case.
    const closed = closeDebugCase(fresh, id, at(5));
    expect(relayStepReach(closed.cases[0], closed, ctx(6))).toBe("busy");
  });
});
