import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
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
} from "../bridge/index.js";
import { code60Paths, privateDirectory } from "../platform/index.js";
import { DebuggerService } from "./debugger.js";

const roots: string[] = [];
afterEach(async () => {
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
  const service = new DebuggerService({
    env,
    now: () => {
      clock += 60_000;
      return new Date(clock);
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
  return {
    service,
    scopes,
    inspections: () => inspections,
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
function repairHarness(env: NodeJS.ProcessEnv, policyOverrides: Partial<HeartbeatPolicy> = {}) {
  let clock = T0;
  let policy: HeartbeatPolicy = { ...DEFAULT_HEARTBEAT_POLICY, ...policyOverrides };
  let current = RELAY_DOWN();
  let fixes = false;
  let status: HeartbeatActionRecord["status"] = "remediated";
  let failure: Error | undefined;
  let runs = 0;
  const ran: HeartbeatActionId[][] = [];
  const policies: HeartbeatPolicy[] = [];
  const service = new DebuggerService({
    env,
    now: () => {
      clock += 60_000;
      return new Date(clock);
    },
    runHealthCheck: async () => current,
    inspectHeartbeat: async () => heartbeat(null),
    runHeartbeatActions: async (actionIds) => {
      ran.push([...actionIds]);
      if (failure) throw failure;
      if (fixes) current = RELAY_OK();
      runs++;
      const actionId = actionIds[0] ?? "runtime-self-heal";
      const run: HeartbeatRunRecord = {
        ...sweep(`44444444-4444-4444-8444-${String(runs).padStart(12, "0")}`, false),
        trigger: "debugger",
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
  return {
    service,
    ran,
    policies,
    fixOnRepair() {
      fixes = true;
    },
    setStatus(next: HeartbeatActionRecord["status"]) {
      status = next;
    },
    failWith(error: Error | undefined) {
      failure = error;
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
      "Turn on Restart sidecars to let Code60 repair this.",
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
