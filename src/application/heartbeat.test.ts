import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEBUG_STATE_FORMAT,
  DEFAULT_HEARTBEAT_POLICY,
  type DebugPersistedState,
  type HealthSnapshot,
} from "../bridge/index.js";
import { defaultDeps } from "../core/index.js";
import { applyDebugObservations, heartbeatObservations } from "../debugger/index.js";
import { type HeartbeatPorts, HeartbeatService } from "./heartbeat.js";

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function makeStateEnv() {
  const dir = await mkdtemp(join(tmpdir(), "code60-hb-svc-"));
  tempDirs.push(dir);
  return { XDG_STATE_HOME: dir };
}

function healthyHealthSnapshot(): HealthSnapshot {
  return {
    revision: 1,
    generatedAt: "2026-11-27T12:00:00.000Z",
    runningCount: 0,
    environment: {
      collectedAt: "2026-11-27T12:00:00.000Z",
      code60Version: "0.5.0-beta",
      installMode: "source",
      osName: "macOS",
      platform: "darwin",
      arch: "arm64",
      osRelease: "24.0.0",
      cpuCores: 8,
      cpuModel: "Apple",
      freeMemoryBytes: 8_000_000_000,
      totalMemoryBytes: 16_000_000_000,
      uptimeSeconds: 3600,
      timeZone: "UTC",
      localTimeIso: "2026-11-27T12:00:00.000Z",
      nodeVersion: "v24.22.0",
      acpProtocol: "1",
      mcpProtocol: "2025-03-26",
      databaseSchema: "5",
      runRecordFormat: "1",
      embeddingModelId: null,
      onnxRuntime: null,
      shell: "/bin/zsh",
      pathRecovered: true,
      databaseConnected: true,
      openProjectCount: 0,
      activeWorkerCount: 0,
      webServerEnabled: false,
      requirePairing: false,
      host: {
        hostname: "localhost",
        localAddresses: [],
        primaryPrivateIPv4: null,
        proxyConfigured: false,
        proxySummary: null,
        backendOrigin: null,
        stateRoot: "/tmp",
        databaseLabel: null,
      },
    },
    checks: [
      {
        id: "backend-connection",
        group: "services",
        title: "Backend connection",
        question: "Is backend reachable?",
        mode: "passive",
        status: "healthy",
        summary: "Connected",
        checkedAt: "2026-11-27T12:00:00.000Z",
        running: false,
      },
    ],
  };
}

function makePorts(
  env: Readonly<NodeJS.ProcessEnv>,
  overrides: Partial<HeartbeatPorts> = {},
): HeartbeatPorts {
  let pausedAll = false;
  let block: {
    reason: "leftover_agent" | "persistence_failed";
    executionId: string | null;
    runId: string | null;
  } | null = null;
  return {
    env,
    deps: defaultDeps(),
    now: () => new Date("2026-11-27T12:00:00.000Z"),
    tempDir: () => env.XDG_STATE_HOME ?? tmpdir(),
    runPassiveHealthCheck: async () => healthyHealthSnapshot(),
    probeVolumes: async (inputs) =>
      inputs.map((i) => ({
        id: i.id,
        label: i.label,
        path: i.path,
        availableBytes: 20 * 1024 ** 3,
        totalBytes: 100 * 1024 ** 3,
        freePercent: 20,
      })),
    scheduler: {
      status: () => ({
        version: 1,
        appVersion: "0.5.0-beta",
        pid: process.pid,
        startedAt: "2026-11-27T10:00:00.000Z",
        revision: 1,
        pausedAll,
        block,
        activeExecutionId: null,
        activeExecutionIds: [],
      }),
      executionCount: () => 5,
      listEnabledJobs: () => [],
      resolveBlock: async () => {
        block = null;
        return true;
      },
      pauseAll: async () => {
        pausedAll = true;
      },
      resumeAll: async () => {
        pausedAll = false;
      },
    },
    runtime: {
      repoPaths: () => [],
      pinnedWorktreesAndRuns: () => ({ worktrees: new Set(), runIds: new Set() }),
      inspectWedgedRuns: () => [],
      recoverWedgedRun: async () => true,
      healRuntime: async () => ({
        restartedSidecars: 0,
        sidecarIssues: [],
        relayReconnected: false,
        relayError: null,
      }),
    },
    ...overrides,
  };
}

describe("HeartbeatService", () => {
  it("runs a manual sweep, records initiation/termination/duration, persists state, and emits updates", async () => {
    const env = await makeStateEnv();
    let tick = Date.parse("2026-11-27T12:00:00.000Z");
    const service = new HeartbeatService(
      makePorts(env, {
        now: () => {
          tick += 50;
          return new Date(tick);
        },
      }),
    );
    const updates = vi.fn();
    service.subscribe(updates);
    await service.start();

    const snap = await service.handle({ action: "run", mode: "maintain" });
    expect(snap.running).toBe(false);
    expect(snap.lastCompletedRun).not.toBeNull();
    expect(snap.lastCompletedRun?.trigger).toBe("manual");
    expect(snap.lastCompletedRun?.startedAt).toBeTruthy();
    expect(snap.lastCompletedRun?.endedAt).toBeTruthy();
    expect((snap.lastCompletedRun?.durationMs ?? 0) > 0).toBe(true);
    expect(snap.lastCompletedRun?.actions).toHaveLength(8);
    expect(updates).toHaveBeenCalled();

    const redacted = service.redactedStatus();
    expect(redacted.lastRun?.status).toBe("healthy");
    expect(redacted.lastRun?.startedAt).toBe(snap.lastCompletedRun?.startedAt);

    await service.stop();

    const reloaded = new HeartbeatService(makePorts(env));
    await reloaded.start();
    expect(reloaded.snapshot().recentRuns).toHaveLength(1);
    expect(reloaded.snapshot().lastCompletedRun?.id).toBe(snap.lastCompletedRun?.id);
    await reloaded.stop();
  });

  it("applies 2 GiB pause and 4 GiB hysteresis resume without overriding manual pause", async () => {
    const env = await makeStateEnv();
    let availableBytes = 1 * 1024 ** 3;
    let pausedAll = false;
    const pauseAll = vi.fn(async () => {
      pausedAll = true;
    });
    const resumeAll = vi.fn(async () => {
      pausedAll = false;
    });

    const service = new HeartbeatService(
      makePorts(env, {
        probeVolumes: async (inputs) =>
          inputs.map((i) => ({
            id: i.id,
            label: i.label,
            path: i.path,
            availableBytes,
            totalBytes: 100 * 1024 ** 3,
            freePercent: Math.round((availableBytes / (100 * 1024 ** 3)) * 100),
          })),
        scheduler: {
          status: () => ({
            version: 1,
            appVersion: "0.5.0-beta",
            pid: process.pid,
            startedAt: "2026-11-27T10:00:00.000Z",
            revision: 1,
            pausedAll,
            block: null,
            activeExecutionId: null,
            activeExecutionIds: [],
          }),
          executionCount: () => 10,
          listEnabledJobs: () => [],
          resolveBlock: async () => true,
          pauseAll,
          resumeAll,
        },
      }),
    );
    await service.start();

    const pausedSnap = await service.handle({ action: "run", mode: "maintain" });
    expect(pauseAll).toHaveBeenCalledTimes(1);
    expect(pausedSnap.lowDiskPausedByHeartbeat).toBe(true);

    availableBytes = 3 * 1024 ** 3;
    await service.handle({ action: "run", mode: "maintain" });
    expect(resumeAll).not.toHaveBeenCalled();

    availableBytes = 5 * 1024 ** 3;
    const resumedSnap = await service.handle({ action: "run", mode: "maintain" });
    expect(resumeAll).toHaveBeenCalledTimes(1);
    expect(resumedSnap.lowDiskPausedByHeartbeat).toBe(false);
    await service.stop();
  });

  it("keeps the low-disk pause and claims no recovery while every reading is unknown (#944)", async () => {
    const env = await makeStateEnv();
    let availableBytes: number | null = 1 * 1024 ** 3;
    let pausedAll = false;
    const pauseAll = vi.fn(async () => {
      pausedAll = true;
    });
    const resumeAll = vi.fn(async () => {
      pausedAll = false;
    });
    const service = new HeartbeatService(
      makePorts(env, {
        probeVolumes: async (inputs) =>
          inputs.map((i) => ({
            id: i.id,
            label: i.label,
            path: i.path,
            availableBytes,
            totalBytes: availableBytes === null ? null : 100 * 1024 ** 3,
            freePercent: null,
          })),
        scheduler: {
          status: () => ({
            version: 1,
            appVersion: "0.5.0-beta",
            pid: process.pid,
            startedAt: "2026-11-27T10:00:00.000Z",
            revision: 1,
            pausedAll,
            block: null,
            activeExecutionId: null,
            activeExecutionIds: [],
          }),
          executionCount: () => 10,
          listEnabledJobs: () => [],
          resolveBlock: async () => true,
          pauseAll,
          resumeAll,
        },
      }),
    );
    await service.start();
    await service.handle({ action: "run", mode: "maintain" });
    expect(pauseAll).toHaveBeenCalledTimes(1);

    availableBytes = null;
    const unknownSnap = await service.handle({ action: "run", mode: "maintain" });
    expect(resumeAll).not.toHaveBeenCalled();
    expect(unknownSnap.lowDiskPausedByHeartbeat).toBe(true);
    expect(JSON.stringify(unknownSnap)).not.toContain("low_disk_resumed");

    availableBytes = 5 * 1024 ** 3;
    const resumedSnap = await service.handle({ action: "run", mode: "maintain" });
    expect(resumeAll).toHaveBeenCalledTimes(1);
    expect(resumedSnap.lowDiskPausedByHeartbeat).toBe(false);
    await service.stop();
  });

  describe("low-disk resume with unreadable paths (#1097)", () => {
    const GiB = 1024 ** 3;
    type Readings = { state: number | null; tmp: number | null };

    /**
     * A started service over the state and temp volumes, already paused by Heartbeat after one
     * maintain run on `initial`; null means unreadable. `run` sets new readings and runs again.
     */
    async function pausedService(
      initial: Readings = { state: 1 * GiB, tmp: 1 * GiB },
      { schedulerPaused = false } = {},
    ) {
      const env = await makeStateEnv();
      const ctl = {
        readings: initial,
        pausedAll: schedulerPaused,
        block: null as {
          reason: "leftover_agent";
          executionId: string | null;
          runId: string | null;
        } | null,
      };
      const pauseAll = vi.fn(async () => {
        ctl.pausedAll = true;
      });
      const resumeAll = vi.fn(async () => {
        ctl.pausedAll = false;
      });
      const service = new HeartbeatService(
        makePorts(env, {
          probeVolumes: async (inputs) =>
            inputs.map((i) => {
              const availableBytes = i.id === "state" ? ctl.readings.state : ctl.readings.tmp;
              return {
                id: i.id,
                label: i.label,
                path: i.path,
                availableBytes,
                totalBytes: availableBytes === null ? null : 100 * GiB,
                freePercent: null,
              };
            }),
          scheduler: {
            status: () => ({
              version: 1,
              appVersion: "0.5.0-beta",
              pid: process.pid,
              startedAt: "2026-11-27T10:00:00.000Z",
              revision: 1,
              pausedAll: ctl.pausedAll,
              ...(ctl.pausedAll && schedulerPaused ? { pausedFor: "low_disk" as const } : {}),
              block: ctl.block,
              activeExecutionId: null,
              activeExecutionIds: [],
            }),
            executionCount: () => 10,
            listEnabledJobs: () => [],
            resolveBlock: async () => false,
            pauseAll,
            resumeAll,
          },
        }),
      );
      await service.start();
      const first = await service.handle({ action: "run", mode: "maintain" });
      expect(first.lowDiskPausedByHeartbeat).toBe(true);
      expect(pauseAll).toHaveBeenCalledTimes(schedulerPaused ? 0 : 1);
      const run = async (readings: Readings) => {
        ctl.readings = readings;
        const snap = await service.handle({ action: "run", mode: "maintain" });
        const disk = snap.lastCompletedRun?.actions.find(
          (a) => a.actionId === "disk-pressure-guard",
        );
        return { snap, disk };
      };
      const statePath = join(env.XDG_STATE_HOME, "code60", "heartbeat", "state.json");
      const saved = async () => JSON.parse(await readFile(statePath, "utf8"));
      return { env, ctl, service, run, saved, statePath, pauseAll, resumeAll };
    }

    it("resumes when every known reading clears 4 GiB and a path that did not cause the pause is unreadable", async () => {
      const h = await pausedService({ state: 1 * GiB, tmp: 20 * GiB });
      expect((await h.saved()).lowDiskPauseVolumeIds).toEqual(["state"]);
      const { snap, disk } = await h.run({ state: 50 * GiB, tmp: null });
      expect(h.resumeAll).toHaveBeenCalledTimes(1);
      expect(snap.lowDiskPausedByHeartbeat).toBe(false);
      expect(disk?.status).toBe("remediated");
      expect((await h.saved()).lowDiskPauseVolumeIds).toEqual([]);
      await h.service.stop();
    });

    it("stays paused and names the unreadable path when a known reading is under 4 GiB", async () => {
      const h = await pausedService();
      const { snap, disk } = await h.run({ state: 3 * GiB, tmp: null });
      expect(h.resumeAll).not.toHaveBeenCalled();
      expect(snap.lowDiskPausedByHeartbeat).toBe(true);
      expect(disk?.status).toBe("warning");
      expect(disk?.summary).toBe(
        "Scheduled Jobs stay paused. Code60 state volume has under 4 GiB free. Free space could not be read on Temporary volume.",
      );
      await h.service.stop();
    });

    it("stays paused when no reading is known at all", async () => {
      const h = await pausedService();
      const { snap, disk } = await h.run({ state: null, tmp: null });
      expect(h.resumeAll).not.toHaveBeenCalled();
      expect(snap.lowDiskPausedByHeartbeat).toBe(true);
      expect(disk?.status).not.toBe("passed");
      await h.service.stop();
    });

    it("says why jobs stay paused instead of calling disk headroom healthy", async () => {
      const h = await pausedService();
      const { disk } = await h.run({ state: null, tmp: null });
      expect(disk?.summary).not.toContain("healthy");
      expect(disk?.summary).toBe(
        "Scheduled Jobs stay paused. Free space could not be read on Code60 state volume, Temporary volume.",
      );
      const finding = disk?.findings.find((f) => f.title.includes("still paused"));
      expect(finding).toMatchObject({
        code: "low_disk_warning",
        severity: "warning",
        audience: "user",
        count: 2,
      });
      await h.service.stop();
    });

    it("keeps holding while the volume that caused the pause is unreadable, then resumes once it recovers", async () => {
      const h = await pausedService({ state: 1 * GiB, tmp: 20 * GiB });
      const held = await h.run({ state: null, tmp: 50 * GiB });
      expect(h.resumeAll).not.toHaveBeenCalled();
      expect(held.snap.lowDiskPausedByHeartbeat).toBe(true);
      expect(held.disk?.summary).toBe(
        "Scheduled Jobs stay paused. Free space could not be read on Code60 state volume, which Heartbeat has not yet seen back above 4 GiB.",
      );
      const resumed = await h.run({ state: 5 * GiB, tmp: 50 * GiB });
      expect(h.resumeAll).toHaveBeenCalledTimes(1);
      expect(resumed.snap.lowDiskPausedByHeartbeat).toBe(false);
      await h.service.stop();
    });

    it("reports the critical low-space finding, not the hold warning, when a readable volume drops below 2 GiB during a held pause", async () => {
      const h = await pausedService();
      await h.run({ state: 3 * GiB, tmp: null });
      const { disk } = await h.run({ state: 1 * GiB, tmp: null });
      expect(h.resumeAll).not.toHaveBeenCalled();
      expect(disk?.status).toBe("escalated");
      expect(disk?.findings).toHaveLength(1);
      expect(disk?.findings[0]).toMatchObject({
        code: "low_disk_warning",
        severity: "error",
        title: "Low disk space on Code60 state volume",
      });
      await h.service.stop();
    });

    it("lets go of the pause and its volumes when the user resumes by hand, even with a path unreadable", async () => {
      const h = await pausedService();
      h.ctl.pausedAll = false;
      const { snap, disk } = await h.run({ state: 50 * GiB, tmp: null });
      expect(snap.lowDiskPausedByHeartbeat).toBe(false);
      expect(disk?.status).toBe("passed");
      expect((await h.saved()).lowDiskPauseVolumeIds).toEqual([]);
      // A later pause by the user is theirs: Heartbeat neither resumes it nor explains it.
      h.ctl.pausedAll = true;
      const later = await h.run({ state: 50 * GiB, tmp: null });
      expect(h.resumeAll).not.toHaveBeenCalled();
      expect(later.disk?.status).toBe("passed");
      await h.service.stop();
    });

    it("holds and says the scheduler is blocked when every reading recovers while a block is set", async () => {
      const h = await pausedService();
      h.ctl.block = { reason: "leftover_agent", executionId: null, runId: null };
      const { snap, disk } = await h.run({ state: 50 * GiB, tmp: 50 * GiB });
      expect(h.resumeAll).not.toHaveBeenCalled();
      expect(snap.lowDiskPausedByHeartbeat).toBe(true);
      expect(disk?.status).toBe("warning");
      expect(disk?.summary).toBe(
        "Scheduled Jobs stay paused. Free space is back above 4 GiB; Heartbeat resumes them on its next maintenance run once the scheduler is not blocked.",
      );
      await h.service.stop();
    });

    it("loads saved state written before the paused-volume list existed", async () => {
      const h = await pausedService();
      await h.service.stop();
      const { lowDiskPauseVolumeIds: _ids, ...older } = await h.saved();
      expect(older).not.toHaveProperty("lowDiskPauseVolumeIds");
      await writeFile(h.statePath, JSON.stringify(older), { mode: 0o600 });
      const reopened = new HeartbeatService(makePorts(h.env));
      const snap = await reopened.handle({ action: "snapshot" });
      expect(snap.storageWarning).toBeNull();
      expect(snap.lowDiskPausedByHeartbeat).toBe(true);
      // The next save writes the field, empty because the older build never recorded it.
      await reopened.handle({ action: "updatePolicy", policy: snap.policy });
      expect((await h.saved()).lowDiskPauseVolumeIds).toEqual([]);
      await reopened.stop();
    });

    it("keeps holding when a volume seen between 2 and 4 GiB during the pause becomes unreadable", async () => {
      const h = await pausedService({ state: 1 * GiB, tmp: 20 * GiB });
      await h.run({ state: 50 * GiB, tmp: 3 * GiB });
      expect((await h.saved()).lowDiskPauseVolumeIds).toEqual(["state", "tmp"]);
      const held = await h.run({ state: 50 * GiB, tmp: null });
      expect(h.resumeAll).not.toHaveBeenCalled();
      expect(held.snap.lowDiskPausedByHeartbeat).toBe(true);
      expect(held.disk?.summary).toContain("could not be read on Temporary volume");
      await h.run({ state: 50 * GiB, tmp: 5 * GiB });
      expect(h.resumeAll).toHaveBeenCalledTimes(1);
      await h.service.stop();
    });

    it("seeds the list from short and unreadable volumes when taking over a scheduler low-disk pause", async () => {
      const h = await pausedService({ state: 3 * GiB, tmp: null }, { schedulerPaused: true });
      expect((await h.saved()).lowDiskPauseVolumeIds).toEqual(["state", "tmp"]);
      // The temp volume was unreadable at takeover, so it may be the full one.
      const held = await h.run({ state: 50 * GiB, tmp: null });
      expect(h.resumeAll).not.toHaveBeenCalled();
      expect(held.snap.lowDiskPausedByHeartbeat).toBe(true);
      await h.run({ state: 50 * GiB, tmp: 5 * GiB });
      expect(h.resumeAll).toHaveBeenCalledTimes(1);
      await h.service.stop();
    });
  });

  it("auto-clears verified leftover_agent scheduler block and persists updated policy", async () => {
    const env = await makeStateEnv();
    let block: { reason: "leftover_agent"; executionId: string; runId: string } | null = {
      reason: "leftover_agent",
      executionId: "00000000-0000-4000-8000-000000000001",
      runId: "auto-1",
    };
    const resolveBlock = vi.fn(async () => {
      block = null;
      return true;
    });

    const service = new HeartbeatService(
      makePorts(env, {
        scheduler: {
          status: () => ({
            version: 1,
            appVersion: "0.5.0-beta",
            pid: process.pid,
            startedAt: "2026-11-27T10:00:00.000Z",
            revision: 1,
            pausedAll: false,
            block,
            activeExecutionId: null,
            activeExecutionIds: [],
          }),
          executionCount: () => 4500,
          listEnabledJobs: () => [],
          resolveBlock,
          pauseAll: async () => {},
          resumeAll: async () => {},
        },
      }),
    );
    await service.start();

    const snap = await service.handle({ action: "run", mode: "maintain" });
    expect(resolveBlock).toHaveBeenCalledTimes(1);
    const watchdog = snap.lastCompletedRun?.actions.find(
      (a) => a.actionId === "stuck-execution-watchdog",
    );
    expect(watchdog?.status).toBe("remediated");
    expect(watchdog?.findings.some((f) => f.code === "leftover_block_cleared")).toBe(true);

    const drift = snap.lastCompletedRun?.actions.find(
      (a) => a.actionId === "scheduler-drift-audit",
    );
    expect(drift?.status).toBe("warning");
    expect(drift?.findings.some((f) => f.code === "execution_capacity_warning")).toBe(true);

    const updated = await service.handle({
      action: "updatePolicy",
      policy: { ...DEFAULT_HEARTBEAT_POLICY, enabled: false, intervalMinutes: 30 },
    });
    expect(updated.policy.enabled).toBe(false);
    expect(updated.policy.intervalMinutes).toBe(30);
    expect(updated.nextRunAt).toBeNull();
    await service.stop();
  });

  it("records sidecar_restarted findings and enforces the 3-per-window restart cap", async () => {
    const env = await makeStateEnv();
    let tick = Date.parse("2026-11-27T12:00:00.000Z");
    const service = new HeartbeatService(
      makePorts(env, {
        now: () => {
          tick += 1000;
          return new Date(tick);
        },
        runtime: {
          repoPaths: () => [],
          pinnedWorktreesAndRuns: () => ({ worktrees: new Set(), runIds: new Set() }),
          inspectWedgedRuns: () => [],
          recoverWedgedRun: async () => true,
          healRuntime: async ({ canRestartSidecar }) =>
            canRestartSidecar
              ? {
                  restartedSidecars: 1,
                  sidecarIssues: ["Memory sidecar did not respond after restart."],
                  relayReconnected: false,
                  relayError: null,
                }
              : {
                  restartedSidecars: 0,
                  sidecarIssues: ["Memory sidecar did not respond to health check."],
                  relayReconnected: false,
                  relayError: null,
                },
        },
      }),
    );
    await service.start();

    for (let i = 0; i < 3; i++) {
      const snap = await service.handle({ action: "run", mode: "maintain" });
      const heal = snap.lastCompletedRun?.actions.find((a) => a.actionId === "runtime-self-heal");
      expect(heal?.remediatedCount).toBe(1);
      expect(heal?.findings.some((f) => f.code === "sidecar_restarted")).toBe(true);
      expect(heal?.findings.some((f) => f.code === "health_warning")).toBe(true);
    }

    const capped = await service.handle({ action: "run", mode: "maintain" });
    const healCapped = capped.lastCompletedRun?.actions.find(
      (a) => a.actionId === "runtime-self-heal",
    );
    expect(healCapped?.status).toBe("escalated");
    expect(healCapped?.remediatedCount).toBe(0);
    expect(healCapped?.findings.some((f) => f.code === "sidecar_restart_capped")).toBe(true);
    await service.stop();
  });
});

describe("HeartbeatService reliability", () => {
  it("cancels and stops promptly when a probe ignores its abort signal, then runs again", async () => {
    const env = await makeStateEnv();
    let hang = true;
    const started = vi.fn();
    const service = new HeartbeatService(
      makePorts(env, {
        // The passive sweep used to drop its signal entirely; this probe never settles.
        runPassiveHealthCheck: async () => {
          started();
          if (hang) return new Promise<HealthSnapshot>(() => {});
          return healthyHealthSnapshot();
        },
      }),
    );
    await service.start();
    const first = service.handle({ action: "run", mode: "inspect" });
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
    const cancelled = await service.handle({ action: "cancel" });
    expect(cancelled.running).toBe(false);
    expect((await first).lastCompletedRun?.status).toBe("cancelled");
    hang = false;
    const second = await service.handle({ action: "run", mode: "inspect" });
    expect(second.lastCompletedRun?.actions[0]?.status).not.toBe("skipped");
    hang = true;
    void service.handle({ action: "run", mode: "inspect" });
    await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(3));
    await service.stop();
    expect(service.snapshot().running).toBe(false);
  });

  it("saves overlapping policy updates in order without a storage conflict", async () => {
    const env = await makeStateEnv();
    const service = new HeartbeatService(makePorts(env));
    // No start(): the first requests race the initial load.
    await Promise.all(
      ([5, 15, 60, 30] as const).map((intervalMinutes) =>
        service.handle({
          action: "updatePolicy",
          policy: { ...DEFAULT_HEARTBEAT_POLICY, enabled: false, intervalMinutes },
        }),
      ),
    );
    const snapshot = service.snapshot();
    expect(snapshot.storageWarning).toBeNull();
    expect(snapshot.policy.intervalMinutes).toBe(30);
    const reloaded = new HeartbeatService(makePorts(env));
    const restored = await reloaded.handle({ action: "snapshot" });
    expect(restored.policy.intervalMinutes).toBe(30);
    expect(restored.storageWarning).toBeNull();
  });

  it("upgrades the old timing defaults once and keeps later 24-hour choices", async () => {
    const env = await makeStateEnv();
    const first = new HeartbeatService(makePorts(env));
    const initial = await first.handle({ action: "run", mode: "inspect" });
    expect(initial.policy).toMatchObject({ intervalMinutes: 5, cleanWorktreeMinAgeMinutes: 1 });
    await first.stop();
    const path = join(env.XDG_STATE_HOME, "code60", "heartbeat", "state.json");
    const saved = JSON.parse(await readFile(path, "utf8"));
    const { cleanWorktreeMinAgeMinutes: _minutes, ...rest } = saved.policy;
    const policy = {
      ...rest,
      intervalMinutes: 15,
      cleanWorktreeMinAgeHours: 24,
      autoPruneCleanWorktrees: false,
    };
    await writeFile(path, JSON.stringify({ ...saved, format: 3, policy }));
    const service = new HeartbeatService(makePorts(env));
    const migrated = await service.handle({ action: "snapshot" });
    expect(migrated.storageWarning).toBeNull();
    expect(migrated.policy).toMatchObject({
      intervalMinutes: 5,
      cleanWorktreeMinAgeMinutes: 1,
      autoPruneCleanWorktrees: false,
    });
    expect(migrated.recentRuns).toEqual(initial.recentRuns);
    const custom = {
      ...migrated.policy,
      intervalMinutes: 15,
      cleanWorktreeMinAgeMinutes: 1440,
    } as const;
    await service.handle({ action: "updatePolicy", policy: custom });
    await service.stop();
    const reopened = new HeartbeatService(makePorts(env));
    expect((await reopened.handle({ action: "snapshot" })).policy).toEqual(custom);
    await reopened.stop();
  });

  it("reads a format 2 state, keeping its policy and history, with retries switched off", async () => {
    const env = await makeStateEnv();
    const first = new HeartbeatService(makePorts(env));
    await first.handle({
      action: "updatePolicy",
      policy: { ...DEFAULT_HEARTBEAT_POLICY, enabled: false, intervalMinutes: 60 },
    });
    await first.handle({ action: "run", mode: "inspect" });
    await first.stop();
    // Rewrite the saved file as format 2 wrote it: no retry switch in the policy.
    const path = join(env.XDG_STATE_HOME, "code60", "heartbeat", "state.json");
    const saved = JSON.parse(await readFile(path, "utf8"));
    const {
      autoRetryFailedWork: _switch,
      cleanWorktreeMinAgeMinutes: _minutes,
      ...rest
    } = saved.policy;
    const policy = { ...rest, cleanWorktreeMinAgeHours: 6 };
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, JSON.stringify({ ...saved, format: 2, policy }), { mode: 0o600 });

    const service = new HeartbeatService(makePorts(env));
    const restored = await service.handle({ action: "snapshot" });
    expect(restored.storageWarning).toBeNull();
    expect(restored.policy).toMatchObject({
      intervalMinutes: 60,
      cleanWorktreeMinAgeMinutes: 360,
      autoRetryFailedWork: false,
    });
    expect(restored.recentRuns).toHaveLength(saved.runs.length);
    expect(saved.runs.length).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(path, "utf8")).format).toBe(4);
    await service.stop();
  });

  it("keeps saving after a sweep reports an oversized finding, across consecutive sweeps", async () => {
    const env = await makeStateEnv();
    const ports = makePorts(env);
    const service = new HeartbeatService({
      ...ports,
      runtime: {
        ...ports.runtime,
        healRuntime: async () => ({
          restartedSidecars: 0,
          sidecarIssues: [],
          relayReconnected: false,
          relayError: `Relay failed: ${"x".repeat(2000)}`,
        }),
      },
    });
    await service.start();
    for (let cycle = 1; cycle <= 2; cycle++) {
      const snapshot = await service.handle({ action: "run", mode: "maintain" });
      expect(snapshot.storageWarning).toBeNull();
      expect(snapshot.recentRuns).toHaveLength(cycle);
    }
    const updated = await service.handle({
      action: "updatePolicy",
      policy: { ...DEFAULT_HEARTBEAT_POLICY, enabled: false, intervalMinutes: 60 },
    });
    expect(updated.storageWarning).toBeNull();
    const restored = await new HeartbeatService(makePorts(env)).handle({ action: "snapshot" });
    expect(restored.recentRuns).toHaveLength(2);
    expect(restored.policy.intervalMinutes).toBe(60);
    const finding = restored.recentRuns
      .flatMap((run) => run.actions.flatMap((action) => action.findings))
      .find((item) => item.code === "relay_reconnect_failed");
    expect(finding?.summary.length).toBe(300);
    await service.stop();
  });

  it("does not undo a manual pause after the user resumed jobs Heartbeat had paused", async () => {
    const env = await makeStateEnv();
    let availableBytes = 1 * 1024 ** 3;
    let pausedAll = false;
    const resumeAll = vi.fn(async () => {
      pausedAll = false;
    });
    const ports = makePorts(env);
    const service = new HeartbeatService({
      ...ports,
      probeVolumes: async (inputs) =>
        inputs.map((i) => ({
          id: i.id,
          label: i.label,
          path: i.path,
          availableBytes,
          totalBytes: 100 * 1024 ** 3,
          freePercent: Math.round((availableBytes / (100 * 1024 ** 3)) * 100),
        })),
      scheduler: {
        ...ports.scheduler,
        status: () => ({ ...(ports.scheduler.status() ?? never()), pausedAll, block: null }),
        pauseAll: async () => {
          pausedAll = true;
        },
        resumeAll,
      },
    });
    await service.start();
    expect(
      (await service.handle({ action: "run", mode: "maintain" })).lowDiskPausedByHeartbeat,
    ).toBe(true);
    // The user frees space and resumes jobs by hand, then later pauses them on purpose.
    availableBytes = 5 * 1024 ** 3;
    pausedAll = false;
    expect(
      (await service.handle({ action: "run", mode: "maintain" })).lowDiskPausedByHeartbeat,
    ).toBe(false);
    pausedAll = true;
    await service.handle({ action: "run", mode: "maintain" });
    expect(resumeAll).not.toHaveBeenCalled();
    expect(pausedAll).toBe(true);
    await service.stop();
  });

  it("resumes jobs the scheduler paused for low disk space once space is back", async () => {
    const env = await makeStateEnv();
    let availableBytes = 3 * 1024 ** 3;
    let pausedAll = true;
    const resumeAll = vi.fn(async () => {
      pausedAll = false;
    });
    const ports = makePorts(env);
    const service = new HeartbeatService({
      ...ports,
      probeVolumes: async (inputs) =>
        inputs.map((i) => ({
          id: i.id,
          label: i.label,
          path: i.path,
          availableBytes,
          totalBytes: 100 * 1024 ** 3,
          freePercent: Math.round((availableBytes / (100 * 1024 ** 3)) * 100),
        })),
      scheduler: {
        ...ports.scheduler,
        status: () => ({
          ...(ports.scheduler.status() ?? never()),
          pausedAll,
          ...(pausedAll ? { pausedFor: "low_disk" as const } : {}),
          block: null,
        }),
        resumeAll,
      },
    });
    await service.start();
    // Looking changes nothing, and space between the pause and resume floors is not enough.
    await service.handle({ action: "run", mode: "inspect" });
    expect(
      (await service.handle({ action: "run", mode: "maintain" })).lowDiskPausedByHeartbeat,
    ).toBe(true);
    expect(resumeAll).not.toHaveBeenCalled();
    availableBytes = 5 * 1024 ** 3;
    expect(
      (await service.handle({ action: "run", mode: "maintain" })).lowDiskPausedByHeartbeat,
    ).toBe(false);
    expect(resumeAll).toHaveBeenCalledOnce();
    expect(pausedAll).toBe(false);
    await service.stop();
  });
});

describe("HeartbeatService scheduler drift identity", () => {
  it("tracks two jobs in one repository as separate Debugger cases", async () => {
    const env = await makeStateEnv();
    const jobs = ["job-a", "job-b"].map((id) => ({
      id,
      name: `Job ${id}`,
      enabled: true,
      repositoryPath: "/tmp/shared-repo",
      baseBranch: "main",
      providerName: "claude",
      providerHash: "0000000000000000",
    }));
    let missing = new Set(["job-a", "job-b"]);
    const base = makePorts(env);
    const service = new HeartbeatService(
      makePorts(env, {
        scheduler: {
          ...base.scheduler,
          listEnabledJobs: () => jobs,
          verifyJobDrift: async (job) => (missing.has(job.id) ? "base_missing" : "ok"),
        },
      }),
    );
    await service.start();
    const audit = async () => {
      const snap = await service.handle({ action: "run", mode: "maintain" });
      if (!snap.lastCompletedRun) throw new Error("Expected a completed run");
      return heartbeatObservations(snap.lastCompletedRun);
    };
    let next = 0;
    const newId = () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
    let state: DebugPersistedState = {
      format: DEBUG_STATE_FORMAT,
      revision: 0,
      lastHeartbeatRunId: null,
      relayEscalation: true,
      relayBriefs: [],
      cases: [],
    };
    const apply = async (minutes: number) => {
      const applied = applyDebugObservations(state, await audit(), {
        now: new Date(Date.UTC(2026, 10, 27, 12, minutes)),
        newId,
      });
      state = { ...state, ...applied.state };
    };
    await apply(0);
    expect(state.cases).toHaveLength(2);
    await apply(1);
    expect(state.cases).toHaveLength(2);
    expect(state.cases.map((item) => item.symptoms.length)).toEqual([1, 1]);

    missing = new Set(["job-b"]);
    await apply(2);
    const byTitle = (id: string) => state.cases.find((item) => item.title.includes(`Job ${id}`));
    expect(byTitle("job-a")).toMatchObject({ state: "resolved", resolution: "cleared" });
    expect(byTitle("job-b")).toMatchObject({ state: "open" });
    await service.stop();
  });
});

describe("HeartbeatService resume", () => {
  it("schedules again after a stop when the Gateway keeps serving", async () => {
    const env = await makeStateEnv();
    const service = new HeartbeatService(makePorts(env));
    await service.start();
    expect(service.snapshot().nextRunAt).not.toBeNull();
    await service.stop();
    expect(service.snapshot().nextRunAt).toBeNull();
    await expect(service.handle({ action: "run", mode: "inspect" })).rejects.toThrow("stopping");
    await service.resume();
    expect(service.snapshot().nextRunAt).not.toBeNull();
    expect((await service.handle({ action: "run", mode: "inspect" })).recentRuns).toHaveLength(1);
    await service.stop();
  });
});

function never(): never {
  throw new Error("Expected a scheduler status");
}
