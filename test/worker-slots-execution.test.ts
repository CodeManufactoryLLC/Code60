import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExecutionHost, type ExecutionOwner } from "../src/application/execution-host.js";
import { WORKER_REFUSAL_MEMORY_MS } from "../src/contracts/index.js";
import { DEFAULT_CONFIG, defaultDeps } from "../src/core/index.js";
import { FakeAgents, FakeGit, FakeProcesses } from "./fakes.js";

// Resolving one folder can be held open, so a folder stop on it stays in progress (#923 R4).
const held = vi.hoisted(() => ({ suffix: "", gate: Promise.resolve() }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    realpath: async (path: string) => {
      if (held.suffix && String(path).endsWith(held.suffix)) await held.gate;
      return fs.realpath(path);
    },
  };
});

let root: string;
let agents: FakeAgents;
let git: FakeGit;
let host: ExecutionHost;
/** Set to hold the checkpoint hook open until it is released. */
let checkpoint: Promise<void> | undefined;
const owner: ExecutionOwner = {
  id: randomUUID(),
  generation: 1,
  taskId: randomUUID(),
  address: "relay",
};
const deferred = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
const request = (cwd: string, requestId: string, label?: string) => ({
  cwd,
  requestId,
  workspaceMode: "direct" as const,
  provider: "claude",
  prompt: "task",
  ...(label === undefined ? {} : { label }),
});
const reasons = () => host.slots(owner).holders.map((holder) => holder.waiting);

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-slots-")));
  for (const folder of ["a", "b", "gated"]) await mkdir(join(root, folder));
  agents = new FakeAgents();
  git = new FakeGit();
  git.repoInfo = async () => {
    throw new Error("not a repo");
  };
  checkpoint = undefined;
  host = new ExecutionHost(
    { ...defaultDeps(), agents, git, processes: new FakeProcesses() },
    { XDG_STATE_HOME: join(root, "state") },
    {
      authorize: () => {},
      event: () => {},
      changed: () => {},
      warning: () => {},
      checkpoint: async () => {
        await checkpoint;
      },
    },
  );
});
afterEach(async () => {
  held.suffix = "";
  vi.useRealTimers();
  await host.shutdown(true);
  await rm(root, { recursive: true, force: true });
});

describe("ExecutionHost.slots (#923)", () => {
  it("reports the used count at which dispatch refuses, a pending reservation included (R1)", async () => {
    const config = { ...DEFAULT_CONFIG, maxParallel: 3 };
    const workers = [];
    for (const id of ["one", "two"]) {
      const worker = await host.dispatch(owner, request(join(root, "a"), id, id), config);
      await vi.waitFor(() => expect(worker.orchestrator.runs()[0]?.status).toBe("idle"));
      workers.push(worker);
    }
    const gate = deferred();
    checkpoint = gate.promise;
    const pending = host.dispatch(owner, request(join(root, "b"), "three", "fixer"), config);
    await vi.waitFor(() => expect(reasons()).toContain("checkpointing"));
    const slots = host.slots(owner);
    expect(slots.used).toBe(3);
    expect(slots.used).toBe(host.liveCount(owner));
    // The reservation is a holder too, listed as preparing.
    expect(
      slots.holders.map(({ handle, label, status, holdsSlot }) => [
        handle,
        label,
        status,
        holdsSlot,
      ]),
    ).toEqual([
      [null, "fixer", "preparing", true],
      [workers[0]?.record.handle?.name ?? null, "one", "idle", true],
      [workers[1]?.record.handle?.name ?? null, "two", "idle", true],
    ]);
    expect(slots.holders.every((holder) => holder.provider === "claude")).toBe(true);
    expect(slots.holders.every((holder) => holder.heldSince !== null)).toBe(true);
    // At that same count the owner's own check refuses the next dispatch.
    await expect(host.dispatch(owner, request(join(root, "a"), "four"), config)).rejects.toThrow(
      "All 3 worker slots are in use",
    );
    expect(host.slots(owner).lastRefusal?.reason).toBe("owner_slots_full");
    gate.release();
    await pending;
    expect(host.slots(owner).used).toBe(3);
    // Another owner's slots are its own.
    expect(host.slots({ ...owner, id: randomUUID() }).used).toBe(0);
  });

  it("gives an accepted worker no reason while it runs, and paused_by_user once paused (R4)", async () => {
    const worker = await host.dispatch(owner, request(join(root, "a"), "one"), DEFAULT_CONFIG);
    await vi.waitFor(() => expect(worker.orchestrator.runs()[0]?.status).toBe("idle"));
    expect(reasons()).toEqual([null]);
    await worker.orchestrator.pause(worker.id, { at: "now" });
    const slots = host.slots(owner);
    // A paused worker holds no owner slot: dispatch does not count it.
    expect(slots.used).toBe(0);
    expect(slots.holders).toEqual([
      expect.objectContaining({ status: "paused", holdsSlot: false, waiting: "paused_by_user" }),
    ]);
  });

  it("reports checkpointing while the checkpoint hook runs (R4)", async () => {
    const gate = deferred();
    checkpoint = gate.promise;
    const pending = host.dispatch(owner, request(join(root, "a"), "one"), DEFAULT_CONFIG);
    await vi.waitFor(() => expect(reasons()).toEqual(["checkpointing"]));
    gate.release();
    await pending;
  });

  it("reports preparing_baseline while the worktree's base commit is captured (R4)", async () => {
    git.repoInfo = async (cwd?: string) => ({
      topLevel: cwd ?? root,
      commonDir: join(root, ".git"),
    });
    git.resolveCommit = async (_cwd, base) => base;
    const gate = deferred();
    const snapshot = vi.fn(async () => {
      await gate.promise;
      return "a".repeat(40);
    });
    Object.assign(git, { tasks: { snapshot } });
    const pending = host.dispatch(
      owner,
      { ...request(join(root, "a"), "one"), workspaceMode: "worktree" },
      DEFAULT_CONFIG,
    );
    await vi.waitFor(() => expect(reasons()).toEqual(["preparing_baseline"]));
    gate.release();
    await pending.catch(() => {});
  });

  it("shows folder_stop_in_progress only while the dispatch waits on a folder stop (R4)", async () => {
    const folder = deferred();
    held.suffix = "/gated";
    held.gate = folder.promise;
    const stopping = host.stopFolder(join(root, "gated"));
    // Accepted while the stop runs: it waits for the stop before anything else.
    const gate = deferred();
    checkpoint = gate.promise;
    const pending = host.dispatch(owner, request(join(root, "a"), "one"), DEFAULT_CONFIG);
    await vi.waitFor(() => expect(reasons()).toEqual(["folder_stop_in_progress"]));
    folder.release();
    await stopping;
    await vi.waitFor(() => expect(reasons()).toEqual(["checkpointing"]));
    gate.release();
    await pending;
  });

  it("keeps checkpointing until the dispatch reaches its second folder wait (R4)", async () => {
    const gate = deferred();
    checkpoint = gate.promise;
    const pending = host.dispatch(owner, request(join(root, "a"), "one"), DEFAULT_CONFIG);
    await vi.waitFor(() => expect(reasons()).toEqual(["checkpointing"]));
    const folder = deferred();
    held.suffix = "/gated";
    held.gate = folder.promise;
    // An unrelated folder's stop is in progress, but this dispatch is not waiting on it.
    const stopping = host.stopFolder(join(root, "gated"));
    try {
      expect(reasons()).toEqual(["checkpointing"]);
      gate.release();
      await vi.waitFor(() => expect(reasons()).toEqual(["folder_stop_in_progress"]));
    } finally {
      gate.release();
      folder.release();
    }
    await stopping;
    await pending;
    expect(reasons()).toEqual([null]);
  });

  it("shows task_paused over checkpointing once its own task and folder are paused (R4)", async () => {
    const gate = deferred();
    checkpoint = gate.promise;
    const pending = host.dispatch(owner, request(join(root, "a"), "one"), DEFAULT_CONFIG);
    const refused = expect(pending).rejects.toThrow("paused");
    await vi.waitFor(() => expect(reasons()).toEqual(["checkpointing"]));
    const stopping = host.stopFolder(join(root, "a"), [owner]);
    await vi.waitFor(() => expect(reasons()).toEqual(["task_paused"]));
    gate.release();
    await stopping;
    await refused;
    expect(host.slots(owner).holders).toEqual([]);
  });

  it("keeps the last refusal for ten minutes, host_stopping included (R5)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T10:00:00.000Z") });
    const config = { ...DEFAULT_CONFIG, maxParallel: 1 };
    const worker = await host.dispatch(owner, request(join(root, "a"), "one"), config);
    await vi.waitFor(() => expect(worker.orchestrator.runs()[0]?.status).toBe("idle"));
    await expect(host.dispatch(owner, request(join(root, "a"), "two"), config)).rejects.toThrow(
      "slots are in use",
    );
    // Pin the clock and refuse again, so the recorded time is exact.
    vi.setSystemTime(Date.parse("2026-12-28T10:00:00.000Z"));
    await expect(host.dispatch(owner, request(join(root, "a"), "again"), config)).rejects.toThrow(
      "slots are in use",
    );
    const at = Date.parse("2026-12-28T10:00:00.000Z");
    expect(host.slots(owner).lastRefusal).toEqual({ at, reason: "owner_slots_full" });
    vi.setSystemTime(at + WORKER_REFUSAL_MEMORY_MS - 1);
    expect(host.slots(owner).lastRefusal).not.toBeNull();
    vi.setSystemTime(at + WORKER_REFUSAL_MEMORY_MS);
    expect(host.slots(owner).lastRefusal).toBeNull();
    await host.shutdown(true);
    await expect(host.dispatch(owner, request(join(root, "a"), "three"), config)).rejects.toThrow(
      "stopping",
    );
    expect(host.slots(owner).lastRefusal).toEqual({
      at: at + WORKER_REFUSAL_MEMORY_MS,
      reason: "host_stopping",
    });
  });
});
