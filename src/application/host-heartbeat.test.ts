import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "../bridge/index.js";
import { HostHeartbeat, type HostHeartbeatPorts } from "./host-heartbeat.js";
import type { MemoryService } from "./memory-service.js";

const run = (
  id: string,
  worktree: string,
  status: string,
  extra: Record<string, unknown> = {},
) => ({
  record: { id, worktree, agent: `agent-${id}` },
  view: { status, ...extra },
  agentAlive: false,
});

/** A project loaded at `path`, unsaved, with `workerSummaries` as its workers when given. */
const loaded = (path: string, workerSummaries?: unknown[]) => ({
  id: `runtime${path}`,
  instanceId: `runtime${path}`,
  unsaved: true,
  path,
  openedAt: "",
  loaded: {
    active: false,
    chatIds: [],
    workerIds: [],
    ...(workerSummaries ? { workerSummaries } : {}),
  },
});

/** Snapshot fields under test; the rest of the snapshot is irrelevant to these ports. */
function heartbeat(snapshot: Record<string, unknown>, overrides: Partial<HostHeartbeatPorts> = {}) {
  const memory = {
    snapshot: vi.fn(async (): Promise<{ warning?: string }> => ({})),
    retireSidecar: vi.fn(async () => {}),
  };
  const ports: HostHeartbeatPorts = {
    summary: () => ({ liveIds: [], runs: [], chats: [], ...snapshot }) as unknown as Snapshot,
    stopRun: vi.fn(async () => {}),
    isClosing: () => false,
    reconnectRelay: vi.fn(async () => false),
    memory: memory as unknown as MemoryService,
    ...overrides,
  };
  return { host: new HostHeartbeat(ports), ports, memory };
}

describe("HostHeartbeat", () => {
  it("lists open project and current directory paths once each", () => {
    const { host } = heartbeat({
      directory: "/repo/a",
      knownProjects: [loaded("/repo/a"), loaded("/repo/b")],
    });
    expect(host.repoPaths()).toEqual(["/repo/a", "/repo/b"]);
  });

  it("pins live runs and the worktrees of unfinished runs", () => {
    const { host } = heartbeat({
      liveIds: ["live"],
      runs: [run("busy", "/wt/busy", "running"), run("done", "/wt/done", "finished")] as never,
    });
    const pins = host.pinnedWorktreesAndRuns();
    expect([...pins.runIds].sort()).toEqual(["busy", "live"]);
    expect([...pins.worktrees]).toEqual(["/wt/busy"]);
  });

  it("pins and inspects every open project's workers, not only Relay's", () => {
    const stuck = { ...run("stuck", "/wt/s", "running", { stopping: true }), agentAlive: true };
    const { host } = heartbeat({
      knownProjects: [loaded("/repo/a", [run("busy", "/wt/busy", "running")])],
      runs: [stuck] as never,
    });
    const pins = host.pinnedWorktreesAndRuns();
    expect([...pins.runIds].sort()).toEqual(["busy", "stuck"]);
    expect([...pins.worktrees].sort()).toEqual(["/wt/busy", "/wt/s"]);
    expect(host.inspectWedgedRuns().map((entry) => entry.runId)).toEqual(["stuck"]);
  });

  it("reports runs stuck stopping with a live agent", () => {
    const stuck = { ...run("stuck", "/wt/s", "running", { stopping: true }), agentAlive: true };
    const { host } = heartbeat({ runs: [stuck, run("ok", "/wt/o", "running")] as never });
    expect(host.inspectWedgedRuns()).toEqual([
      {
        runId: "stuck",
        label: "agent-stuck",
        reason: "Run remained in stopping state with a live agent process.",
      },
    ]);
  });

  it("recovers a wedged run through the host stop action and reports failures as false", async () => {
    const { host, ports } = heartbeat({});
    await expect(host.recoverWedgedRun("r1")).resolves.toBe(true);
    expect(ports.stopRun).toHaveBeenCalledWith("r1");
    const failing = heartbeat({}, { stopRun: async () => Promise.reject(new Error("gone")) });
    await expect(failing.host.recoverWedgedRun("r1")).resolves.toBe(false);
  });

  it("retires an unresponsive memory sidecar only in maintain mode", async () => {
    const { host, memory } = heartbeat({ chats: [{ kind: "relay", error: "offline" }] as never });
    memory.snapshot.mockRejectedValueOnce(new Error("no reply"));
    await expect(host.healRuntime({ canRestartSidecar: true, mode: "maintain" })).resolves.toEqual({
      restartedSidecars: 1,
      sidecarIssues: [],
      relayReconnected: false,
      relayError: "offline",
    });
    expect(memory.retireSidecar).toHaveBeenCalledOnce();

    memory.snapshot.mockRejectedValueOnce(new Error("no reply"));
    const inspected = await host.healRuntime({ canRestartSidecar: true, mode: "inspect" });
    expect(inspected.restartedSidecars).toBe(0);
    expect(inspected.sidecarIssues).toEqual(["Memory sidecar did not respond to health check."]);
    expect(memory.retireSidecar).toHaveBeenCalledOnce();
  });

  it("reconnects a Relay that is down, in maintain mode, at most three times an hour", async () => {
    let error: string | null = "Relay could not connect.";
    let clock = 0;
    const reconnectRelay = vi.fn(async () => {
      error = null;
      return true;
    });
    const down = (overrides: Partial<HostHeartbeatPorts> = {}) =>
      heartbeat(
        {},
        {
          summary: () =>
            ({ liveIds: [], runs: [], chats: [{ kind: "relay", run: null, error }] }) as never,
          reconnectRelay,
          now: () => clock,
          ...overrides,
        },
      );
    const { host } = down();
    // Inspecting reports the error and changes nothing.
    expect(await host.healRuntime({ canRestartSidecar: true, mode: "inspect" })).toMatchObject({
      relayReconnected: false,
      relayError: "Relay could not connect.",
    });
    expect(reconnectRelay).not.toHaveBeenCalled();
    expect(await host.healRuntime({ canRestartSidecar: true, mode: "maintain" })).toMatchObject({
      relayReconnected: true,
      relayError: null,
    });
    // A connected Relay with no error is left alone.
    await host.healRuntime({ canRestartSidecar: true, mode: "maintain" });
    expect(reconnectRelay).toHaveBeenCalledOnce();

    // A reconnect that keeps failing is tried three times in an hour, then rests.
    const failing = vi.fn(async () => Promise.reject(new Error("still down")));
    const stuck = heartbeat(
      { chats: [{ kind: "relay", run: { status: "failed" }, error: null }] as never },
      { reconnectRelay: failing, now: () => clock },
    );
    for (let attempt = 0; attempt < 5; attempt++)
      expect(
        (await stuck.host.healRuntime({ canRestartSidecar: true, mode: "maintain" }))
          .relayReconnected,
      ).toBe(false);
    expect(failing).toHaveBeenCalledTimes(3);
    clock += 61 * 60_000;
    await stuck.host.healRuntime({ canRestartSidecar: true, mode: "maintain" });
    expect(failing).toHaveBeenCalledTimes(4);

    // A Custom Assistant is never reconnected, and nothing is while Code60 is closing.
    const other = heartbeat(
      { chats: [{ kind: "relay", customAgentId: "a", run: null, error: "x" }] as never },
      { reconnectRelay },
    );
    await other.host.healRuntime({ canRestartSidecar: true, mode: "maintain" });
    const closing = down({ isClosing: () => true });
    error = "Relay could not connect.";
    await closing.host.healRuntime({ canRestartSidecar: true, mode: "maintain" });
    expect(reconnectRelay).toHaveBeenCalledOnce();
  });

  it("reports sidecar warnings, a failed restart, and skips memory while closing", async () => {
    const { host, memory } = heartbeat({});
    memory.snapshot.mockResolvedValueOnce({ warning: "slow" });
    expect(
      (await host.healRuntime({ canRestartSidecar: true, mode: "maintain" })).sidecarIssues,
    ).toEqual(["slow"]);

    memory.snapshot.mockRejectedValueOnce(new Error("no reply"));
    memory.snapshot.mockRejectedValueOnce(new Error("still no reply"));
    expect(
      (await host.healRuntime({ canRestartSidecar: true, mode: "maintain" })).sidecarIssues,
    ).toEqual(["Memory sidecar did not respond after restart."]);

    const closing = heartbeat({}, { isClosing: () => true });
    await closing.host.healRuntime({ canRestartSidecar: true, mode: "maintain" });
    expect(closing.memory.snapshot).not.toHaveBeenCalled();
  });
});
