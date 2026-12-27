import { describe, expect, it, vi } from "vitest";
import { MINIMUM_GIT_RELEASE, type OrchestrationChat, type Snapshot } from "../bridge/index.js";
import { CODE60_VERSION } from "../core/index.js";
import {
  buildProviderDescriptors,
  type HealthCheckPorts,
  HealthCheckService,
} from "./health-check.js";
import { HostSnapshots, type HostSnapshotsPorts } from "./host-snapshots.js";

function makeAppSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    directory: "/tmp/project",
    workspace: "/tmp/project",
    database: "/tmp/code60/default.sqlite",
    databaseError: null,
    knownProjects: [
      {
        id: "p1",
        instanceId: "p1",
        path: "/tmp/project",
        openedAt: "",
        loaded: { active: false, chatIds: [], workerIds: [] },
      },
    ],
    commands: [],
    agents: ["claude"],
    defaultAgent: "claude",
    maxParallel: 4,
    turnTimeout: "30m",
    runs: [],
    liveIds: [],
    active: false,
    warnings: [],
    events: [],
    worktrees: { repository: "/tmp/project", worktrees: [] },
    files: null,
    polling: { paused: false, sources: [] },
    prompts: [],
    workers: [],
    revision: 1,
    versions: {
      code60: CODE60_VERSION,
      databaseSchema: 5,
      runRecordFormat: 1,
      acpProtocol: 1,
      mcpProtocol: "2025-03-26",
      electron: null,
      chromium: null,
      node: "24.22.0",
      embeddingModel: {
        id: "jinaai/jina-embeddings-v2-base-code",
        revision: "516f4baf",
        dimensions: 768,
        dtype: "q8",
      },
      onnxRuntime: { name: "onnxruntime-node", version: "1.30.0", execution: "cpu" },
    },
    orchestration: { provider: "claude", allowAll: false, connection: "connected", error: null },
    agentSetup: {
      complete: true,
      primary: "claude",
      enabled: ["claude"],
      providers: [],
      session: null,
    },
    chats: [
      {
        kind: "relay",
        run: { id: "relay-1", status: "idle" } as unknown as OrchestrationChat["run"],
        directory: null,
        error: null,
        events: [],
        updates: { paused: false, pending: 0 },
        historySaving: "available",
      },
    ],
    ...overrides,
  } as unknown as Snapshot;
}

function makePorts(overrides: Partial<HealthCheckPorts> = {}): HealthCheckPorts {
  return {
    env: { HOME: "/tmp/home", SHELL: "/bin/zsh" },
    now: () => new Date("2026-11-25T14:00:00.000Z"),
    gateway: () => ({
      appVersion: CODE60_VERSION,
      pid: 999,
      origin: "http://127.0.0.1:43210",
      webServerEnabled: false,
      requirePairing: false,
      startedAt: "2026-11-25T13:00:00.000Z",
      installMode: "managed",
    }),
    appSnapshot: () => makeAppSnapshot(),
    workload: () => ({ liveWorkers: 0, busiestOwnerWorkers: 0, worktrees: 0 }),
    schedulerStatus: async () => ({
      status: {
        installed: true,
        nativeState: "running",
        service: {
          version: 1,
          appVersion: CODE60_VERSION,
          pid: 999,
          startedAt: "2026-11-25T13:00:00.000Z",
          revision: 2,
          pausedAll: false,
          block: null,
          activeExecutionId: null,
        },
      },
      error: null,
      recentLowDiskCount: 0,
      recentFailedCount: 0,
    }),
    providers: () => [
      {
        id: "claude",
        name: "Claude",
        primary: true,
        enabled: true,
        configured: true,
        commandDrifted: false,
        commandLabel: "npx",
      },
      {
        id: "codex",
        name: "Codex",
        primary: false,
        enabled: false,
        configured: true,
        commandDrifted: false,
        commandLabel: "npx",
      },
    ],
    refreshPath: async () => true,
    detectProvider: async (id) => {
      if (id !== "claude") throw new Error(`${id} was not found.`);
    },
    probeProvider: async (id) => {
      if (id !== "claude") throw new Error("Authentication required");
    },
    gitVersion: async () => "git version 2.47.0",
    projectGitStatuses: async () => [{ id: "p1", label: "project", status: "ready" }],
    memorySnapshot: async () => ({
      settings: { version: 2, enabled: true, retentionDays: 90 },
      provider: "claude",
      warning: null,
      busy: false,
      count: 12,
      bytes: 4096,
      indexPending: 0,
      indexFailed: false,
      projects: [],
      conversations: [],
    }),
    embeddingModelRoot: () => "/tmp/models",
    mcpSummary: async () => ({
      targetCount: 2,
      unavailableProjects: 0,
      recoveryPending: 0,
      issueCount: 0,
    }),
    logStatus: () => ({ unavailable: false, dropped: 0, persistenceFailures: 0, malformed: 0 }),
    machineInfo: async () => ({
      platform: "darwin",
      osName: "macOS (Darwin 24.1.0)",
      osRelease: "24.1.0",
      arch: "arm64",
      cpuModel: "Apple M3",
      cpuCores: 8,
      totalMemoryBytes: 16 * 1024 ** 3,
      freeMemoryBytes: 8 * 1024 ** 3,
      uptimeSeconds: 3600,
      timeZone: "America/Denver",
      localTimeIso: "2026-11-25T14:00:00.000Z",
      hostname: "dev-mac.local",
      localAddresses: [
        { interfaceName: "en0", family: "IPv4", address: "192.168.1.10", primary: true },
      ],
      primaryPrivateIPv4: "192.168.1.10",
      proxyConfigured: false,
      proxySummary: null,
    }),
    volumeSpace: async (inputs) =>
      inputs.map((input) => ({
        id: input.id,
        label: input.label,
        availableBytes: 50 * 1024 ** 3,
        totalBytes: 250 * 1024 ** 3,
        freePercent: 20,
      })),
    auditPrivateDir: async () => ({ status: "ok" }),
    directorySize: async () => ({
      bytes: 1024 * 1024,
      entries: 5,
      truncated: false,
      missing: false,
    }),
    verifyEmbeddingAssets: async (_root, verifyHashes) => ({
      present: 6,
      total: 6,
      verifiedHashes: verifyHashes,
      mismatched: [],
    }),
    ...overrides,
  };
}

describe("HealthCheckService", () => {
  it("runs passive checks on scope all(includeActive=false) without invoking active ACP probes", async () => {
    const probeProvider = vi.fn(async () => {});
    const service = new HealthCheckService(makePorts({ probeProvider }));

    const result = await service.handle({
      action: "run",
      scope: { kind: "all", includeActive: false },
    });

    expect(probeProvider).not.toHaveBeenCalled();
    expect(result.environment.host.hostname).toBe("dev-mac.local");
    expect(result.environment.host.primaryPrivateIPv4).toBe("192.168.1.10");

    const byId = new Map(result.checks.map((check) => [check.id, check]));
    expect(byId.get("backend-connection")?.status).toBe("healthy");
    expect(byId.get("backend-version")?.status).toBe("healthy");
    expect(byId.get("scheduler-status")?.status).toBe("healthy");
    expect(byId.get("scheduler-health")?.status).toBe("healthy");
    expect(byId.get("providers-installed")?.status).toBe("healthy");
    expect(byId.get("providers-authenticated")?.status).toBe("not_checked");
    expect(byId.get("git-toolchain")?.status).toBe("healthy");
    expect(byId.get("relay-health")?.status).toBe("healthy");
    expect(byId.get("database-health")?.status).toBe("healthy");
    expect(byId.get("storage-safety")?.status).toBe("healthy");
    expect(byId.get("memory-health")?.status).toBe("healthy");
    expect(byId.get("embeddings-rag")?.status).toBe("healthy");
    expect(byId.get("mcp-servers")?.status).toBe("healthy");
    expect(byId.get("disk-space")?.status).toBe("healthy");
    expect(byId.get("code60-quotas")?.status).toBe("healthy");
    expect(byId.get("diagnostic-logs")?.status).toBe("healthy");
    service.dispose();
  });

  it("supports granular single-provider auth probing and single-group rechecks", async () => {
    const probeProvider = vi.fn(async (id: string) => {
      if (id === "codex") throw new Error("Sign in to Codex");
    });
    const service = new HealthCheckService(
      makePorts({
        detectProvider: async () => {},
        probeProvider,
      }),
    );

    const claudeOnly = await service.handle({
      action: "run",
      scope: { kind: "check", checkId: "providers-authenticated", targetId: "claude" },
    });
    expect(probeProvider).toHaveBeenCalledTimes(1);
    expect(probeProvider).toHaveBeenCalledWith("claude", expect.any(AbortSignal));
    const authCheck = claudeOnly.checks.find((c) => c.id === "providers-authenticated");
    expect(authCheck?.status).toBe("healthy");
    expect(authCheck?.targets?.find((t) => t.id === "claude")?.status).toBe("healthy");
    expect(authCheck?.targets?.find((t) => t.id === "codex")?.status).toBe("not_checked");

    const codexOnly = await service.handle({
      action: "run",
      scope: { kind: "check", checkId: "providers-authenticated", targetId: "codex" },
    });
    const authAfter = codexOnly.checks.find((c) => c.id === "providers-authenticated");
    expect(authAfter?.targets?.find((t) => t.id === "codex")?.status).toBe("warning");
    expect(authAfter?.targets?.find((t) => t.id === "claude")?.status).toBe("healthy");
    service.dispose();
  });

  it("compares the busiest owner's workers, not the machine-wide count, with the worker limit (#1165)", async () => {
    // The limit of 4 is enforced for each owner. Two owners with 3 workers each are both under
    // it, although 6 workers run on the machine.
    const quotas = async (workload: ReturnType<HealthCheckPorts["workload"]>) => {
      const service = new HealthCheckService(makePorts({ workload: () => workload }));
      const result = await service.handle({ action: "run", scope: { kind: "all" } });
      service.dispose();
      return result.checks.find((check) => check.id === "code60-quotas");
    };

    const underLimit = await quotas({ liveWorkers: 6, busiestOwnerWorkers: 3, worktrees: 6 });
    expect(underLimit).toMatchObject({ status: "healthy", summary: "Within limits." });

    // One owner at its limit can start no more workers, however few run elsewhere.
    const atLimit = await quotas({ liveWorkers: 5, busiestOwnerWorkers: 4, worktrees: 5 });
    expect(atLimit?.status).toBe("warning");
    expect(atLimit?.summary).toContain("Workers: 4/4 active");
  });

  it("gives no worker warning for a directly started batch larger than the limit (#1165)", async () => {
    // Eight runs the person started at a limit of 4: 4 hold a slot and 4 wait in the batch's own
    // queue. The limit is respected, and no owner is refused a worker.
    const runs = Array.from({ length: 8 }, (_, index) => ({
      id: `run-${index}`,
      status: index < 4 ? "running" : "queued",
    }));
    const snapshots = new HostSnapshots({
      projects: {
        all: () => [
          {
            state: {
              workspace: { dir: "/tmp/project" },
              batches: new Map([[{ runs: () => runs }, { active: true }]]),
              worktrees: { worktrees: [] },
              conversations: { sessions: [] },
            },
          },
        ],
      },
      relay: { workerSnapshot: () => ({ liveIds: [] }), busiestWorkerCount: () => 0 },
    } as unknown as HostSnapshotsPorts);
    const service = new HealthCheckService(makePorts({ workload: () => snapshots.workload() }));
    const result = await service.handle({ action: "run", scope: { kind: "all" } });
    service.dispose();
    expect(result.checks.find((check) => check.id === "code60-quotas")).toMatchObject({
      status: "healthy",
      summary: "Within limits.",
    });
  });

  it("flags scheduler version mismatch, recovery blocks, low disk, unsafe storage and MCP recovery", async () => {
    const service = new HealthCheckService(
      makePorts({
        schedulerStatus: async () => ({
          status: {
            installed: true,
            nativeState: "stopped",
            service: {
              version: 1,
              appVersion: "0.3.9",
              pid: 555,
              startedAt: "2026-11-25T10:00:00.000Z",
              revision: 1,
              pausedAll: false,
              block: { reason: "leftover_agent", executionId: null, runId: "r1" },
              activeExecutionId: null,
            },
          },
          error: null,
          recentLowDiskCount: 0,
          recentFailedCount: 0,
        }),
        volumeSpace: async (inputs) =>
          inputs.map((input) => ({
            id: input.id,
            label: input.label,
            availableBytes: 1 * 1024 ** 3,
            totalBytes: 100 * 1024 ** 3,
            freePercent: 1,
          })),
        auditPrivateDir: async () => ({ status: "unsafe", code: "broad_permissions" }),
        logStatus: () => ({
          unavailable: true,
          dropped: 3,
          persistenceFailures: 2,
          lastFailureCode: "ENOSPC",
          malformed: 0,
        }),
        mcpSummary: async () => ({
          targetCount: 1,
          unavailableProjects: 0,
          recoveryPending: 1,
          issueCount: 0,
        }),
      }),
    );

    const snapshot = await service.handle({
      action: "run",
      scope: { kind: "all", includeActive: true },
    });
    const byId = new Map(snapshot.checks.map((c) => [c.id, c]));
    expect(byId.get("scheduler-status")?.status).toBe("warning");
    expect(byId.get("scheduler-status")?.summary).toContain("0.3.9");
    expect(byId.get("scheduler-health")?.status).toBe("error");
    expect(byId.get("disk-space")?.status).toBe("error");
    expect(byId.get("storage-safety")?.status).toBe("error");
    expect(byId.get("diagnostic-logs")?.status).toBe("error");
    expect(byId.get("diagnostic-logs")?.summary).toContain("last error ENOSPC");
    expect(byId.get("mcp-servers")?.status).toBe("error");
    service.dispose();
  });

  it("handles cancellation of an in-flight probe cleanly and notifies subscribers", async () => {
    let releaseProbe!: () => void;
    const probeProvider = vi.fn(
      (_id: string, signal: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          releaseProbe = resolve;
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    const service = new HealthCheckService(
      makePorts({ detectProvider: async () => {}, probeProvider }),
    );
    const updates: number[] = [];
    const off = service.subscribe((snap) => updates.push(snap.runningCount));

    const runningPromise = service.handle({
      action: "run",
      scope: { kind: "check", checkId: "providers-authenticated", targetId: "claude" },
    });
    await vi.waitFor(() => expect(service.snapshot().runningCount).toBe(1));

    const cancelled = await service.handle({
      action: "cancel",
      checkId: "providers-authenticated",
      targetId: "claude",
    });
    expect(cancelled.runningCount).toBe(0);
    await runningPromise;
    releaseProbe();
    off();
    expect(updates).toContain(1);
    expect(updates.at(-1)).toBe(0);
    service.dispose();
  });

  it("ignores unrelated warnings containing 'unavailable' for the project database check", async () => {
    const service = new HealthCheckService(
      makePorts({
        appSnapshot: () =>
          makeAppSnapshot({
            warnings: [
              "Reviews unavailable: could not read the review store.",
              "Plan execution time could not be saved. Recent timing may be unavailable after restart.",
            ],
          }),
        projectFolderProblems: async () => [],
      }),
    );
    const result = await service.handle({
      action: "run",
      scope: { kind: "all", includeActive: false },
    });
    expect(result.checks.find((c) => c.id === "database-health")?.status).toBe("healthy");
    service.dispose();
  });

  it("names the project with a missing folder and counts only affected projects", async () => {
    const service = new HealthCheckService(
      makePorts({
        projectFolderProblems: async () => [
          { label: "gone-app", problem: "the folder is missing" },
        ],
      }),
    );
    const result = await service.handle({
      action: "run",
      scope: { kind: "all", includeActive: false },
    });
    const check = result.checks.find((c) => c.id === "database-health");
    expect(check?.status).toBe("warning");
    expect(check?.summary).toContain("gone-app");
    expect(check?.summary).toContain("the folder is missing");
    expect(check?.summary).toContain("1 of ");
    expect(check?.summary).not.toContain("open project");
    expect(check?.detail).toBe("gone-app: the folder is missing");
    service.dispose();
  });

  it("counts the stored projects, leaving out a loaded project the database could not save", async () => {
    const stored = { id: "s1", path: "/tmp/stored", openedAt: "" };
    const unsaved = {
      id: "u1",
      instanceId: "u1",
      unsaved: true as const,
      path: "/tmp/u",
      openedAt: "",
    };
    const service = new HealthCheckService(
      makePorts({
        appSnapshot: () => makeAppSnapshot({ knownProjects: [stored, unsaved] }),
        projectFolderProblems: async () => [],
      }),
    );
    const result = await service.handle({
      action: "run",
      scope: { kind: "all", includeActive: false },
    });
    expect(result.checks.find((c) => c.id === "database-health")?.summary).toMatch(
      /; 1 project\(s\)\.$/,
    );
    service.dispose();
  });

  it("handles Relay error, missing Git, disabled Memory, and incomplete embeddings", async () => {
    const service = new HealthCheckService(
      makePorts({
        appSnapshot: () =>
          makeAppSnapshot({
            database: null,
            knownProjects: [],
            chats: [
              {
                kind: "relay",
                run: null,
                directory: null,
                error: "Journal validation failed",
                events: [],
                updates: { paused: false, pending: 0 },
                historySaving: "unavailable",
              } as unknown as Snapshot["chats"][number],
            ],
          }),
        gitVersion: async () => null,
        memorySnapshot: async () => ({
          settings: { version: 2, enabled: false, retentionDays: 0 },
          provider: "claude",
          warning: null,
          busy: false,
          count: 4,
          bytes: 1024,
          indexPending: 0,
          indexFailed: false,
          projects: [],
          conversations: [],
        }),
        verifyEmbeddingAssets: async () => ({
          present: 3,
          total: 6,
          verifiedHashes: false,
          mismatched: ["onnx/model_quantized.onnx"],
        }),
      }),
    );
    const result = await service.handle({
      action: "run",
      scope: { kind: "all", includeActive: false },
    });
    const byId = new Map(result.checks.map((c) => [c.id, c]));
    expect(byId.get("relay-health")?.status).toBe("error");
    expect(byId.get("database-health")?.status).toBe("not_configured");
    expect(byId.get("git-toolchain")?.status).toBe("error");
    expect(byId.get("memory-health")?.status).toBe("not_configured");
    expect(byId.get("embeddings-rag")?.status).toBe("warning");
    service.dispose();
  });

  it("labels an earlier recorded Relay gap apart from a new history-saving failure (#962)", async () => {
    const relayCheck = async (historySaving: "available" | "unavailable") => {
      const service = new HealthCheckService(
        makePorts({
          appSnapshot: () =>
            makeAppSnapshot({
              chats: [
                {
                  kind: "relay",
                  run: { status: "idle" },
                  directory: null,
                  error: null,
                  events: [],
                  updates: { paused: false, pending: 0 },
                  historySaving,
                  history: { incomplete: true },
                } as unknown as Snapshot["chats"][number],
              ],
            }),
        }),
      );
      const result = await service.handle({
        action: "run",
        scope: { kind: "all", includeActive: false },
      });
      service.dispose();
      return result.checks.find((c) => c.id === "relay-health");
    };
    const recurring = await relayCheck("available");
    const fresh = await relayCheck("unavailable");
    expect(recurring?.status).toBe("warning");
    expect(fresh?.status).toBe("warning");
    expect(recurring?.summary).toContain("earlier history gap is still recorded");
    expect(recurring?.summary).toContain("not a new failure");
    expect(fresh?.summary).toContain("stopped saving history in this session");
    expect(fresh?.detail).toContain("Retry");
    expect(recurring?.summary).not.toBe(fresh?.summary);
  });

  it("flags a Git older than the minimum as Action needed and accepts newer releases", async () => {
    const statusFor = async (version: string) => {
      const service = new HealthCheckService(makePorts({ gitVersion: async () => version }));
      const result = await service.handle({
        action: "run",
        scope: { kind: "check", checkId: "git-toolchain" },
      });
      service.dispose();
      return result.checks.find((check) => check.id === "git-toolchain");
    };

    const old = await statusFor("git version 2.34.1");
    expect(old?.status).toBe("error");
    expect(old?.summary).toContain("2.34.1");
    expect(old?.summary).toContain(MINIMUM_GIT_RELEASE);
    expect(old?.detail).toContain("worktree list");

    expect((await statusFor("git version 2.35.8"))?.status).toBe("error");
    expect((await statusFor("git version 2.36.0"))?.status).toBe("healthy");
    expect((await statusFor("git version 2.47.0.windows.1"))?.status).toBe("healthy");
    expect((await statusFor("git version 2.39.5 (Apple Git-154)"))?.status).toBe("healthy");
    // Output with no version number is not evidence of an old Git.
    expect((await statusFor("git version unknown"))?.status).toBe("healthy");
  });

  it("builds provider descriptors with primary, enabled and command drift flags", () => {
    const descriptors = buildProviderDescriptors(
      makeAppSnapshot(),
      (id) => (id === "claude" ? ["custom-claude", "acp"] : undefined),
      { claude: "stale-hash" },
    );
    const claude = descriptors.find((d) => d.id === "claude");
    expect(claude).toMatchObject({
      primary: true,
      enabled: true,
      commandDrifted: true,
      commandLabel: "custom-claude",
    });
    expect(descriptors.length).toBeGreaterThanOrEqual(7);
  });

  it("finishes a check at its 6 s deadline when its probe ignores the signal", async () => {
    // AbortSignal.timeout() runs on a real timer, so this waits out the actual deadline.
    const service = new HealthCheckService(
      makePorts({ schedulerStatus: () => new Promise<never>(() => {}) }),
    );
    const done = await service.handle({
      action: "run",
      scope: { kind: "check", checkId: "scheduler-status" },
    });
    const check = done.checks.find((c) => c.id === "scheduler-status");
    expect(check?.running).toBe(false);
    expect(check?.status).toBe("unavailable");
    expect(done.runningCount).toBe(0);
    service.dispose();
  }, 15_000);

  it.each([
    ["mcp-servers", { mcpSummary: () => new Promise<never>(() => {}) }],
    ["disk-space", { volumeSpace: () => new Promise<never>(() => {}) }],
  ] as const)("cancelling a hung %s check settles its run", async (checkId, overrides) => {
    const service = new HealthCheckService(makePorts(overrides as Partial<HealthCheckPorts>));
    const running = service.handle({ action: "run", scope: { kind: "check", checkId } });
    await vi.waitFor(() => expect(service.snapshot().runningCount).toBe(1));
    service.cancel(checkId);
    const done = await running;
    expect(done.checks.find((c) => c.id === checkId)?.running).toBe(false);
    service.dispose();
  });

  it("lets a running full disk check finish before a single-volume recheck starts", async () => {
    let release = () => {};
    const volumeSpace = vi.fn(
      (inputs: readonly { id: string; label: string }[]) =>
        new Promise<
          {
            id: string;
            label: string;
            availableBytes: number;
            totalBytes: number;
            freePercent: number;
          }[]
        >((resolve) => {
          release = () =>
            resolve(
              inputs.map((input) => ({
                id: input.id,
                label: input.label,
                availableBytes: 50 * 1024 ** 3,
                totalBytes: 100 * 1024 ** 3,
                freePercent: 50,
              })),
            );
        }),
    );
    const service = new HealthCheckService(
      makePorts({
        volumeSpace,
        machineInfo: async () => {
          throw new Error("machine info unavailable");
        },
      }),
    );
    const full = service.handle({ action: "run", scope: { kind: "check", checkId: "disk-space" } });
    await vi.waitFor(() => expect(volumeSpace).toHaveBeenCalledTimes(1));
    await service.handle({
      action: "run",
      scope: { kind: "check", checkId: "disk-space", targetId: "temp" },
    });
    expect(volumeSpace).toHaveBeenCalledTimes(1);
    release();
    const done = await full;
    expect(done.checks.find((c) => c.id === "disk-space")?.status).toBe("healthy");
    expect(done.environment.cpuModel).toBe("Unknown CPU");
    service.dispose();
  });

  it("rechecking one volume keeps the other volumes and their low-disk status", async () => {
    let tempBytes = 50 * 1024 ** 3;
    const service = new HealthCheckService(
      makePorts({
        volumeSpace: async (inputs) =>
          inputs.map((input) => {
            const availableBytes = input.id === "temp" ? tempBytes : 1 * 1024 ** 3;
            return {
              id: input.id,
              label: input.label,
              availableBytes,
              totalBytes: 100 * 1024 ** 3,
              freePercent: Math.round((availableBytes / (100 * 1024 ** 3)) * 100),
            };
          }),
      }),
    );
    const full = await service.handle({
      action: "run",
      scope: { kind: "check", checkId: "disk-space" },
    });
    const before = full.checks.find((c) => c.id === "disk-space");
    expect(before?.status).toBe("error");
    const ids = before?.targets?.map((target) => target.id);
    expect(ids).toContain("state");
    tempBytes = 60 * 1024 ** 3;
    const single = await service.handle({
      action: "run",
      scope: { kind: "check", checkId: "disk-space", targetId: "temp" },
    });
    const after = single.checks.find((c) => c.id === "disk-space");
    expect(after?.targets?.map((target) => target.id)).toEqual(ids);
    expect(after?.status).toBe("error");
    expect(after?.summary).toBe(before?.summary);
    expect(after?.targets?.find((target) => target.id === "temp")?.metrics?.availableBytes).toBe(
      60 * 1024 ** 3,
    );
    service.dispose();
  });

  it("a cancelled auth probe does not overwrite the probe that replaced it", async () => {
    const releases: (() => void)[] = [];
    // This probe ignores its signal, like a provider that does not handle cancellation.
    const probeProvider = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const service = new HealthCheckService(
      makePorts({ detectProvider: async () => {}, probeProvider }),
    );
    const scope = {
      kind: "check",
      checkId: "providers-authenticated",
      targetId: "claude",
    } as const;
    const first = service.handle({ action: "run", scope });
    await vi.waitFor(() => expect(probeProvider).toHaveBeenCalledTimes(1));
    service.cancel("providers-authenticated", "claude");
    await first;
    const second = service.handle({ action: "run", scope });
    await vi.waitFor(() => expect(probeProvider).toHaveBeenCalledTimes(2));
    releases[0]?.();
    await Promise.resolve();
    const target = () =>
      service
        .snapshot()
        .checks.find((c) => c.id === "providers-authenticated")
        ?.targets?.find((entry) => entry.id === "claude");
    expect(target()?.running).toBe(true);
    releases[1]?.();
    await second;
    expect(target()?.running).toBe(false);
    expect(target()?.status).toBe("healthy");
    service.dispose();
  });

  it.each([
    ["scheduler-status", "schedulerStatus"],
    ["scheduler-health", "schedulerStatus"],
    ["memory-health", "memorySnapshot"],
    ["mcp-servers", "mcpSummary"],
    ["mcp-servers", "keyringAvailable"],
  ] as const)(
    "hands the %s check's signal to %s and aborts it when the check ends",
    async (checkId, port) => {
      let received: AbortSignal | undefined;
      const hang = (signal?: AbortSignal) => {
        received = signal;
        return new Promise<never>(() => {});
      };
      const service = new HealthCheckService(
        makePorts({ [port]: hang } as Partial<HealthCheckPorts>),
      );
      const running = service.handle({ action: "run", scope: { kind: "check", checkId } });
      await vi.waitFor(() => expect(received).toBeInstanceOf(AbortSignal));
      expect(received?.aborted).toBe(false);
      service.cancel(checkId);
      await running;
      expect(received?.aborted).toBe(true);
      service.dispose();
    },
  );

  it("aborts a hung memory-health check promptly when cancelled", async () => {
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    const service = new HealthCheckService(
      makePorts({
        memorySnapshot: () => {
          startedResolve();
          return new Promise(() => {});
        },
      }),
    );

    const running = service.handle({
      action: "run",
      scope: { kind: "check", checkId: "memory-health" },
    });
    await started;
    const cancelled = service.cancel("memory-health");
    expect(cancelled.checks.find((c) => c.id === "memory-health")?.running).toBe(false);
    await running;
    service.dispose();
  });
});
