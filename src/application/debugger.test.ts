import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEBUG_LIMITS,
  DEBUG_STATE_FORMAT,
  DEFAULT_HEARTBEAT_POLICY,
  type DebugSnapshot,
  type HealthCheckItem,
  type HealthRunScope,
  type HealthSnapshot,
  type HeartbeatActionId,
  type HeartbeatActionRecord,
  type HeartbeatPolicy,
  type HeartbeatRunRecord,
  type HeartbeatSnapshot,
  type IncidentEvent,
} from "../bridge/index.js";
import { ladderViolations } from "../debugger/index.js";
import { code60Paths, privateDirectory } from "../platform/index.js";
import { DebuggerService } from "./debugger.js";

const roots: string[] = [];
const services: DebuggerService[] = [];
afterEach(async () => {
  // A Heartbeat or repair can leave a ladder pass writing state after the assertion.
  for (const service of services.splice(0)) await service.stop();
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function privateEnv(): Promise<NodeJS.ProcessEnv> {
  const dir = await mkdtemp(join(tmpdir(), "code60-debugger-"));
  roots.push(dir);
  return {
    HOME: dir,
    USERPROFILE: dir,
    LOCALAPPDATA: join(dir, "local"),
    XDG_STATE_HOME: join(dir, "state"),
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_DATA_HOME: join(dir, "data"),
  };
}

const T0 = Date.parse("2026-12-03T10:00:00.000Z");

function check(overrides: Partial<HealthCheckItem> & Pick<HealthCheckItem, "id">): HealthCheckItem {
  return {
    group: "storage",
    title: "Disk space",
    question: "Is there enough disk space?",
    mode: "passive",
    status: "healthy",
    summary: "Plenty of space.",
    checkedAt: new Date(T0).toISOString(),
    running: false,
    ...overrides,
  };
}

const health = (checks: HealthCheckItem[]) =>
  ({
    revision: 1,
    generatedAt: new Date(T0).toISOString(),
    runningCount: 0,
    checks,
  }) as unknown as HealthSnapshot;

const heartbeat = (run: HeartbeatRunRecord | null) =>
  ({ lastCompletedRun: run }) as unknown as HeartbeatSnapshot;

const sweep = (id: string, escalate: boolean): HeartbeatRunRecord => ({
  id,
  sequence: 1,
  trigger: "schedule",
  mode: "maintain",
  status: escalate ? "escalated" : "healthy",
  startedAt: new Date(T0).toISOString(),
  endedAt: new Date(T0).toISOString(),
  durationMs: 5,
  actions: [
    {
      actionId: "stuck-execution-watchdog",
      title: "Stuck run and orphan watchdog",
      area: "runs",
      behavior: "auto_fix",
      status: escalate ? "escalated" : "passed",
      startedAt: new Date(T0).toISOString(),
      endedAt: new Date(T0).toISOString(),
      durationMs: 5,
      summary: "Done.",
      remediatedCount: 0,
      findings: escalate
        ? [
            {
              code: "wedged_run_escalated",
              audience: "user",
              severity: "error",
              title: "Run is stuck",
              summary: "A run did not stop.",
              remediation: "escalate",
              runId: "run-7",
            },
          ]
        : [],
    },
  ],
});

const RUN_A = "11111111-1111-4111-8111-111111111111";
const RUN_B = "22222222-2222-4222-8222-222222222222";

function harness(env: NodeJS.ProcessEnv) {
  let clock = T0;
  let current = health([check({ id: "disk-space", status: "warning", summary: "Low." })]);
  let latestSweep: HeartbeatRunRecord | null = sweep(RUN_A, true);
  const scopes: HealthRunScope[] = [];
  let inspections = 0;
  let wake: (() => void) | undefined;
  const service = new DebuggerService({
    env,
    now: () => {
      clock += 1_000;
      return new Date(clock);
    },
    schedule: (task) => {
      wake = task;
      return () => {
        wake = undefined;
      };
    },
    runHealthCheck: async (scope) => {
      scopes.push(scope);
      return current;
    },
    inspectHeartbeat: async () => {
      inspections++;
      return heartbeat(latestSweep);
    },
  });
  services.push(service);
  return {
    service,
    scopes,
    inspections: () => inspections,
    advance(minutes: number) {
      clock += minutes * 60_000;
    },
    hasWake: () => wake !== undefined,
    setHealth(next: HealthSnapshot) {
      current = next;
    },
    setSweep(next: HeartbeatRunRecord | null) {
      latestSweep = next;
    },
  };
}

const statePath = (env: NodeJS.ProcessEnv) => join(code60Paths(env).debugger, "state.json");

describe("DebuggerService", () => {
  it("diagnoses with passive probes only, keeps cases across a restart and reports changes", async () => {
    const env = await privateEnv();
    const first = harness(env);
    await first.service.start();
    const seen: DebugSnapshot[] = [];
    first.service.subscribe((snapshot) => seen.push(snapshot));

    const diagnosing = first.service.handle({ action: "diagnose" });
    // A second request while one runs shares it instead of probing twice.
    const shared = first.service.handle({ action: "diagnose" });
    const [result, again] = await Promise.all([diagnosing, shared]);
    expect(again).toEqual(result);
    expect(first.scopes).toEqual([{ kind: "all", includeActive: false }]);
    expect(result.diagnosing).toBe(false);
    expect(result.lastDiagnosedAt).not.toBeNull();
    expect(result.open).toHaveLength(1);
    expect(result.open[0]).toMatchObject({ title: "Disk space", remedy: "guided" });
    expect(result.metrics.open).toBe(1);
    expect(seen.some((snapshot) => snapshot.diagnosing)).toBe(true);
    await first.service.stop();

    const second = harness(env);
    await second.service.start();
    const restored = await second.service.handle({ action: "snapshot" });
    expect(restored.open.map((item) => item.id)).toEqual(result.open.map((item) => item.id));
    expect(restored.revision).toBe(result.revision);
  });

  it("clears a case when Check again finds its check passing, and closes one for a person", async () => {
    const env = await privateEnv();
    const { service, scopes, setHealth } = harness(env);
    await service.start();
    await service.observeHealth(
      health([
        check({ id: "disk-space", status: "warning", summary: "Low." }),
        check({
          id: "providers-authenticated",
          title: "Providers signed in",
          status: "error",
          summary: "One provider is signed out.",
          targets: [
            {
              id: "claude",
              label: "Claude",
              status: "error",
              summary: "Sign-in expired.",
              checkedAt: new Date(T0).toISOString(),
              running: false,
              canRun: true,
            },
          ],
        }),
      ]),
    );
    const opened = service.snapshot().open;
    const provider = opened.find((item) => item.subject.kind === "provider");
    const disk = opened.find((item) => item.subject.kind === "storage");
    expect(provider && disk).toBeTruthy();

    setHealth(health([check({ id: "disk-space", status: "healthy", summary: "Fine." })]));
    const rechecked = await service.handle({ action: "recheck", caseId: disk?.id ?? "" });
    expect(scopes.at(-1)).toEqual({ kind: "check", checkId: "disk-space" });
    expect(rechecked.history[0]).toMatchObject({ id: disk?.id, resolution: "cleared" });

    await service.handle({ action: "recheck", caseId: provider?.id ?? "" });
    expect(scopes.at(-1)).toEqual({
      kind: "check",
      checkId: "providers-authenticated",
      targetId: "claude",
    });

    const closed = await service.handle({ action: "close", caseId: provider?.id ?? "" });
    expect(closed.open).toHaveLength(0);
    expect(closed.metrics).toMatchObject({ clearedOnRecheck: 1, closedByPerson: 1 });
    await expect(service.handle({ action: "close", caseId: provider?.id ?? "" })).rejects.toThrow(
      "This case is already resolved.",
    );
    await expect(
      service.handle({ action: "recheck", caseId: "00000000-0000-4000-8000-000000000000" }),
    ).rejects.toThrow("Could not find that case. Refresh the Debugger.");
    // A resolved case is not probed again.
    const probes = scopes.length;
    await service.handle({ action: "recheck", caseId: disk?.id ?? "" });
    expect(scopes).toHaveLength(probes);

    const saved = JSON.parse(await readFile(statePath(env), "utf8"));
    expect(saved.cases.map((item: { state: string }) => item.state).sort()).toEqual([
      "closed",
      "resolved",
    ]);
  });

  it("reads each Heartbeat sweep once, and re-checks a Maintenance case with a dry run", async () => {
    const env = await privateEnv();
    const { service, setSweep, inspections } = harness(env);
    await service.start();
    await service.observeHeartbeat(heartbeat(sweep(RUN_A, true)));
    const [stuck] = service.snapshot().open;
    expect(stuck).toMatchObject({ subject: { kind: "run", id: "run-7" }, remedy: "guided" });
    await service.handle({ action: "close", caseId: stuck?.id ?? "" });

    // The same sweep again must not reopen the case a person just closed.
    await service.observeHeartbeat(heartbeat(sweep(RUN_A, true)));
    expect(service.snapshot().open).toHaveLength(0);
    await service.observeHeartbeat(heartbeat(null));
    expect(service.snapshot().open).toHaveLength(0);

    await service.observeHeartbeat(heartbeat(sweep(RUN_B, true)));
    const [reopened] = service.snapshot().open;
    expect(reopened?.id).not.toBe(stuck?.id);

    setSweep(sweep("33333333-3333-4333-8333-333333333333", false));
    const after = await service.handle({ action: "recheck", caseId: reopened?.id ?? "" });
    expect(inspections()).toBe(1);
    expect(after.history.find((item) => item.id === reopened?.id)).toMatchObject({
      resolution: "cleared",
    });
    const saved = JSON.parse(await readFile(statePath(env), "utf8"));
    expect(saved.lastHeartbeatRunId).toBe("33333333-3333-4333-8333-333333333333");
  });

  it("opens a Health Check row's case for a person and focuses it, or reports nothing to debug", async () => {
    const env = await privateEnv();
    const { service, setHealth } = harness(env);
    await service.start();
    const opened = await service.handle({ action: "open", checkId: "disk-space" });
    expect(opened.focusCaseId).toBeDefined();
    expect(opened.open.find((item) => item.id === opened.focusCaseId)?.trigger).toBe("person");

    setHealth(health([check({ id: "git-toolchain", title: "Git", status: "healthy" })]));
    const passing = await service.handle({ action: "open", checkId: "git-toolchain" });
    expect(passing.focusCaseId).toBeUndefined();
  });

  it("keeps an unreadable state file untouched and reports it instead of overwriting", async () => {
    const env = await privateEnv();
    await privateDirectory(code60Paths(env).debugger);
    await writeFile(statePath(env), "{ not json", { mode: 0o600 });
    const { service } = harness(env);
    await service.start();
    await service.observeHealth(
      health([check({ id: "disk-space", status: "warning", summary: "Low." })]),
    );
    const snapshot = service.snapshot();
    expect(snapshot.storageWarning).toMatch(/^Debugger cases could not be loaded: /);
    expect(snapshot.open).toHaveLength(1);
    expect(await readFile(statePath(env), "utf8")).toBe("{ not json");
  });

  it("ignores detectors and refuses diagnosis once stopping", async () => {
    const env = await privateEnv();
    const { service, scopes } = harness(env);
    await service.start();
    await service.stop();
    await service.observeHealth(
      health([check({ id: "disk-space", status: "warning", summary: "Low." })]),
    );
    await service.observeHeartbeat(heartbeat(sweep(RUN_A, true)));
    expect(service.snapshot().open).toHaveLength(0);
    await expect(service.handle({ action: "diagnose" })).rejects.toThrow(
      "Could not diagnose while Code60 is stopping.",
    );
    expect(scopes).toHaveLength(0);
  });
});

const RELAY_DOWN = () =>
  health([check({ id: "relay-health", title: "Relay", status: "warning", summary: "Stalled." })]);
const RELAY_OK = () =>
  health([check({ id: "relay-health", title: "Relay", status: "healthy", summary: "Connected." })]);

/** A Debugger wired to a fake Maintenance that runs one action and may fix the Relay. */
function repairHarness(
  env: NodeJS.ProcessEnv,
  policyOverrides: Partial<HeartbeatPolicy> = {},
  options: { relay?: boolean } = {},
) {
  let clock = T0;
  let policy: HeartbeatPolicy = { ...DEFAULT_HEARTBEAT_POLICY, ...policyOverrides };
  let current = RELAY_DOWN();
  let fixes = false;
  let status: HeartbeatActionRecord["status"] = "remediated";
  let failure: Error | undefined;
  let joined: "inspect" | "unrelated" | undefined;
  let runs = 0;
  const ran: HeartbeatActionId[][] = [];
  const policies: HeartbeatPolicy[] = [];
  const briefs: string[] = [];
  let relayReady = options.relay ?? false;
  let relayAccepts = true;
  let relayBusy = false;
  let reported: { events: IncidentEvent[]; settled: { resolved: string[] } } | undefined;
  const restarted: string[] = [];
  let refusal: string | undefined;
  let wake: (() => void) | undefined;
  const service = new DebuggerService({
    readEvents: async () => reported,
    runDirectRepair: async (repairId, subject) => {
      if (failure) throw failure;
      if (refusal) return refusal;
      restarted.push(`${repairId}:${subject.id}`);
    },
    ...(options.relay === undefined
      ? {}
      : {
          relay: {
            ready: () => relayReady,
            busy: () => relayBusy,
            // As Relay's mailbox does: re-check the cases, deliver, then run the brief's
            // effect (`debug.briefCounted`) before the post resolves.
            brief: async (text: string, caseIds: readonly string[]) => {
              if (!relayAccepts || !service.briefCaseOpen(caseIds)) return false;
              briefs.push(text);
              await service.briefCounted(caseIds);
              return true;
            },
          },
        }),
    env,
    now: () => {
      clock += 1_000;
      return new Date(clock);
    },
    schedule: (task) => {
      wake = task;
      return () => {
        wake = undefined;
      };
    },
    runHealthCheck: async () => current,
    inspectHeartbeat: async () => heartbeat(null),
    runHeartbeatActions: async (actionIds) => {
      ran.push([...actionIds]);
      if (failure) throw failure;
      if (fixes) current = RELAY_OK();
      runs++;
      const actionId =
        joined === "unrelated" ? "disk-pressure-guard" : (actionIds[0] ?? "runtime-self-heal");
      const run: HeartbeatRunRecord = {
        ...sweep(`44444444-4444-4444-8444-${String(runs).padStart(12, "0")}`, false),
        trigger: joined ? "schedule" : "debugger",
        mode: joined === "inspect" ? "inspect" : "maintain",
        actions: [
          {
            actionId,
            title: "Sidecar and Relay recovery",
            area: "sidecars",
            behavior: "auto_fix",
            status,
            startedAt: new Date(T0).toISOString(),
            endedAt: new Date(T0).toISOString(),
            durationMs: 5,
            summary: status === "skipped" ? "Disabled by Heartbeat policy." : "Checked the Relay.",
            remediatedCount: 0,
            findings: [],
          },
        ],
      };
      return { policy, lastCompletedRun: run } as unknown as HeartbeatSnapshot;
    },
    heartbeatPolicy: () => policy,
    updateHeartbeatPolicy: async (next) => {
      policies.push(next);
      policy = next;
      return { policy, lastCompletedRun: null } as unknown as HeartbeatSnapshot;
    },
  });
  services.push(service);
  return {
    service,
    ran,
    restarted,
    policies,
    briefs,
    /** Moves the clock, then runs the ladder pass its timer would have started. */
    async advance(minutes: number) {
      clock += minutes * 60_000;
      await service.climb();
      await settled(service);
      await service.climb();
    },
    setRelay(ready: boolean, accepts = true, busy = false) {
      relayReady = ready;
      relayAccepts = accepts;
      relayBusy = busy;
    },
    /** What the reporter answers when a pushed failure is checked again. */
    setReported(events: IncidentEvent[], resolved: string[] = []) {
      reported = { events, settled: { resolved } };
    },
    setHealth(next: HealthSnapshot) {
      current = next;
    },
    hasWake: () => wake !== undefined,
    fixOnRepair() {
      fixes = true;
    },
    /** Makes the repair join a sweep it did not start: an inspection, or another action's run. */
    joinSweep(next: "inspect" | "unrelated" | undefined) {
      joined = next;
    },
    setStatus(next: HeartbeatActionRecord["status"]) {
      status = next;
    },
    failWith(error: Error | undefined) {
      failure = error;
    },
    /** What the host answers when it refuses to start work again; undefined starts it. */
    refuseWith(reason: string | undefined) {
      refusal = reason;
    },
  };
}

const settled = (service: DebuggerService) =>
  vi.waitFor(() => expect(service.snapshot().repairing).toEqual([]));

describe("DebuggerService repairs", () => {
  it("repairs a new Health Check case on its own, checks again, and counts the fix as automatic", async () => {
    const env = await privateEnv();
    const { service, ran, fixOnRepair } = repairHarness(env);
    fixOnRepair();
    await service.start();
    const seen: DebugSnapshot[] = [];
    service.subscribe((snapshot) => seen.push(snapshot));
    await service.observeHealth(RELAY_DOWN());
    await vi.waitFor(() => expect(service.snapshot().history).toHaveLength(1));
    await settled(service);

    expect(ran).toEqual([["runtime-self-heal"]]);
    const [fixed] = service.snapshot().history;
    expect(fixed).toMatchObject({ resolution: "automatic", state: "resolved" });
    expect(fixed?.attempts).toEqual([
      expect.objectContaining({
        repairId: "heal-relay-and-sidecars",
        trigger: "automatic",
        outcome: "resolved",
        summary: "Recover Relay and sidecars: the problem cleared.",
      }),
    ]);
    expect(service.snapshot().metrics).toMatchObject({ fixedAutomatically: 1, autonomousRate: 1 });
    expect(seen.some((snapshot) => snapshot.repairing.length === 1)).toBe(true);
    const saved = JSON.parse(await readFile(statePath(env), "utf8"));
    expect(saved.cases[0].attempts).toHaveLength(1);
  });

  it("tries once on its own, then leaves further attempts to a person within a budget", async () => {
    const env = await privateEnv();
    const { service, ran } = repairHarness(env);
    await service.start();
    await service.observeHealth(RELAY_DOWN());
    await vi.waitFor(() => expect(service.snapshot().open[0]?.attempts).toHaveLength(1));
    await settled(service);
    // A case Code60 already tried is not tried again automatically.
    await service.observeHealth(RELAY_DOWN());
    await settled(service);
    expect(ran).toHaveLength(1);

    const caseId = service.snapshot().open[0]?.id ?? "";
    await service.handle({ action: "repair", caseId });
    const after = await service.handle({ action: "repair", caseId });
    expect(after.open[0]?.attempts?.map((item) => `${item.trigger}:${item.outcome}`)).toEqual([
      "person:unresolved",
      "person:unresolved",
      "automatic:unresolved",
    ]);
    await expect(service.handle({ action: "repair", caseId })).rejects.toThrow(
      "Code60 tried this 3 times in the last hour. Check again later or follow the next step.",
    );
    await expect(
      service.handle({ action: "repair", caseId: "00000000-0000-4000-8000-000000000000" }),
    ).rejects.toThrow("Could not find that case. Refresh the Debugger.");
    expect(ran).toHaveLength(3);
  });

  it("respects the autonomy switch, writes it to Heartbeat, and records refused and failed repairs", async () => {
    const env = await privateEnv();
    const harnessed = repairHarness(env, { autoHealSidecars: false });
    const { service, ran, policies } = harnessed;
    await service.start();
    await service.observeHealth(RELAY_DOWN());
    await settled(service);
    expect(ran).toHaveLength(0);
    expect(service.snapshot().autonomy?.sidecars).toBe(false);
    const caseId = service.snapshot().open[0]?.id ?? "";
    await expect(service.handle({ action: "repair", caseId })).rejects.toThrow(
      "Turn on Restart stuck helpers to let Code60 repair this.",
    );

    // Switching the domain on writes the Heartbeat policy and starts the waiting repair.
    harnessed.setStatus("skipped");
    const switched = await service.handle({
      action: "autonomy",
      domain: "sidecars",
      enabled: true,
    });
    expect(switched.autonomy?.sidecars).toBe(true);
    expect(policies.at(-1)).toMatchObject({ autoHealSidecars: true });
    await vi.waitFor(() => expect(service.snapshot().open[0]?.attempts).toHaveLength(1));
    await settled(service);
    expect(service.snapshot().open[0]?.attempts?.[0]).toMatchObject({
      outcome: "refused",
      summary: "Disabled by Heartbeat policy.",
    });

    harnessed.failWith(new Error("Maintenance is busy."));
    const failed = await service.handle({ action: "repair", caseId });
    expect(failed.open[0]?.attempts?.[0]).toMatchObject({
      outcome: "failed",
      summary: "Recover Relay and sidecars failed: Maintenance is busy.",
    });
  });

  it("does not count a repair as run when it joins a sweep that did not run the action (#946)", async () => {
    for (const joined of ["unrelated", "inspect"] as const) {
      const env = await privateEnv();
      const harnessed = repairHarness(env);
      const { service } = harnessed;
      harnessed.joinSweep(joined);
      await service.start();
      await service.observeHealth(RELAY_DOWN());
      await vi.waitFor(() => expect(service.snapshot().open[0]?.attempts).toHaveLength(1));
      await settled(service);
      expect(service.snapshot().open[0]?.attempts?.[0]).toMatchObject({
        outcome: "refused",
        summary: expect.stringContaining("did not run"),
      });
    }
  });

  it("follows autonomy changes made on the Heartbeat page", async () => {
    const env = await privateEnv();
    const { service } = repairHarness(env);
    await service.start();
    const seen: DebugSnapshot[] = [];
    service.subscribe((snapshot) => seen.push(snapshot));
    const policy = { ...DEFAULT_HEARTBEAT_POLICY };
    await service.observeHeartbeat({
      policy,
      lastCompletedRun: null,
    } as unknown as HeartbeatSnapshot);
    expect(seen).toHaveLength(0);
    await service.observeHeartbeat({
      policy: { ...policy, autoHealSidecars: false },
      lastCompletedRun: null,
    } as unknown as HeartbeatSnapshot);
    expect(seen).toHaveLength(1);
  });

  it("says Maintenance is out of reach when the session has no Heartbeat", async () => {
    const env = await privateEnv();
    const { service } = harness(env);
    await service.start();
    await service.observeHealth(RELAY_DOWN());
    expect(service.snapshot().autonomy).toBeNull();
    const caseId = service.snapshot().open[0]?.id ?? "";
    await expect(service.handle({ action: "repair", caseId })).rejects.toThrow(
      "Could not reach Maintenance. Reload the page.",
    );
    await expect(
      service.handle({ action: "autonomy", domain: "disk", enabled: true }),
    ).rejects.toThrow("Could not reach Maintenance. Reload the page.");
  });
});

const SIGNED_OUT = () =>
  health([
    check({
      id: "providers-authenticated",
      group: "providers",
      title: "Providers signed in",
      status: "error",
      summary: "Sign-in expired.",
      deepLink: { kind: "page", id: "providers", label: "Providers" },
    }),
  ]);

const NONE = { resolved: [] };

const JOB_FAILED: IncidentEvent = {
  key: "job:55555555-5555-4555-8555-555555555555",
  subject: { kind: "job", id: "55555555-5555-4555-8555-555555555555" },
  code: "job_failed",
  title: "Scheduled job: Nightly",
  summary: "The last run of this scheduled job failed.",
  observedAt: new Date(T0).toISOString(),
  link: { kind: "page", id: "automations", label: "Scheduled Jobs" },
};

/** Both ladder invariants hold for everything the service currently has on record. */
function expectSound(service: DebuggerService) {
  const snapshot = service.snapshot();
  expect(
    ladderViolations({
      format: DEBUG_STATE_FORMAT,
      revision: snapshot.revision,
      lastHeartbeatRunId: null,
      relayEscalation: snapshot.relayEscalation,
      relayBriefs: [],
      cases: [...snapshot.open, ...snapshot.history],
    }),
  ).toEqual([]);
}

describe("Supervisor ladder", () => {
  it("keeps incidents local by default and sends only a requested case once", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, {}, { relay: true });
    await h.service.start();
    expect(h.service.snapshot().relayEscalation).toBe(false);
    const other = { ...JOB_FAILED, key: "job:other", title: "Other job" };
    h.setReported([JOB_FAILED, other]);
    await h.service.observeEvents("scheduler", [JOB_FAILED, other], NONE);
    const ids = h.service.snapshot().open.map((item) => item.id);
    expect(ids).toHaveLength(2);
    expect(h.service.snapshot().metrics.owners.person).toBe(2);
    expect(h.briefs).toEqual([]);
    h.setRelay(false, true, true);
    await h.service.handle({ action: "escalate", caseId: ids[0] ?? "" });
    expect(h.service.briefCaseOpen(ids)).toBe(false);
    h.setRelay(true);
    await h.advance(1);
    expect(h.briefs).toHaveLength(1);
    expect(h.briefs[0]).toContain(ids[0]);
    expect(h.briefs[0]).not.toContain(ids[1]);
    await h.advance(DEBUG_LIMITS.relayMinutes);
    expect(h.service.snapshot().metrics.owners.person).toBe(2);
    expect(h.briefs).toHaveLength(1);
    expectSound(h.service);
    await h.service.stop();
  });

  it("drops pending automatic reports on upgrade and remembers a later opt-in", async () => {
    const env = await privateEnv();
    const old = repairHarness(env, {}, { relay: false });
    await old.service.start();
    await old.service.handle({ action: "escalation", enabled: true });
    await old.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    const id = old.service.snapshot().open[0]?.id ?? "";
    expect(old.service.briefCaseOpen([id])).toBe(true);
    await old.service.stop();
    const saved = JSON.parse(await readFile(statePath(env), "utf8"));
    await writeFile(statePath(env), JSON.stringify({ ...saved, format: 7 }));

    const upgraded = repairHarness(env, {}, { relay: true });
    await upgraded.service.start();
    expect(upgraded.service.snapshot().open[0]).toMatchObject({ id, owner: "person" });
    expect(upgraded.service.briefCaseOpen([id])).toBe(false);
    expect(upgraded.briefs).toEqual([]);
    await upgraded.service.handle({ action: "escalation", enabled: true });
    await upgraded.service.stop();

    const again = repairHarness(env, {}, { relay: true });
    await again.service.start();
    expect(again.service.snapshot().relayEscalation).toBe(true);
    expect(again.briefs).toEqual([]);
    await again.service.stop();
  });

  it("retries a repair within its budget and backoff, briefs Relay twice, then asks a person", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, {}, { relay: true });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    await h.service.observeHealth(RELAY_DOWN());
    await vi.waitFor(() => expect(h.service.snapshot().open[0]?.attempts).toHaveLength(1));
    await settled(h.service);
    await h.service.climb();
    expect(h.service.snapshot().open[0]).toMatchObject({
      owner: "supervisor",
      next: { action: "repair" },
    });
    expect(h.hasWake()).toBe(true);
    expectSound(h.service);

    // Attempt 2 waits two minutes and attempt 3 ten; then the hourly budget is spent.
    await h.advance(1);
    expect(h.ran).toHaveLength(1);
    await h.advance(2);
    expect(h.ran).toHaveLength(2);
    expect(h.briefs).toHaveLength(0);
    // The third attempt spends the budget, so the same pass hands the case to Relay.
    await h.advance(11);
    expect(h.ran).toHaveLength(3);
    expect(h.briefs).toHaveLength(1);
    const briefed = h.service.snapshot().open[0];
    expect(briefed).toMatchObject({
      owner: "relay",
      next: { action: "await_relay" },
      relay: { briefs: 1 },
    });
    expect(h.briefs[0]).toContain(briefed?.id);
    expect(h.briefs[0]).toContain("code60_incident_repair");
    expect(h.briefs[0]).toContain("relay-health:");
    // A brief carries codes and summaries, never a host path.
    expect(h.briefs[0]).not.toContain(env.HOME);
    expectSound(h.service);

    // Relay gets one more brief when its window passes, and after that a person is asked.
    await h.advance(21);
    expect(h.briefs).toHaveLength(2);
    await h.advance(21);
    expect(h.briefs).toHaveLength(2);
    const asked = h.service.snapshot();
    expect(asked.open[0]).toMatchObject({
      owner: "person",
      next: { action: "await_person" },
      question: { reason: "relay_budget" },
    });
    expect(asked.metrics.owners).toEqual({ supervisor: 0, relay: 0, person: 1 });
    expectSound(h.service);
    // The question stays with the person even after the repair budget refills.
    await h.advance(70);
    expect(h.ran).toHaveLength(3);
    expect(h.service.snapshot().open[0]?.owner).toBe("person");
    await h.service.stop();
    expect(h.hasWake()).toBe(false);
  });

  it("gives Relay tools that probe, repair, ask and close, and nothing outside the catalog", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, { autoHealSidecars: false }, { relay: true });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    await h.service.observeHealth(RELAY_DOWN());
    await h.service.climb();
    // With the repair switched off there is nothing for Code60 to try, so Relay is briefed.
    expect(h.briefs).toHaveLength(1);
    const id = h.service.snapshot().open[0]?.id ?? "";

    const listed = await h.service.tool("code60_incident_list", {});
    expect(listed.incidents).toEqual([
      expect.objectContaining({
        id,
        owner: "relay",
        subject: "relay",
        floor: false,
        briefsLeft: 1,
        repair: {
          id: "heal-relay-and-sidecars",
          label: "Recover Relay and sidecars",
          available: false,
          reason: "Turn on Restart stuck helpers to let Code60 repair this.",
        },
      }),
    ]);
    expect(await h.service.tool("code60_incident_get", { id })).toMatchObject({ outcome: "ok" });
    expect(await h.service.tool("code60_incident_probe", { id })).toMatchObject({
      outcome: "still_failing",
    });
    expect(await h.service.tool("code60_incident_repair", { id })).toMatchObject({
      outcome: "repair_unavailable",
      detail: "Turn on Restart stuck helpers to let Code60 repair this.",
    });
    expect(h.ran).toHaveLength(0);
    await expect(h.service.tool("code60_incident_repair", { id, action: "rm" })).rejects.toThrow(
      "Invalid incident request",
    );
    expect(
      await h.service.tool("code60_incident_get", { id: "00000000-0000-4000-8000-000000000000" }),
    ).toEqual({ outcome: "not_found" });

    // Ask: the case goes to the person with Relay's words, credentials redacted.
    const asked = await h.service.tool("code60_incident_ask", {
      id,
      question: "Turn on Restart stuck helpers. token=abc123",
    });
    expect(asked.outcome).toBe("asked");
    const waiting = h.service.snapshot().open[0];
    expect(waiting).toMatchObject({ owner: "person", question: { reason: "relay_asked" } });
    expect(waiting?.question?.text).toContain("Turn on Restart stuck helpers.");
    expect(waiting?.question?.text).not.toContain("abc123");
    expectSound(h.service);

    // A person hands it back; Relay gets a fresh budget and a new brief.
    const handed = await h.service.handle({ action: "escalate", caseId: id });
    expect(handed.open[0]).toMatchObject({ owner: "relay", relay: { briefs: 1 } });
    expect(handed.open[0]?.question).toBeUndefined();
    expect(h.briefs).toHaveLength(2);

    // With the switch on, Relay's repair runs the catalog action and the fix is Relay's.
    await h.service.handle({ action: "autonomy", domain: "sidecars", enabled: true });
    await settled(h.service);
    h.fixOnRepair();
    const repaired = await h.service.tool("code60_incident_repair", { id });
    expect(repaired.outcome).toBe("resolved");
    const [done] = h.service.snapshot().history;
    expect(done).toMatchObject({ state: "resolved" });
    expect(done?.owner).toBeUndefined();
    expect(done?.attempts?.[0]).toMatchObject({ trigger: "relay", outcome: "resolved" });
    expect(await h.service.tool("code60_incident_close", { id })).toMatchObject({
      outcome: "not_open",
    });
    expectSound(h.service);
  });

  it("closes a case for Relay only when its check passes, and credits Relay", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, { autoHealSidecars: false }, { relay: true });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    await h.service.observeHealth(RELAY_DOWN());
    await h.service.climb();
    const id = h.service.snapshot().open[0]?.id ?? "";
    expect(await h.service.tool("code60_incident_close", { id })).toMatchObject({
      outcome: "still_failing",
    });
    h.setHealth(RELAY_OK());
    expect(await h.service.tool("code60_incident_close", { id })).toMatchObject({
      outcome: "resolved",
    });
    expect(h.service.snapshot().history[0]).toMatchObject({ resolution: "relay" });
    expect(h.service.snapshot().metrics).toMatchObject({ fixedByRelay: 1, autonomousRate: 1 });
  });

  it("sends a floor item straight to a person and checks it again by itself", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, {}, { relay: true });
    h.setHealth(SIGNED_OUT());
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    await h.service.observeHealth(SIGNED_OUT());
    const item = h.service.snapshot().open[0];
    expect(item).toMatchObject({
      floor: true,
      owner: "person",
      question: { reason: "floor", text: "Only you can do this step. Open Providers." },
    });
    expect(h.briefs).toHaveLength(0);
    await expect(h.service.handle({ action: "escalate", caseId: item?.id ?? "" })).rejects.toThrow(
      "Relay cannot do this step. Follow the next step shown.",
    );
    expectSound(h.service);

    // Still signed out at the next look: the case stays and the next look moves on.
    const firstLook = item?.next?.by ?? "";
    await h.advance(16);
    expect(h.service.snapshot().open[0]?.next?.by.localeCompare(firstLook)).toBe(1);
    // The person signs in. Nobody presses anything; the next look closes the case.
    h.setHealth(health([check({ id: "providers-authenticated", status: "healthy" })]));
    await h.advance(16);
    expect(h.service.snapshot().open).toHaveLength(0);
    expect(h.service.snapshot().history[0]).toMatchObject({ resolution: "cleared" });
  });

  it("opens a case for a failure its reporter pushes, and clears it only when the reporter saw it end", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, {}, { relay: true });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    await h.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    const item = h.service.snapshot().open[0];
    expect(item).toMatchObject({
      title: "Scheduled job: Nightly",
      subject: { kind: "job" },
      owner: "relay",
      relay: { briefs: 1 },
    });
    expect(h.briefs[0]).toContain("job_failed");
    // The same failure again changes nothing, and another reporter cannot clear it.
    const revision = h.service.snapshot().revision;
    await h.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    await h.service.observeEvents("runs", [], { resolved: [JOB_FAILED.key] });
    expect(h.service.snapshot().revision).toBe(revision);
    // The failure leaving the reporter's window proves nothing: the case stays open.
    await h.service.observeEvents("scheduler", [], NONE);
    expect(h.service.snapshot().revision).toBe(revision);
    // Relay's probe and close ask the reporter, which still has the failure.
    h.setReported([JOB_FAILED]);
    expect(await h.service.tool("code60_incident_probe", { id: item?.id })).toMatchObject({
      outcome: "still_failing",
    });
    expect(await h.service.tool("code60_incident_close", { id: item?.id })).toMatchObject({
      outcome: "still_failing",
    });

    // A later good run ends it, and Relay's close finds that out by asking.
    h.setReported([], [JOB_FAILED.key]);
    expect(await h.service.tool("code60_incident_close", { id: item?.id })).toMatchObject({
      outcome: "resolved",
    });
    expect(h.service.snapshot().open).toHaveLength(0);
    expect(h.service.snapshot().history[0]).toMatchObject({ resolution: "relay" });
  });

  it("lets Relay run a failed job again once, only while Retry failed work is on", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, {}, { relay: true });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    h.setReported([JOB_FAILED]);
    await h.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    const id = h.service.snapshot().open[0]?.id;
    // The switch starts off: the Supervisor did not retry, and Relay is told why it may not.
    expect(h.service.snapshot().autonomy?.retries).toBe(false);
    expect(h.service.snapshot().open[0]).toMatchObject({ owner: "relay" });
    expect(await h.service.tool("code60_incident_repair", { id })).toMatchObject({
      outcome: "repair_unavailable",
      detail: "Turn on Retry failed work to let Code60 repair this.",
    });
    expect(h.restarted).toEqual([]);

    await h.service.handle({ action: "autonomy", domain: "retries", enabled: true });
    await settled(h.service);
    // Switching it on starts nothing by itself: the retry is Relay's step.
    expect(h.restarted).toEqual([]);
    expect(await h.service.tool("code60_incident_repair", { id })).toMatchObject({
      outcome: "retry_started",
      incident: { attempts: [{ repair: "rerun-job", outcome: "started" }] },
    });
    expect(h.restarted).toEqual([`rerun-job:${JOB_FAILED.subject.id}`]);
    // One retry for a failure: a second is refused, for Relay and for a person.
    expect(await h.service.tool("code60_incident_repair", { id })).toMatchObject({
      outcome: "repair_unavailable",
      detail: "Code60 already tried this once for this failure.",
    });
    await expect(h.service.handle({ action: "repair", caseId: id ?? "" })).rejects.toThrow(
      "already tried this once",
    );
    expect(h.restarted).toHaveLength(1);
    expectSound(h.service);
    // The run that was started succeeds: the case clears, and Relay gets the credit.
    await h.service.observeEvents("scheduler", [], { resolved: [JOB_FAILED.key] });
    expect(h.service.snapshot().history[0]).toMatchObject({ resolution: "relay" });
  });

  it("lets Relay install a missing connected provider once, never on the Supervisor's own step", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, { autoRetryFailedWork: true }, { relay: true });
    const missing = health([
      check({
        id: "providers-installed",
        title: "Installed providers",
        status: "error",
        targets: [
          {
            id: "codex",
            label: "Codex",
            status: "error",
            summary: "Enabled in setup, but executable was not found on PATH.",
            checkedAt: new Date(T0).toISOString(),
            running: false,
            canRun: true,
          },
        ],
      }),
    ]);
    h.setHealth(missing);
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    await h.service.observeHealth(missing);
    await settled(h.service);
    const id = h.service.snapshot().open[0]?.id;
    // A missing provider is no floor item: it climbs to Relay, and the Supervisor installs nothing.
    expect(h.service.snapshot().open[0]).toMatchObject({ owner: "relay" });
    expect(h.service.snapshot().open[0]?.floor).toBeUndefined();
    expect(h.restarted).toEqual([]);
    // A setup attempt already running refuses it, and a refusal keeps the one try.
    h.refuseWith("Another provider setup attempt is running.");
    expect(await h.service.tool("code60_incident_repair", { id })).toMatchObject({
      incident: { attempts: [{ repair: "install-provider", outcome: "refused" }] },
    });
    h.refuseWith(undefined);
    expect(await h.service.tool("code60_incident_repair", { id })).toMatchObject({
      outcome: "retry_started",
      incident: {
        attempts: [
          { repair: "install-provider", outcome: "started" },
          { repair: "install-provider", outcome: "refused" },
        ],
      },
    });
    // The provider comes from the case, never from Relay.
    expect(h.restarted).toEqual(["install-provider:codex"]);
    expect(await h.service.tool("code60_incident_repair", { id })).toMatchObject({
      outcome: "repair_unavailable",
      detail: "Code60 already tried this once for this failure.",
    });
    expect(h.restarted).toHaveLength(1);
    expectSound(h.service);
  });

  it("records a retry that could not start, and offers none for a job that could not start", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, { autoRetryFailedWork: true }, { relay: true });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    h.setReported([JOB_FAILED]);
    await h.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    const id = h.service.snapshot().open[0]?.id;
    h.failWith(new Error("The scheduler is not running."));
    expect(await h.service.tool("code60_incident_repair", { id })).toMatchObject({
      outcome: "still_failing",
      incident: { attempts: [{ repair: "rerun-job", outcome: "failed" }] },
    });
    const blocked = { ...JOB_FAILED, key: "job:blocked", code: "job_blocked" as const };
    await h.service.observeEvents("scheduler", [JOB_FAILED, blocked], NONE);
    const other = h.service
      .snapshot()
      .open.find((item) => item.symptoms[0]?.summary && item.id !== id);
    expect(await h.service.tool("code60_incident_get", { id: other?.id })).toMatchObject({
      incident: { repair: null },
    });
  });

  it("clears a pushed failure whose subject is gone", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, {}, { relay: false });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    await h.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    await h.service.observeEvents("scheduler", [], { resolved: [], subjects: new Set(["other"]) });
    expect(h.service.snapshot().open).toHaveLength(0);
    expect(h.service.snapshot().history[0]).toMatchObject({ resolution: "cleared" });
  });

  it("waits for a busy Relay and briefs it as soon as it frees up (#807)", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, {}, { relay: false });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    h.setRelay(false, true, true);
    h.service.relayChanged();
    await h.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    // Busy well past the Relay window: the case stays with Relay, unbriefed.
    await h.advance(DEBUG_LIMITS.relayMinutes + 30);
    expect(h.service.snapshot().open[0]).toMatchObject({
      owner: "relay",
      next: { action: "brief_relay" },
    });
    expect(h.briefs).toHaveLength(0);
    // Relay frees up: the change alone runs a pass, without waiting for the ladder's timer.
    h.setRelay(true);
    h.service.relayChanged();
    await vi.waitFor(() =>
      expect(h.service.snapshot().open[0]).toMatchObject({
        owner: "relay",
        next: { action: "await_relay" },
      }),
    );
    expect(h.briefs).toHaveLength(1);
    expectSound(h.service);
    // The snapshot changes before the queued pass finishes writing its state.
    await h.service.stop();
  });

  it("goes to a person when Relay is off, unreachable or refuses the brief", async () => {
    const env = await privateEnv();
    const h = repairHarness(env, {}, { relay: false });
    await h.service.start();
    await h.service.handle({ action: "escalation", enabled: true });
    await h.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    expect(h.service.snapshot()).toMatchObject({ relayEscalation: true, relayReady: false });
    expect(h.service.snapshot().open[0]).toMatchObject({
      owner: "relay",
      next: { action: "brief_relay" },
    });
    // Ready but not accepting (a person's work came first): the brief is offered again later.
    h.setRelay(true, false);
    await h.advance(5);
    expect(h.service.snapshot().open[0]?.next?.action).toBe("brief_relay");
    h.setRelay(false);
    await h.advance(21);
    expect(h.service.snapshot().open[0]).toMatchObject({
      owner: "person",
      question: {
        reason: "relay_unavailable",
        text: "Code60 could not repair this, and Relay could not be reached. Open Scheduled Jobs.",
      },
    });
    expect(h.briefs).toHaveLength(0);
    // A brief still waiting in Relay's mailbox is dropped now: the person holds the case.
    const handed = h.service.snapshot().open[0]?.id ?? "";
    expect(h.service.briefCaseOpen([handed])).toBe(false);
    await h.service.briefCounted([handed]);
    expect(h.service.snapshot().open[0]).toMatchObject({ owner: "person" });
    expectSound(h.service);

    // Switched off: a new failure never waits for Relay, and the setting survives a restart.
    h.setRelay(true);
    const off = await h.service.handle({ action: "escalation", enabled: false });
    expect(off.relayEscalation).toBe(false);
    await h.service.observeEvents(
      "runs",
      [{ ...JOB_FAILED, key: "run:r1", subject: { kind: "run", id: "r1" }, code: "run_failed" }],
      NONE,
    );
    const run = h.service.snapshot().open.find((entry) => entry.subject.kind === "run");
    expect(run).toMatchObject({ owner: "person", question: { reason: "relay_off" } });
    expect(h.briefs).toHaveLength(0);
    await h.service.stop();

    const again = repairHarness(env, {}, { relay: true });
    await again.service.start();
    expect(again.service.snapshot().relayEscalation).toBe(false);
    expectSound(again.service);
  });

  it("keeps the daily budget of Relay turns across a restart", async () => {
    const env = await privateEnv();
    const first = repairHarness(env, {}, { relay: true });
    await first.service.start();
    await first.service.handle({ action: "escalation", enabled: true });
    await first.service.stop();
    const saved = JSON.parse(await readFile(statePath(env), "utf8"));
    saved.relayBriefs = Array(DEBUG_LIMITS.relayDailyBriefs).fill(new Date(T0).toISOString());
    await writeFile(statePath(env), JSON.stringify(saved));

    const again = repairHarness(env, {}, { relay: true });
    await again.service.start();
    again.setReported([JOB_FAILED]);
    await again.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    expect(again.service.snapshot().open[0]).toMatchObject({ owner: "relay" });
    await again.advance(DEBUG_LIMITS.relayMinutes + 1);
    expect(again.briefs).toEqual([]);
    expect(again.service.snapshot().open[0]).toMatchObject({
      owner: "person",
      question: { reason: "relay_daily_budget" },
    });
    // A day later the spent turns no longer count, so a new failure reaches Relay.
    await again.advance(24 * 60);
    const other = { ...JOB_FAILED, key: "job:other", subject: { kind: "job" as const, id: "o" } };
    again.setReported([JOB_FAILED, other]);
    await again.service.observeEvents("scheduler", [JOB_FAILED, other], NONE);
    await again.advance(1);
    expect(again.briefs).toHaveLength(1);
    expectSound(again.service);
    await again.service.stop();
  });

  it("leaves out the workflow and Factory cases an earlier Code60 saved, and keeps the rest", async () => {
    const env = await privateEnv();
    const first = repairHarness(env, {}, { relay: true });
    await first.service.start();
    await first.service.handle({ action: "escalation", enabled: true });
    await first.service.observeEvents("scheduler", [JOB_FAILED], NONE);
    const kept = first.service.snapshot().open[0]?.id;
    await first.service.stop();
    const saved = JSON.parse(await readFile(statePath(env), "utf8"));
    const old = (kind: string, code: string, id: string) => ({
      ...saved.cases[0],
      id,
      signature: `${kind}|old`,
      subject: { kind, id: "old" },
      symptoms: saved.cases[0].symptoms.map((symptom: object) => ({ ...symptom, code })),
    });
    await writeFile(
      statePath(env),
      JSON.stringify({
        ...saved,
        format: 8,
        workflowQuestions: true,
        cases: [
          old("workflow", "workflow_failed", RUN_A),
          ...saved.cases,
          old("spec", "factory_attention", RUN_B),
        ],
      }),
    );

    const again = repairHarness(env, {}, { relay: true });
    await again.service.start();
    const restored = again.service.snapshot();
    expect(restored.storageWarning).toBeNull();
    expect(restored.open.map((item) => item.id)).toEqual([kept]);
    // Format 8 already kept the choice about reports by itself.
    expect(restored.relayEscalation).toBe(true);
    await again.service.handle({ action: "escalation", enabled: false });
    const written = JSON.parse(await readFile(statePath(env), "utf8"));
    expect(written.format).toBe(DEBUG_STATE_FORMAT);
    expect(written).not.toHaveProperty("workflowQuestions");
    expect(written.cases).toHaveLength(1);
    await again.service.stop();
  });

  it("reads a format 1 state and puts its open cases on the ladder", async () => {
    const env = await privateEnv();
    const first = repairHarness(env, { autoHealSidecars: false });
    await first.service.start();
    await first.service.observeHealth(RELAY_DOWN());
    await first.service.stop();
    const saved = JSON.parse(await readFile(statePath(env), "utf8"));
    const { relayEscalation: _on, relayBriefs: _briefs, ...legacy } = saved;
    legacy.format = 1;
    legacy.cases = legacy.cases.map(
      ({ owner: _owner, next: _next, ...item }: Record<string, unknown>) => item,
    );
    await writeFile(statePath(env), JSON.stringify(legacy));

    const second = repairHarness(env, { autoHealSidecars: false }, { relay: true });
    await second.service.start();
    const restored = second.service.snapshot();
    expect(restored.storageWarning).toBeNull();
    expect(restored.open).toHaveLength(1);
    expect(restored.open[0]?.owner).toBe("person");
    expect(second.briefs).toEqual([]);
    expectSound(second.service);
    expect(JSON.parse(await readFile(statePath(env), "utf8")).format).toBe(DEBUG_STATE_FORMAT);
  });
});
