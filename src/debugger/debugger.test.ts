import { describe, expect, it } from "vitest";
import {
  DEBUG_LIMITS,
  DEBUG_REPAIRS,
  DEBUG_STATE_FORMAT,
  DEFAULT_HEARTBEAT_POLICY,
  type DebugCase,
  type DebugPersistedState,
  type DebugRepairAttempt,
  debugAutonomy,
  debugPersistedStateSchema,
  debugRepairAvailability,
  debugRepairFor,
  debugRequestSchema,
  HEARTBEAT_FINDING_LIMIT,
  type HealthCheckItem,
  type HealthSnapshot,
  type HeartbeatActionRecord,
  type HeartbeatFinding,
  type HeartbeatRunRecord,
  withDebugAutonomy,
} from "../contracts/index.js";
import {
  applyDebugObservations,
  closeDebugCase,
  debugMetrics,
  debugSignature,
  healthObservations,
  healthRowSignature,
  heartbeatObservations,
  recordDebugRepair,
} from "./debugger.js";

const T0 = new Date("2026-12-03T10:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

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

function check(overrides: Partial<HealthCheckItem> & Pick<HealthCheckItem, "id">): HealthCheckItem {
  return {
    group: "services",
    title: "Backend connection",
    question: "Is the backend reachable?",
    mode: "passive",
    status: "healthy",
    summary: "Connected.",
    checkedAt: T0.toISOString(),
    running: false,
    ...overrides,
  };
}

const health = (checks: HealthCheckItem[]): HealthSnapshot =>
  ({
    revision: 1,
    generatedAt: T0.toISOString(),
    runningCount: 0,
    checks,
  }) as unknown as HealthSnapshot;

function action(
  overrides: Partial<HeartbeatActionRecord> & Pick<HeartbeatActionRecord, "actionId" | "area">,
): HeartbeatActionRecord {
  return {
    title: "Action",
    behavior: "auto_fix",
    status: "passed",
    startedAt: T0.toISOString(),
    endedAt: T0.toISOString(),
    durationMs: 10,
    summary: "Done.",
    remediatedCount: 0,
    findings: [],
    ...overrides,
  };
}

function finding(
  overrides: Partial<HeartbeatFinding> & Pick<HeartbeatFinding, "code">,
): HeartbeatFinding {
  return {
    audience: "user",
    severity: "warning",
    title: "Finding",
    summary: "Something happened.",
    remediation: "escalate",
    ...overrides,
  };
}

const sweep = (id: string, actions: HeartbeatActionRecord[]): HeartbeatRunRecord => ({
  id,
  sequence: 1,
  trigger: "schedule",
  mode: "maintain",
  status: "warning",
  startedAt: T0.toISOString(),
  endedAt: T0.toISOString(),
  durationMs: 10,
  actions,
});

const RUN_A = "11111111-1111-4111-8111-111111111111";
const RUN_B = "22222222-2222-4222-8222-222222222222";

describe("debugger contracts", () => {
  it("accepts only the fixed request shapes", () => {
    expect(debugRequestSchema.safeParse({ action: "diagnose" }).success).toBe(true);
    expect(
      debugRequestSchema.safeParse({
        action: "repair",
        caseId: "00000000-0000-4000-8000-000000000001",
      }).success,
    ).toBe(true);
    expect(
      debugRequestSchema.safeParse({ action: "autonomy", domain: "disk", enabled: false }).success,
    ).toBe(true);
    expect(
      debugRequestSchema.safeParse({ action: "autonomy", domain: "everything", enabled: true })
        .success,
    ).toBe(false);
    expect(
      debugRequestSchema.safeParse({ action: "open", checkId: "disk-space", targetId: "claude" })
        .success,
    ).toBe(true);
    expect(debugRequestSchema.safeParse({ action: "open", checkId: "not-a-check" }).success).toBe(
      false,
    );
    expect(
      debugRequestSchema.safeParse({ action: "open", checkId: "disk-space", targetId: "../x" })
        .success,
    ).toBe(false);
    expect(debugRequestSchema.safeParse({ action: "close", caseId: "x" }).success).toBe(false);
  });
});

describe("health observations", () => {
  it("judges a check with targets per target, and ignores checks that proved nothing", () => {
    const seen = healthObservations(
      health([
        check({
          id: "providers-authenticated",
          title: "Providers signed in",
          status: "error",
          targets: [
            {
              id: "claude",
              label: "Claude",
              status: "error",
              summary: "Sign-in expired.",
              checkedAt: T0.toISOString(),
              running: false,
              canRun: true,
            },
            {
              id: "codex",
              label: "Codex",
              status: "healthy",
              summary: "Signed in.",
              checkedAt: T0.toISOString(),
              running: false,
              canRun: true,
            },
          ],
        }),
        check({ id: "disk-space", status: "not_checked", summary: "Not checked." }),
        check({ id: "git-toolchain", status: "running", running: true }),
      ]),
    );
    expect(seen.failing).toHaveLength(1);
    expect(seen.failing[0]).toMatchObject({
      signature: healthRowSignature("providers-authenticated", "claude"),
      subject: { kind: "provider", id: "claude" },
      title: "Providers signed in: Claude",
      remedy: "guided",
      symptom: { source: "health-check", status: "error", summary: "Sign-in expired." },
    });
  });

  it("sends a missing connected provider to Relay's pinned install, and keeps other rows with a person", () => {
    const target = (id: string, status: "error" | "warning", summary: string) => ({
      id,
      label: id,
      status,
      summary,
      checkedAt: T0.toISOString(),
      running: false,
      canRun: true,
    });
    const installed = (targets: ReturnType<typeof target>[]) =>
      health([
        check({
          id: "providers-installed",
          title: "Installed providers",
          status: "error",
          targets,
        }),
      ]);
    const [missing, drifted] = healthObservations(
      installed([
        target("codex", "error", "Enabled in setup, but executable was not found on PATH."),
        target("claude", "warning", "Installed, but launch command drifted from saved setup."),
      ]),
    ).failing;
    expect(missing).toMatchObject({ subject: { kind: "provider", id: "codex" } });
    // A missing executable has a catalog repair, so it is no floor item: Relay may run it.
    expect(missing?.floor).toBeUndefined();
    expect(debugRepairFor({ symptoms: [missing?.symptom as DebugCase["symptoms"][number]] })).toBe(
      "install-provider",
    );
    // Installing cannot change a command a person set, so a drift stays with a person.
    expect(drifted?.floor).toBe(true);
    expect(
      debugRepairFor({ symptoms: [drifted?.symptom as DebugCase["symptoms"][number]] }),
    ).toBeUndefined();
    expect(DEBUG_REPAIRS["install-provider"]).toEqual({
      label: "Install the provider",
      domain: "retries",
      rung: "relay",
    });
    // A drifted row that later loses its executable becomes Relay's to repair.
    const newId = ids();
    const first = applyDebugObservations(
      empty(),
      healthObservations(
        installed([target("claude", "warning", "Installed, but launch command drifted.")]),
      ),
      { now: T0, newId },
    );
    expect(first.state.cases[0]?.floor).toBe(true);
    const worse = applyDebugObservations(
      first.state,
      healthObservations(installed([target("claude", "error", "Executable not found.")])),
      { now: at(5), newId },
    );
    expect(worse.state.cases[0]?.floor).toBeUndefined();
    expect(debugRepairFor(worse.state.cases[0] as DebugCase)).toBe("install-provider");
    const on = { ...debugAutonomy(DEFAULT_HEARTBEAT_POLICY), retries: true };
    expect(debugRepairAvailability(worse.state.cases[0] as DebugCase, on, at(5))).toEqual({
      available: true,
      repairId: "install-provider",
    });
  });

  it("uses each check's playbook for subject, remedy and runbook", () => {
    const [disk] = healthObservations(
      health([
        check({ id: "disk-space", title: "Disk space", status: "warning", summary: "Low." }),
      ]),
    ).failing;
    // The low disk guard pauses work but frees no space, so a person clears this one.
    expect(disk).toMatchObject({
      subject: { kind: "storage" },
      remedy: "guided",
      runbook: "KB-OPS-002",
    });
  });
});

describe("applying observations", () => {
  it("opens a case once, writes nothing for an identical pass, and clears it when it passes", () => {
    const newId = ids();
    const failing = health([check({ id: "disk-space", status: "warning", summary: "Low." })]);
    const first = applyDebugObservations(empty(), healthObservations(failing), { now: T0, newId });
    expect(first.changed).toBe(true);
    expect(first.state.revision).toBe(1);
    expect(first.state.cases).toHaveLength(1);
    expect(first.state.cases[0]).toMatchObject({ state: "open", trigger: "detector" });

    const again = applyDebugObservations(first.state, healthObservations(failing), {
      now: at(1),
      newId,
    });
    expect(again.changed).toBe(false);
    expect(again.state).toBe(first.state);

    const worse = health([check({ id: "disk-space", status: "error", summary: "Very low." })]);
    const joined = applyDebugObservations(first.state, healthObservations(worse), {
      now: at(2),
      newId,
    });
    expect(joined.state.cases).toHaveLength(1);
    expect(joined.state.cases[0]?.symptoms.map((symptom) => symptom.summary)).toEqual([
      "Very low.",
      "Low.",
    ]);

    const passing = health([check({ id: "disk-space", status: "healthy", summary: "Plenty." })]);
    const cleared = applyDebugObservations(joined.state, healthObservations(passing), {
      now: at(30),
      newId,
    });
    expect(cleared.state.cases[0]).toMatchObject({
      state: "resolved",
      resolution: "cleared",
      resolvedAt: at(30).toISOString(),
    });
    // A new failure after resolution opens a fresh case rather than reopening history.
    const relapse = applyDebugObservations(cleared.state, healthObservations(failing), {
      now: at(40),
      newId,
    });
    expect(relapse.state.cases.filter((item) => item.state === "open")).toHaveLength(1);
    expect(relapse.state.cases).toHaveLength(2);
    expect(debugPersistedStateSchema.parse(relapse.state)).toEqual(relapse.state);
  });

  it("keeps a case's fix through a newer symptom without one", () => {
    const newId = ids();
    const seen = (code: "job_failed" | "job_timed_out", summary: string, howToFix?: string) => ({
      failing: [
        {
          signature: debugSignature(["job", "subject-1"]),
          subject: { kind: "job" as const, id: "subject-1" },
          title: summary,
          remedy: "guided" as const,
          ...(howToFix ? { howToFix } : {}),
          symptom: {
            source: "event" as const,
            origin: "reporter",
            code,
            summary,
            observedAt: T0.toISOString(),
          },
        },
      ],
      fixed: [],
      cleared: () => false,
    });

    const job = applyDebugObservations(
      empty(),
      seen("job_failed", "Failed.", "Run the job again."),
      { now: T0, newId },
    );
    const later = applyDebugObservations(job.state, seen("job_timed_out", "Timed out."), {
      now: at(1),
      newId,
    });
    expect(later.state.cases[0]).toMatchObject({
      title: "Timed out.",
      howToFix: "Run the job again.",
    });
    const fixed = applyDebugObservations(
      later.state,
      seen("job_failed", "Failed again.", "Check the job's settings."),
      { now: at(2), newId },
    );
    expect(fixed.state.cases[0]).toMatchObject({ howToFix: "Check the job's settings." });
  });

  it("marks only the case a person asked about as opened by a person", () => {
    const signature = healthRowSignature("disk-space");
    const result = applyDebugObservations(
      empty(),
      healthObservations(
        health([
          check({ id: "disk-space", status: "warning", summary: "Low." }),
          check({ id: "git-toolchain", status: "error", summary: "Git missing." }),
        ]),
      ),
      { now: T0, newId: ids(), personSignature: signature },
    );
    expect(result.caseIds.get(signature)).toBeDefined();
    expect(
      result.state.cases.map((item) => [
        item.symptoms[0]?.source === "health-check" && item.symptoms[0].checkId,
        item.trigger,
      ]),
    ).toEqual([
      ["disk-space", "person"],
      ["git-toolchain", "detector"],
    ]);
  });

  it("records Maintenance fixes as resolved automatically and clears escalations that stop", () => {
    const newId = ids();
    const first = sweep(RUN_A, [
      action({
        actionId: "dead-owner-reconcile",
        area: "runs",
        status: "remediated",
        findings: [
          finding({
            code: "dead_owner_reconciled",
            remediation: "auto_reconciled",
            runId: "run-1",
          }),
          finding({ code: "health_warning", remediation: "escalate" }),
          finding({ code: "dead_owner_candidate", remediation: "none" }),
          finding({ code: "wedged_run_escalated", audience: "audit" }),
        ],
      }),
      action({
        actionId: "stuck-execution-watchdog",
        area: "runs",
        status: "escalated",
        findings: [
          finding({
            code: "wedged_run_escalated",
            remediation: "escalate",
            runId: "run-2",
            howToFix: "Stop the run from Services.",
            deepLink: { kind: "page", id: "system-manager", label: "Open Services" },
          }),
        ],
      }),
      action({ actionId: "clean-worktree-prune", area: "worktrees", status: "skipped" }),
    ]);
    const applied = applyDebugObservations(empty(), heartbeatObservations(first), {
      now: T0,
      newId,
    });
    const byCode = (code: string) =>
      applied.state.cases.find(
        (item) => item.symptoms[0]?.source === "heartbeat" && item.symptoms[0].code === code,
      );
    expect(applied.state.cases).toHaveLength(2);
    expect(byCode("dead_owner_reconciled")).toMatchObject({
      state: "resolved",
      resolution: "automatic",
      remedy: "automatic",
      subject: { kind: "run", id: "run-1" },
    });
    expect(byCode("wedged_run_escalated")).toMatchObject({
      state: "open",
      remedy: "guided",
      howToFix: "Stop the run from Services.",
      link: { id: "system-manager" },
    });

    // The watchdog ran again and no longer reports run-2: its case clears.
    const second = sweep(RUN_B, [action({ actionId: "stuck-execution-watchdog", area: "runs" })]);
    const later = applyDebugObservations(applied.state, heartbeatObservations(second), {
      now: at(15),
      newId,
    });
    expect(
      later.state.cases.find((item) => item.id === byCode("wedged_run_escalated")?.id),
    ).toMatchObject({
      state: "resolved",
      resolution: "cleared",
    });
  });

  it("keeps a Heartbeat case open when its action did not run again", () => {
    const newId = ids();
    const opened = applyDebugObservations(
      empty(),
      heartbeatObservations(
        sweep(RUN_A, [
          action({
            actionId: "disk-pressure-guard",
            area: "disk",
            status: "warning",
            findings: [finding({ code: "low_disk_warning" })],
          }),
        ]),
      ),
      { now: T0, newId },
    );
    const skipped = applyDebugObservations(
      opened.state,
      heartbeatObservations(
        sweep(RUN_B, [
          action({ actionId: "disk-pressure-guard", area: "disk", status: "skipped" }),
        ]),
      ),
      { now: at(5), newId },
    );
    expect(skipped.changed).toBe(false);
  });

  describe("Heartbeat recovery needs a complete check", () => {
    const driftFinding = (hash: string) =>
      finding({
        code: "job_base_missing",
        remediation: "user_action",
        targetHash: hash,
        targetLabel: `Job ${hash}`,
      });
    const hashOf = (index: number) => index.toString(16).padStart(16, "0");
    const drift = (status: HeartbeatActionRecord["status"], findings: HeartbeatFinding[]) =>
      action({ actionId: "scheduler-drift-audit", area: "scheduler", status, findings });
    const open = (findings: HeartbeatFinding[], newId = ids()) =>
      applyDebugObservations(
        empty(),
        heartbeatObservations(sweep(RUN_A, [drift("warning", findings)])),
        { now: T0, newId },
      );
    const stateOf = (state: DebugPersistedState) => state.cases.map((item) => item.state);

    it("keeps the case open when the audit failed", () => {
      const newId = ids();
      const opened = open([driftFinding(hashOf(33))], newId);
      expect(stateOf(opened.state)).toEqual(["open"]);
      const failed = applyDebugObservations(
        opened.state,
        heartbeatObservations(sweep(RUN_B, [drift("failed", [])])),
        { now: at(5), newId },
      );
      expect(stateOf(failed.state)).toEqual(["open"]);
    });

    it("keeps the case open when the findings hit the limit and dropped it", () => {
      const newId = ids();
      const opened = open([driftFinding(hashOf(33))], newId);
      const others = Array.from({ length: HEARTBEAT_FINDING_LIMIT }, (_, index) =>
        driftFinding(hashOf(index + 100)),
      );
      const truncated = applyDebugObservations(
        opened.state,
        heartbeatObservations(sweep(RUN_B, [drift("warning", others)])),
        { now: at(5), newId },
      );
      expect(truncated.state.cases.filter((item) => item.id === opened.state.cases[0]?.id)).toEqual(
        [expect.objectContaining({ state: "open" })],
      );
    });

    it("clears the case after a complete passing audit: pass, fail, pass", () => {
      const newId = ids();
      const opened = open([driftFinding(hashOf(33))], newId);
      const failed = applyDebugObservations(
        opened.state,
        heartbeatObservations(sweep(RUN_B, [drift("failed", [])])),
        { now: at(5), newId },
      );
      const passed = applyDebugObservations(
        failed.state,
        heartbeatObservations(sweep(RUN_B, [drift("passed", [])])),
        { now: at(10), newId },
      );
      expect(passed.state.cases[0]).toMatchObject({ state: "resolved", resolution: "cleared" });
    });
  });

  it("bounds open cases and history, keeping the newest", () => {
    const newId = ids();
    let state = empty();
    for (let index = 0; index < DEBUG_LIMITS.openCases + 5; index++) {
      const observations = healthObservations(health([]));
      observations.failing.push({
        signature: debugSignature(["test", String(index)]),
        subject: { kind: "backend" },
        title: `Problem ${index}`,
        remedy: "guided",
        symptom: {
          source: "health-check",
          checkId: "backend-connection",
          status: "error",
          summary: "Down.",
          observedAt: at(index).toISOString(),
        },
      });
      state = applyDebugObservations(state, observations, { now: at(index), newId }).state;
    }
    const open = state.cases.filter((item) => item.state === "open");
    expect(open).toHaveLength(DEBUG_LIMITS.openCases);
    expect(open[0]?.title).toBe(`Problem ${DEBUG_LIMITS.openCases + 4}`);
    expect(debugPersistedStateSchema.safeParse(state).success).toBe(true);
  });
});

describe("closing and measuring", () => {
  it("closes only open cases and refuses unknown ones", () => {
    const newId = ids();
    const { state } = applyDebugObservations(
      empty(),
      healthObservations(
        health([check({ id: "git-toolchain", status: "error", summary: "Missing." })]),
      ),
      { now: T0, newId },
    );
    const id = state.cases[0]?.id ?? "";
    const closed = closeDebugCase(state, id, at(90));
    expect(closed.cases[0]).toMatchObject({ state: "closed", resolution: "person" });
    expect(closed.revision).toBe(state.revision + 1);
    expect(() => closeDebugCase(closed, id, at(91))).toThrow("This case is already resolved.");
    expect(() => closeDebugCase(closed, "00000000-0000-4000-8000-999999999999", at(91))).toThrow(
      "Could not find that case. Refresh the Debugger.",
    );
  });

  it("reports open cases, how cases resolved in the window and the median time to resolve", () => {
    const newId = ids();
    expect(debugMetrics([], T0)).toEqual({
      windowDays: 7,
      open: 0,
      fixedAutomatically: 0,
      fixedByRelay: 0,
      clearedOnRecheck: 0,
      closedByPerson: 0,
      owners: { supervisor: 0, relay: 0, person: 0 },
      autonomousRate: null,
      medianMinutesToResolve: null,
    });
    let { state } = applyDebugObservations(
      empty(),
      healthObservations(
        health([
          check({ id: "git-toolchain", status: "error", summary: "Missing." }),
          check({ id: "disk-space", status: "warning", summary: "Low." }),
          check({ id: "relay-health", status: "warning", summary: "Reconnecting." }),
        ]),
      ),
      { now: T0, newId },
    );
    const find = (checkId: string) =>
      state.cases.find(
        (item) =>
          item.symptoms[0]?.source === "health-check" && item.symptoms[0].checkId === checkId,
      )?.id ?? "";
    state = closeDebugCase(state, find("git-toolchain"), at(10));
    state = applyDebugObservations(
      state,
      healthObservations(
        health([check({ id: "disk-space", status: "healthy", summary: "Fine." })]),
      ),
      { now: at(30), newId },
    ).state;
    state = applyDebugObservations(
      state,
      heartbeatObservations(
        sweep(RUN_A, [
          action({
            actionId: "runtime-self-heal",
            area: "sidecars",
            status: "remediated",
            findings: [
              finding({ code: "relay_reconnected", remediation: "auto_healed", severity: "info" }),
            ],
          }),
        ]),
      ),
      { now: at(50), newId },
    ).state;
    const metrics = debugMetrics(state.cases, at(60));
    expect(metrics).toMatchObject({
      open: 1,
      fixedAutomatically: 1,
      clearedOnRecheck: 1,
      closedByPerson: 1,
      medianMinutesToResolve: 10,
    });
    expect(metrics.autonomousRate).toBeCloseTo(1 / 3);
    // Outside the seven-day window nothing resolved counts.
    expect(debugMetrics(state.cases, at(8 * 24 * 60))).toMatchObject({
      open: 1,
      fixedAutomatically: 0,
      autonomousRate: null,
    });
  });
});

describe("repairs", () => {
  const relayCase = (overrides: Partial<DebugCase> = {}): DebugCase => ({
    id: "00000000-0000-4000-8000-000000000001",
    signature: healthRowSignature("relay-health"),
    subject: { kind: "relay" },
    title: "Relay",
    trigger: "detector",
    state: "open",
    remedy: "automatic",
    symptoms: [
      {
        source: "health-check",
        checkId: "relay-health",
        status: "warning",
        summary: "Low.",
        observedAt: T0.toISOString(),
      },
    ],
    openedAt: T0.toISOString(),
    updatedAt: T0.toISOString(),
    ...overrides,
  });
  const attempt = (
    minutes: number,
    outcome: DebugRepairAttempt["outcome"],
  ): DebugRepairAttempt => ({
    repairId: "heal-relay-and-sidecars",
    trigger: "person",
    startedAt: at(minutes).toISOString(),
    endedAt: at(minutes + 1).toISOString(),
    outcome,
    summary: "Recover Relay and sidecars: done.",
  });
  const allOn = debugAutonomy({ ...DEFAULT_HEARTBEAT_POLICY });

  it("maps autonomy domains onto every Heartbeat flag they need", () => {
    // Retrying failed work spends provider budget, so it is the one switch that starts off.
    expect(allOn).toEqual({
      runs: true,
      sidecars: true,
      disk: true,
      worktrees: true,
      retries: false,
    });
    expect(
      debugAutonomy(withDebugAutonomy({ ...DEFAULT_HEARTBEAT_POLICY }, "retries", true)).retries,
    ).toBe(true);
    const partly = debugAutonomy({
      ...DEFAULT_HEARTBEAT_POLICY,
      autoClearVerifiedLeftoverBlock: false,
    });
    expect(partly.runs).toBe(false);
    const off = withDebugAutonomy({ ...DEFAULT_HEARTBEAT_POLICY }, "runs", false);
    expect(off).toMatchObject({
      autoStopVerifiedOrphans: false,
      autoClearVerifiedLeftoverBlock: false,
    });
    expect(off.autoHealSidecars).toBe(true);
    expect(debugAutonomy(withDebugAutonomy(off, "runs", true)).runs).toBe(true);
  });

  it("offers one retry for a job that ran and failed, behind its own switch", () => {
    const event = (code: "job_failed" | "job_blocked" | "run_failed"): DebugCase => ({
      ...relayCase(),
      symptoms: [
        {
          source: "event",
          origin: "scheduler",
          code,
          summary: "The last run of this scheduled job failed.",
          observedAt: T0.toISOString(),
        },
      ],
    });
    expect(debugRepairFor(event("job_failed"))).toBe("rerun-job");
    // A job that could not start would fail the same way, and a worker has no retry yet.
    expect(debugRepairFor(event("job_blocked"))).toBeUndefined();
    expect(debugRepairFor(event("run_failed"))).toBeUndefined();
    const on = { ...allOn, retries: true };
    expect(debugRepairAvailability(event("job_failed"), allOn, T0)).toMatchObject({
      available: false,
      reason: "Turn on Retry failed work to let Code60 repair this.",
    });
    // Unknown switches count as off for a repair that spends provider budget.
    expect(debugRepairAvailability(event("job_failed"), null, T0).available).toBe(false);
    expect(debugRepairAvailability(event("job_failed"), on, T0).available).toBe(true);
    const tried = {
      ...event("job_failed"),
      attempts: [
        {
          repairId: "rerun-job" as const,
          trigger: "relay" as const,
          startedAt: at(-300).toISOString(),
          endedAt: at(-300).toISOString(),
          outcome: "started" as const,
          summary: "Run the job again: started.",
        },
      ],
    };
    // Once for a failure, however long ago: the hourly budget does not bring it back.
    expect(debugRepairAvailability(tried, on, T0)).toMatchObject({
      available: false,
      reason: "Code60 already tried this once for this failure.",
    });
  });

  it("does not count a refused retry as the one try for a failure", () => {
    const on = { ...allOn, retries: true };
    const attempt = (outcome: "refused" | "failed") => ({
      repairId: "rerun-job" as const,
      trigger: "relay" as const,
      startedAt: at(-60).toISOString(),
      endedAt: at(-60).toISOString(),
      outcome,
      summary: "Run the job again.",
    });
    const failed: DebugCase = {
      ...relayCase(),
      subject: { kind: "job", id: "job-1" },
      symptoms: [
        {
          source: "event",
          origin: "scheduler",
          code: "job_failed",
          summary: "The last run of this scheduled job failed.",
          observedAt: T0.toISOString(),
        },
      ],
    };
    expect(DEBUG_REPAIRS["rerun-job"]).toEqual({
      label: "Run the job again",
      domain: "retries",
      rung: "relay",
    });
    // A refusal changed nothing, so the one try is still there; any other attempt uses it.
    expect(debugRepairAvailability({ ...failed, attempts: [attempt("refused")] }, on, T0)).toEqual({
      available: true,
      repairId: "rerun-job",
    });
    expect(
      debugRepairAvailability(
        { ...failed, attempts: [attempt("failed"), attempt("refused")] },
        on,
        T0,
      ),
    ).toMatchObject({
      available: false,
      reason: "Code60 already tried this once for this failure.",
    });
  });

  it("finds the repair for a case's latest symptom", () => {
    expect(debugRepairFor(relayCase())).toBe("heal-relay-and-sidecars");
    // A low disk Health Check has no repair: the guard frees no space.
    const disk = relayCase({
      symptoms: [
        {
          ...(relayCase().symptoms[0] as DebugCase["symptoms"][number]),
          checkId: "disk-space",
        } as DebugCase["symptoms"][number],
      ],
    });
    expect(debugRepairFor(disk)).toBeUndefined();
    const stuck = relayCase({
      symptoms: [
        {
          source: "heartbeat",
          actionId: "stuck-execution-watchdog",
          code: "wedged_run_escalated",
          severity: "error",
          summary: "A run did not stop.",
          observedAt: T0.toISOString(),
        },
      ],
    });
    expect(debugRepairFor(stuck)).toBe("recover-stuck-runs");
    expect(debugRepairFor({ symptoms: [] })).toBeUndefined();
  });

  it("offers a repair only where running it again can change the outcome", () => {
    const health = (checkId: string, status: string) =>
      relayCase({
        symptoms: [
          {
            ...(relayCase().symptoms[0] as DebugCase["symptoms"][number]),
            checkId,
            status,
          } as DebugCase["symptoms"][number],
        ],
      });
    // A memory sidecar that does not answer can be restarted; a warning from one that does cannot.
    expect(debugRepairFor(health("memory-health", "unavailable"))).toBe("heal-relay-and-sidecars");
    expect(debugRepairFor(health("memory-health", "warning"))).toBeUndefined();
    const finding = (actionId: string, code: string, severity: "warning" | "error" = "warning") =>
      relayCase({
        symptoms: [
          {
            source: "heartbeat",
            actionId,
            code,
            severity,
            summary: "Found by Maintenance.",
            observedAt: T0.toISOString(),
          } as DebugCase["symptoms"][number],
        ],
      });
    // The guard frees no space, a capped restart stays capped, and a refused stop is refused again.
    expect(debugRepairFor(finding("disk-pressure-guard", "low_disk_warning"))).toBeUndefined();
    expect(debugRepairFor(finding("runtime-self-heal", "sidecar_restart_capped"))).toBeUndefined();
    // Maintenance can reconnect a Relay that is down, so that finding has its repair.
    expect(debugRepairFor(finding("runtime-self-heal", "relay_reconnect_failed"))).toBe(
      "heal-relay-and-sidecars",
    );
    expect(
      debugRepairFor(finding("stuck-execution-watchdog", "orphan_agent_unverified", "error")),
    ).toBeUndefined();
    // An orphan only seen, not yet stopped, still has its repair, and so does a failed action.
    expect(debugRepairFor(finding("stuck-execution-watchdog", "orphan_agent_unverified"))).toBe(
      "recover-stuck-runs",
    );
    expect(debugRepairFor(finding("disk-pressure-guard", "action_failed", "error"))).toBe(
      "guard-low-disk",
    );
  });

  it("explains why a repair cannot run: none exists, resolved, switched off, or out of budget", () => {
    const provider = relayCase({
      symptoms: [
        {
          ...(relayCase().symptoms[0] as DebugCase["symptoms"][number]),
          checkId: "providers-authenticated",
        } as DebugCase["symptoms"][number],
      ],
    });
    expect(debugRepairAvailability(provider, allOn, T0)).toEqual({
      available: false,
      reason: "Code60 has no repair for this problem.",
    });
    expect(debugRepairAvailability(relayCase({ state: "resolved" }), allOn, T0)).toMatchObject({
      available: false,
      reason: "This case is already resolved.",
    });
    expect(debugRepairAvailability(relayCase(), { ...allOn, sidecars: false }, T0)).toEqual({
      available: false,
      repairId: "heal-relay-and-sidecars",
      reason: "Turn on Restart stuck helpers to let Code60 repair this.",
    });
    const tried = relayCase({
      attempts: [attempt(2, "unresolved"), attempt(1, "unresolved"), attempt(0, "failed")],
    });
    expect(debugRepairAvailability(tried, allOn, at(30))).toMatchObject({
      available: false,
      reason:
        "Code60 tried this 3 times in the last hour. Check again later or follow the next step.",
    });
    // Attempts older than the budget window no longer count, and no policy means no switch to check.
    expect(debugRepairAvailability(tried, null, at(61))).toEqual({
      available: true,
      repairId: "heal-relay-and-sidecars",
    });
  });

  it("records attempts newest first, credits a repair with the fix, and ignores a case that is gone", () => {
    const state: DebugPersistedState = { ...empty(), cases: [relayCase()] };
    const unresolved = recordDebugRepair(state, relayCase().id, attempt(1, "unresolved"));
    expect(unresolved.revision).toBe(1);
    expect(unresolved.cases[0]).toMatchObject({ state: "open", updatedAt: at(2).toISOString() });

    const cleared: DebugPersistedState = {
      ...unresolved,
      cases: [
        {
          ...(unresolved.cases[0] as DebugCase),
          state: "resolved",
          resolution: "cleared",
          resolvedAt: at(4).toISOString(),
        },
      ],
    };
    const fixed = recordDebugRepair(cleared, relayCase().id, attempt(3, "resolved"));
    expect(fixed.cases[0]?.resolution).toBe("automatic");
    expect(fixed.cases[0]?.attempts?.map((item) => item.outcome)).toEqual([
      "resolved",
      "unresolved",
    ]);
    // A resolved case keeps the time it resolved.
    expect(fixed.cases[0]?.updatedAt).toBe(cleared.cases[0]?.updatedAt);

    let many = state;
    for (let index = 0; index < DEBUG_LIMITS.attempts + 2; index++) {
      many = recordDebugRepair(many, relayCase().id, attempt(index, "unresolved"));
    }
    expect(many.cases[0]?.attempts).toHaveLength(DEBUG_LIMITS.attempts);
    expect(
      recordDebugRepair(state, "00000000-0000-4000-8000-000000000999", attempt(1, "failed")),
    ).toBe(state);
  });
});
