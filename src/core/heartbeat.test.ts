import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HEARTBEAT_POLICY,
  HEARTBEAT_ACTIONS,
  type HeartbeatActionDefinition,
} from "../contracts/index.js";
import type { Git, GitWorktree } from "../git/index.js";
import { createFakeHost } from "../platform/index.js";
import {
  auditAndPruneWorktrees,
  boundHeartbeatFindings,
  type CoreDeps,
  checkAndCleanOrphans,
  cleanStaleTempArtifacts,
  defaultDeps,
  openWorkspace,
  reconcileWorkspaceRuns,
  runHeartbeatSweep,
  type TempCleanupFs,
} from "./index.js";
import { createProcesses, type Processes, recordedAgentAlive } from "./processes.js";
import type { RunRecord } from "./types.js";

const tempRoots: string[] = [];

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function makeFakeDeps(
  repoDir: string,
  commonDir: string,
  overrides: {
    nowMs?: number;
    worktrees?: GitWorktree[];
    changedByWorktree?: Record<string, Array<{ path: string; status: "modified" }>>;
    alivePids?: Set<number>;
    aliveGroups?: Set<number>;
    commandLines?: Record<number, string>;
    removed?: Array<{ repoDir: string; path: string; branch: string }>;
    /** Process checks to use instead of the sets above, such as ones over the fake host. */
    processes?: Processes;
  } = {},
): CoreDeps {
  const base = defaultDeps();
  const nowMs = overrides.nowMs ?? Date.parse("2026-11-27T12:00:00.000Z");
  const alivePids = overrides.alivePids ?? new Set<number>();
  const aliveGroups = overrides.aliveGroups ?? new Set<number>();
  const commandLines = overrides.commandLines ?? {};
  const removed = overrides.removed ?? [];

  const git: Git = {
    async repoInfo() {
      return { topLevel: repoDir, commonDir };
    },
    async listWorktrees() {
      return overrides.worktrees ?? [];
    },
    async resolveCommit() {
      return "a".repeat(40);
    },
    async addWorktree() {},
    async removeWorktree(repo, path, branch) {
      removed.push({ repoDir: repo, path, branch });
    },
    async diff() {
      return "";
    },
    async changedFiles(worktree) {
      return overrides.changedByWorktree?.[worktree] ?? [];
    },
  };

  return {
    ...base,
    git,
    clock: {
      now: () => new Date(nowMs),
      setTimeout: base.clock.setTimeout,
      clearTimeout: base.clock.clearTimeout,
    },
    processes: overrides.processes ?? {
      isAlive: (pid) => alivePids.has(pid),
      groupAlive: (pgid) => aliveGroups.has(pgid),
      commandLine: async (pid) => commandLines[pid],
      // These sets cannot list a group's members, so the system cannot say whose it is.
      claimingMember: async () => null,
      stopGroup(pgid) {
        aliveGroups.delete(pgid);
      },
    },
  };
}

describe("core heartbeat engine", () => {
  it("reconciles dead-owner active runs in maintain mode and only counts in inspect mode", async () => {
    const root = await makeTempDir("code60-hb-reconcile-");
    const common = join(root, ".git");
    const deps = makeFakeDeps(root, common, { alivePids: new Set([1001]) });
    const workspace = await openWorkspace(deps, root, {});

    const aliveRecord: RunRecord = {
      id: "run-alive",
      agent: "claude",
      status: "running",
      firstPrompt: "hi",
      turns: 1,
      base: "a".repeat(40),
      branch: "code60/run-alive",
      worktree: join(root, "wt-alive"),
      ownerPid: 1001,
      startedAt: "2026-11-27T10:00:00.000Z",
    };
    const deadRecord: RunRecord = {
      ...aliveRecord,
      id: "run-dead",
      branch: "code60/run-dead",
      worktree: join(root, "wt-dead"),
      ownerPid: 9999,
    };
    await workspace.store.save(aliveRecord);
    await workspace.store.save(deadRecord);

    const inspected = await reconcileWorkspaceRuns(deps, root, {}, "inspect");
    expect(inspected.candidateCount).toBe(1);
    expect(inspected.reconciledCount).toBe(0);
    expect((await workspace.store.read("run-dead")).status).toBe("running");

    const maintained = await reconcileWorkspaceRuns(deps, root, {}, "maintain");
    expect(maintained.reconciledCount).toBe(1);
    expect((await workspace.store.read("run-dead")).status).toBe("interrupted");
    expect((await workspace.store.read("run-alive")).status).toBe("running");
  });

  it("stops verified orphan agents, escalates unverified ones and skips strangers", async () => {
    const root = await makeTempDir("code60-hb-orphan-");
    const common = join(root, ".git");
    const aliveGroups = new Set([4001, 4002, 4003]);
    const deps = makeFakeDeps(root, common, {
      aliveGroups,
      // 4003's leader is alive but its command line cannot be read.
      alivePids: new Set([4003]),
      commandLines: {
        4001: "claude --acp",
        4002: "unrelated-process --other",
      },
    });
    const workspace = await openWorkspace(deps, root, {});

    await workspace.store.save({
      id: "run-verified",
      agent: "claude",
      status: "interrupted",
      firstPrompt: "x",
      turns: 1,
      base: "a".repeat(40),
      branch: "code60/run-verified",
      worktree: join(root, "wt-1"),
      ownerPid: 1,
      agentPid: 4001,
      agentCommandLine: "claude --acp",
      startedAt: "2026-11-27T08:00:00.000Z",
      endedAt: "2026-11-27T08:05:00.000Z",
    });
    await workspace.store.save({
      id: "run-mismatched",
      agent: "claude",
      status: "interrupted",
      firstPrompt: "x",
      turns: 1,
      base: "a".repeat(40),
      branch: "code60/run-mismatched",
      worktree: join(root, "wt-2"),
      ownerPid: 1,
      agentPid: 4002,
      agentCommandLine: "claude --acp",
      startedAt: "2026-11-27T08:00:00.000Z",
      endedAt: "2026-11-27T08:05:00.000Z",
    });
    await workspace.store.save({
      id: "run-unreadable",
      agent: "claude",
      status: "interrupted",
      firstPrompt: "x",
      turns: 1,
      base: "a".repeat(40),
      branch: "code60/run-unreadable",
      worktree: join(root, "wt-3"),
      ownerPid: 1,
      agentPid: 4003,
      agentCommandLine: "claude --acp",
      startedAt: "2026-11-27T08:00:00.000Z",
      endedAt: "2026-11-27T08:05:00.000Z",
    });

    const result = await checkAndCleanOrphans(
      deps,
      root,
      {},
      {
        mode: "maintain",
        autoStopVerifiedOrphans: true,
      },
    );
    expect(result.stoppedCount).toBe(1);
    expect(result.escalatedCount).toBe(1);
    expect(aliveGroups.has(4001)).toBe(false);
    // A stranger reused 4002: it is neither stopped nor reported.
    expect(aliveGroups.has(4002)).toBe(true);
    expect(aliveGroups.has(4003)).toBe(true);
    expect(result.findings.map((f) => [f.code, f.runId, f.severity]).sort()).toEqual([
      ["orphan_agent_stopped", "run-verified", "info"],
      ["orphan_agent_unverified", "run-unreadable", "error"],
    ]);

    // Inspect mode warns about the owned and the unknown group, never the stranger.
    aliveGroups.add(4001);
    const inspected = await checkAndCleanOrphans(
      deps,
      root,
      {},
      { mode: "inspect", autoStopVerifiedOrphans: true },
    );
    expect(inspected.findings.map((f) => [f.code, f.runId, f.severity]).sort()).toEqual([
      ["orphan_agent_unverified", "run-unreadable", "warning"],
      ["orphan_agent_unverified", "run-verified", "warning"],
    ]);
    expect(aliveGroups.has(4001)).toBe(true);
  });

  describe("orphan agents whose group leader is gone (#682)", () => {
    const startedAt = "2026-11-27T08:00:00.000Z";
    const endedAt = "2026-11-27T08:05:00.000Z";
    const at = (iso: string, offsetMs = 0) => Date.parse(iso) + offsetMs;
    const ended = (root: string, id: string, agentPid: number): RunRecord => ({
      id,
      agent: "claude",
      status: "finished",
      firstPrompt: "x",
      turns: 1,
      base: "a".repeat(40),
      branch: `code60/${id}`,
      worktree: join(root, id),
      ownerPid: 1,
      agentPid,
      agentCommandLine: "claude --acp",
      startedAt,
      endedAt,
    });
    const sweep = (deps: CoreDeps, root: string) =>
      checkAndCleanOrphans(deps, root, {}, { mode: "maintain", autoStopVerifiedOrphans: true });

    it("stops a group whose leader is gone once a process in the run's worktree proves it", async () => {
      const root = await makeTempDir("code60-hb-leaderless-");
      // The agent (5001) exited; an MCP server it started (5002) still holds the group.
      const host = createFakeHost({
        processes: [5002],
        groups: [5001],
        groupMembers: {
          5001: [
            {
              pid: 5002,
              startedAt: at(startedAt, 60_000),
              workingDirectory: join(root, "run-leaderless", "packages", "app"),
            },
          ],
        },
      });
      const deps = makeFakeDeps(root, join(root, ".git"), { processes: createProcesses(host) });
      const workspace = await openWorkspace(deps, root, {});
      await workspace.store.save(ended(root, "run-leaderless", 5001));

      const result = await sweep(deps, root);
      expect(result).toMatchObject({ stoppedCount: 1, escalatedCount: 0 });
      expect(result.findings.map((finding) => finding.code)).toEqual(["orphan_agent_stopped"]);
      expect(host.groups.has(5001)).toBe(false);
      expect(host.stops).toEqual([{ target: "group", id: 5001, force: false }]);
      // The next sweep finds nothing left to report.
      expect((await sweep(deps, root)).findings).toEqual([]);
    });

    it("stops a group whose command line was never recorded when its leader works in the worktree", async () => {
      const root = await makeTempDir("code60-hb-unrecorded-");
      const host = createFakeHost({
        processes: [5011],
        groups: [5011],
        commandLines: { 5011: "claude --acp" },
        groupMembers: {
          5011: [
            {
              pid: 5011,
              startedAt: at(startedAt, 1_000),
              workingDirectory: join(root, "run-unrecorded"),
            },
          ],
        },
      });
      const deps = makeFakeDeps(root, join(root, ".git"), { processes: createProcesses(host) });
      const workspace = await openWorkspace(deps, root, {});
      const { agentCommandLine: _, ...record } = ended(root, "run-unrecorded", 5011);
      await workspace.store.save(record);

      expect(await sweep(deps, root)).toMatchObject({ stoppedCount: 1, escalatedCount: 0 });
      expect(host.groups.has(5011)).toBe(false);
    });

    it("leaves alone a group that cannot be tied to the run, without reporting it", async () => {
      const root = await makeTempDir("code60-hb-untied-");
      const host = createFakeHost({
        processes: [5022, 5032, 5042],
        groups: [5021, 5031, 5041],
        groupMembers: {
          // Works elsewhere, though it started while the run was live.
          5021: [
            { pid: 5022, startedAt: at(startedAt, 60_000), workingDirectory: "/home/someone" },
          ],
          // Works in the worktree, but started after the run ended: someone else's shell.
          5031: [
            {
              pid: 5032,
              startedAt: at(endedAt, 60 * 60_000),
              workingDirectory: join(root, "run-later"),
            },
          ],
          // A sibling run's worktree that only shares a prefix with this one.
          5041: [
            {
              pid: 5042,
              startedAt: at(startedAt, 60_000),
              workingDirectory: join(root, "run-prefix-2"),
            },
          ],
        },
      });
      const deps = makeFakeDeps(root, join(root, ".git"), { processes: createProcesses(host) });
      const workspace = await openWorkspace(deps, root, {});
      await workspace.store.save(ended(root, "run-elsewhere", 5021));
      await workspace.store.save(ended(root, "run-later", 5031));
      await workspace.store.save(ended(root, "run-prefix", 5041));

      // Each group's members were listed and none is the run's: strangers, not incidents.
      const result = await sweep(deps, root);
      expect(result).toEqual({ stoppedCount: 0, escalatedCount: 0, findings: [] });
      expect(host.stops).toEqual([]);
      expect([...host.groups].sort()).toEqual([5021, 5031, 5041]);
    });

    it("bounds a run with no end time by its stored ended status, as stop does", async () => {
      const root = await makeTempDir("code60-hb-no-end-");
      const interruptedAt = "2026-11-27T08:03:00.000Z";
      // Works in the worktree, but started after the run was interrupted: someone else's shell.
      const host = createFakeHost({
        processes: [5102],
        groups: [5101],
        groupMembers: {
          5101: [
            {
              pid: 5102,
              startedAt: at(interruptedAt, 60_000),
              workingDirectory: join(root, "run-no-end"),
            },
          ],
        },
      });
      const deps = makeFakeDeps(root, join(root, ".git"), { processes: createProcesses(host) });
      const workspace = await openWorkspace(deps, root, {});
      const { endedAt: _, ...record } = ended(root, "run-no-end", 5101);
      await workspace.store.save({ ...record, status: "interrupted" });
      await workspace.store.appendEvent({
        runId: "run-no-end",
        at: interruptedAt,
        type: "status",
        status: "interrupted",
        reason: "owner exited",
      });

      // A stranger: no incident, no stop, and the worktree audit does not count it alive.
      expect(await sweep(deps, root)).toEqual({ stoppedCount: 0, escalatedCount: 0, findings: [] });
      expect(host.stops).toEqual([]);
      expect(host.groups.has(5101)).toBe(true);
      expect(
        await recordedAgentAlive(deps.processes, workspace.store, {
          ...record,
          status: "interrupted",
        }),
      ).toBe(false);
    });

    it("never stops a live leader whose command line differs, even working in the worktree during the run", async () => {
      const root = await makeTempDir("code60-hb-stranger-");
      // The agent's group is gone and a stranger (an editor opened in the worktree) now leads a
      // group with the same identifier. Its directory and start time fit the run; that is not proof.
      const stranger = (pid: number, id: string, offsetMs: number) => [
        { pid, startedAt: at(startedAt, offsetMs), workingDirectory: join(root, id) },
      ];
      const host = createFakeHost({
        processes: [5081, 5091],
        groups: [5081, 5091],
        commandLines: { 5081: "vim notes.txt", 5091: "vim notes.txt" },
        groupMembers: {
          5081: stranger(5081, "run-ended", 60_000),
          5091: stranger(5091, "run-crashed", 60 * 60_000),
        },
      });
      const deps = makeFakeDeps(root, join(root, ".git"), { processes: createProcesses(host) });
      const workspace = await openWorkspace(deps, root, {});
      await workspace.store.save(ended(root, "run-ended", 5081));
      // A crash leaves the run active; the window then runs from its start to this restart.
      const { endedAt: _, ...crashed } = ended(root, "run-crashed", 5091);
      await workspace.store.save({ ...crashed, status: "running", ownerPid: 1001 });

      await reconcileWorkspaceRuns(deps, root, {}, "maintain");
      expect((await workspace.store.read("run-crashed")).status).toBe("interrupted");
      const result = await sweep(deps, root);
      expect(result).toEqual({ stoppedCount: 0, escalatedCount: 0, findings: [] });
      expect(host.stops).toEqual([]);
      expect([...host.groups].sort()).toEqual([5081, 5091]);
    });

    it("ties a live leader without a recorded command line only by the leader's own start and directory", async () => {
      const root = await makeTempDir("code60-hb-leader-only-");
      const host = createFakeHost({
        processes: [5101, 5111, 5112],
        groups: [5101, 5111],
        groupMembers: {
          // Works in the worktree, but started ten minutes after the run: not the run's agent.
          5101: [
            {
              pid: 5101,
              startedAt: at(startedAt, 10 * 60_000),
              workingDirectory: join(root, "run-late-leader"),
            },
          ],
          // The leader works elsewhere; a child in the worktree cannot vouch for it.
          5111: [
            { pid: 5111, startedAt: at(startedAt, 1_000), workingDirectory: "/home/someone" },
            {
              pid: 5112,
              startedAt: at(startedAt, 2_000),
              workingDirectory: join(root, "run-child-only"),
            },
          ],
        },
      });
      const deps = makeFakeDeps(root, join(root, ".git"), { processes: createProcesses(host) });
      const workspace = await openWorkspace(deps, root, {});
      for (const [id, pid] of [
        ["run-late-leader", 5101],
        ["run-child-only", 5111],
      ] as const) {
        const { agentCommandLine: _, ...record } = ended(root, id, pid);
        await workspace.store.save(record);
      }

      const result = await sweep(deps, root);
      expect(result).toEqual({ stoppedCount: 0, escalatedCount: 0, findings: [] });
      expect(host.stops).toEqual([]);
    });

    it("reports a group whose members cannot be listed, and never stops it", async () => {
      const root = await makeTempDir("code60-hb-unlisted-");
      // The leader is gone and the system lists no members of its group.
      const host = createFakeHost({ groups: [5121], groupMembers: { 5121: [] } });
      const deps = makeFakeDeps(root, join(root, ".git"), { processes: createProcesses(host) });
      const workspace = await openWorkspace(deps, root, {});
      await workspace.store.save(ended(root, "run-unlisted", 5121));

      const result = await sweep(deps, root);
      expect(result).toMatchObject({ stoppedCount: 0, escalatedCount: 1 });
      expect(result.findings[0]).toMatchObject({
        code: "orphan_agent_unverified",
        severity: "error",
        runId: "run-unlisted",
      });
      expect(host.stops).toEqual([]);
    });

    it("stops a crashed backend's agents on the next start, and only those proven to be its runs'", async () => {
      const root = await makeTempDir("code60-hb-restart-");
      // The backend (PID 1001) died with two runs active. Neither agent noticed.
      const host = createFakeHost({
        processes: [5051, 5062, 5071],
        groups: [5051, 5061, 5071],
        commandLines: { 5051: "claude --acp", 5071: "vim notes.txt" },
        groupMembers: {
          5061: [
            {
              pid: 5062,
              startedAt: at(startedAt, 60_000),
              workingDirectory: join(root, "run-leaderless"),
            },
          ],
        },
      });
      const deps = makeFakeDeps(root, join(root, ".git"), { processes: createProcesses(host) });
      const workspace = await openWorkspace(deps, root, {});
      const active = (id: string, agentPid: number): RunRecord => {
        const { endedAt: _, ...record } = ended(root, id, agentPid);
        return { ...record, status: "running", ownerPid: 1001 };
      };
      await workspace.store.save(active("run-agent", 5051));
      await workspace.store.save(active("run-leaderless", 5061));
      // A reused identifier: the group is now an editor's, not the agent's.
      await workspace.store.save(active("run-reused", 5071));

      const reconciled = await reconcileWorkspaceRuns(deps, root, {}, "maintain");
      expect(reconciled.reconciledCount).toBe(3);
      for (const id of ["run-agent", "run-leaderless", "run-reused"])
        expect((await workspace.store.read(id)).status).toBe("interrupted");
      expect([...host.groups]).toEqual([5071]);
      expect(host.stops.map((stop) => stop.id).sort()).toEqual([5051, 5061]);

      // The reused identifier is a stranger's: Heartbeat neither stops nor reports it.
      const result = await sweep(deps, root);
      expect(result).toEqual({ stoppedCount: 0, escalatedCount: 0, findings: [] });
      expect(host.groups.has(5071)).toBe(true);
    });
  });

  it("enforces all 7 safety guards when pruning clean worktrees", async () => {
    const root = await makeTempDir("code60-hb-wt-");
    const common = join(root, ".git");
    const nowMs = Date.parse("2026-11-27T12:00:00.000Z");
    const oldEnd = "2026-11-25T10:00:00.000Z";
    const freshEnd = "2026-11-27T11:59:00.001Z";

    const wtCleanOld = join(root, "wt-clean-old");
    const wtDirtyOld = join(root, "wt-dirty-old");
    const wtFresh = join(root, "wt-fresh");
    const wtPinned = join(root, "wt-pinned");
    const wtLiveAgent = join(root, "wt-live-agent");
    const wtReused = join(root, "wt-reused");
    const wtUserBranch = join(root, "wt-user-branch");

    const removed: Array<{ repoDir: string; path: string; branch: string }> = [];
    const deps = makeFakeDeps(root, common, {
      nowMs,
      removed,
      aliveGroups: new Set([5555, 5556]),
      // Another program reused 5556 long after its run ended.
      alivePids: new Set([5556]),
      commandLines: { 5556: "/usr/libexec/assessmentagent" },
      worktrees: [
        { path: wtCleanOld, branch: "code60/run-clean-old", createdAt: oldEnd, sizeBytes: null },
        { path: wtDirtyOld, branch: "code60/run-dirty-old", createdAt: oldEnd, sizeBytes: null },
        { path: wtFresh, branch: "code60/run-fresh", createdAt: freshEnd, sizeBytes: null },
        { path: wtPinned, branch: "code60/run-pinned", createdAt: oldEnd, sizeBytes: null },
        { path: wtLiveAgent, branch: "code60/run-live", createdAt: oldEnd, sizeBytes: null },
        { path: wtReused, branch: "code60/run-reused", createdAt: oldEnd, sizeBytes: null },
        { path: wtUserBranch, branch: "feature/user-work", createdAt: oldEnd, sizeBytes: null },
      ],
      changedByWorktree: {
        [wtCleanOld]: [],
        [wtDirtyOld]: [{ path: "src/app.ts", status: "modified" }],
        [wtFresh]: [],
        [wtPinned]: [],
        [wtLiveAgent]: [],
        [wtReused]: [],
      },
    });
    const workspace = await openWorkspace(deps, root, {});

    const baseRecord = {
      agent: "claude",
      status: "finished" as const,
      firstPrompt: "task",
      turns: 1,
      base: "a".repeat(40),
      ownerPid: 1,
      startedAt: oldEnd,
      endedAt: oldEnd,
    };
    await workspace.store.save({
      ...baseRecord,
      id: "run-clean-old",
      endedAt: "2026-11-27T11:59:00.000Z",
      branch: "code60/run-clean-old",
      worktree: wtCleanOld,
    });
    await workspace.store.save({
      ...baseRecord,
      id: "run-dirty-old",
      branch: "code60/run-dirty-old",
      worktree: wtDirtyOld,
    });
    await workspace.store.save({
      ...baseRecord,
      id: "run-fresh",
      branch: "code60/run-fresh",
      worktree: wtFresh,
      endedAt: freshEnd,
    });
    await workspace.store.save({
      ...baseRecord,
      id: "run-pinned",
      branch: "code60/run-pinned",
      worktree: wtPinned,
    });
    await workspace.store.save({
      ...baseRecord,
      id: "run-live",
      branch: "code60/run-live",
      worktree: wtLiveAgent,
      agentPid: 5555,
    });
    await workspace.store.save({
      ...baseRecord,
      id: "run-reused",
      branch: "code60/run-reused",
      worktree: wtReused,
      agentPid: 5556,
      agentCommandLine: "claude --acp",
    });

    const result = await auditAndPruneWorktrees(
      deps,
      root,
      {},
      {
        mode: "maintain",
        autoPruneCleanWorktrees: true,
        minAgeMinutes: 1,
        pinnedWorktrees: new Set([wtPinned]),
      },
    );

    expect(result.prunedCount).toBe(2);
    expect(result.dirtyRetainedCount).toBe(1);
    // A group held by a stranger that reused the ID does not keep the worktree.
    expect(removed).toEqual([
      { repoDir: root, path: wtCleanOld, branch: "code60/run-clean-old" },
      { repoDir: root, path: wtReused, branch: "code60/run-reused" },
    ]);
    // run.json preserved with discardedAt stamped
    const updated = await workspace.store.read("run-clean-old");
    expect(updated.discardedAt).toBe("2026-11-27T12:00:00.000Z");
  });

  it("cleans stale code60-index-* temp dirs and private .tmp files without touching symlinks or fresh items", async () => {
    const nowMs = Date.parse("2026-11-27T12:00:00.000Z");
    const removedPaths: string[] = [];
    // Spelled with the running system's separator, as the cleanup joins the names it removes.
    const tempDir = join("/tmp");
    const stateDir = join("/state", "heartbeat");
    const fsOps: TempCleanupFs = {
      async readdir(dir) {
        if (dir === tempDir)
          return ["code60-index-old", "code60-index-new", "code60-index-link", "other"];
        return ["abc.tmp", "fresh.tmp", ".writer.tmp", "state.json"];
      },
      async lstat(path) {
        const old =
          path.includes("old") || path.endsWith("abc.tmp") || path.endsWith(".writer.tmp");
        const isLink = path.includes("link");
        const isDir = path.startsWith(join(tempDir, "code60-index-"));
        return {
          isDirectory: () => isDir && !isLink,
          isFile: () => !isDir && !isLink,
          isSymbolicLink: () => isLink,
          mtimeMs: old ? nowMs - 2 * 60 * 60_000 : nowMs - 5 * 60_000,
        };
      },
      async rm(path) {
        removedPaths.push(path);
      },
    };

    const result = await cleanStaleTempArtifacts(tempDir, [stateDir], nowMs, "maintain", fsOps);
    expect(result.cleanedCount).toBe(2);
    expect(removedPaths).toEqual([join(tempDir, "code60-index-old"), join(stateDir, "abc.tmp")]);
  });

  it("tracks exact initiation, termination, duration, per-action timeout, and cancellation in runHeartbeatSweep", async () => {
    let clockMs = Date.parse("2026-11-27T12:00:00.000Z");
    const defA: HeartbeatActionDefinition = { ...HEARTBEAT_ACTIONS[0]!, timeoutMs: 500 };
    const defB: HeartbeatActionDefinition = { ...HEARTBEAT_ACTIONS[1]!, timeoutMs: 25 };

    const progress = vi.fn();
    const run = await runHeartbeatSweep({
      id: randomUUID(),
      sequence: 1,
      trigger: "manual",
      mode: "maintain",
      policy: DEFAULT_HEARTBEAT_POLICY,
      now: () => new Date(clockMs),
      signal: new AbortController().signal,
      onProgress: progress,
      runners: [
        {
          definition: defA,
          async execute() {
            clockMs += 150;
            return { status: "remediated", summary: "Fixed 1 item", remediatedCount: 1 };
          },
        },
        {
          definition: defB,
          async execute(signal) {
            return new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          },
        },
      ],
    });

    expect(run.startedAt).toBe("2026-11-27T12:00:00.000Z");
    expect(run.endedAt).not.toBeNull();
    expect(run.durationMs).toBeGreaterThanOrEqual(150);
    expect(run.status).toBe("failed");
    expect(run.actions[0]?.status).toBe("remediated");
    expect(run.actions[0]?.durationMs).toBe(150);
    expect(run.actions[1]?.status).toBe("failed");
    expect(run.actions[1]?.findings[0]?.code).toBe("action_timeout");
    expect(progress).toHaveBeenCalled();
  });

  it("ignores real symlink temp entries safely on disk", async () => {
    const dir = await makeTempDir("code60-hb-disk-");
    await writeFile(join(dir, "keep.json"), "{}");
    const res = await cleanStaleTempArtifacts(dir, [dir], Date.now() + 7_200_000, "inspect");
    expect(res.candidateCount).toBe(0);
  });
});

describe("timed-out maintenance never acts on stale state (#963)", () => {
  const nowMs = Date.parse("2026-11-27T12:00:00.000Z");
  const oldEnd = "2026-11-25T10:00:00.000Z";

  function held<T>() {
    let release: (value: T) => void = () => {};
    const promise = new Promise<T>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }

  /** A promise that resolves the first time the returned callback runs. */
  function reachedOnce() {
    let mark: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      mark = resolve;
    });
    return { reached, mark };
  }

  /**
   * Runs one action in a sweep with a short deadline and hands back its abandoned work. The work
   * sees the deadline's abort only once it has reached its held probe (`reached`), so a slow
   * machine cannot abort it earlier and leave the held point untested.
   */
  async function sweepThatTimesOut(
    actionId: string,
    reached: Promise<void>,
    work: (signal: AbortSignal) => Promise<unknown>,
  ): Promise<{ settled: Promise<unknown> }> {
    const def = HEARTBEAT_ACTIONS.find((entry) => entry.id === actionId);
    if (!def) throw new Error(`missing action ${actionId}`);
    let abandoned: Promise<unknown> = Promise.resolve();
    const workAbort = new AbortController();
    const run = await runHeartbeatSweep({
      id: randomUUID(),
      sequence: 1,
      trigger: "manual",
      mode: "maintain",
      policy: DEFAULT_HEARTBEAT_POLICY,
      now: () => new Date(nowMs),
      signal: new AbortController().signal,
      runners: [
        {
          definition: { ...def, timeoutMs: 20 },
          execute(signal) {
            let atProbe = false;
            const forward = () => {
              if (atProbe && signal.aborted) workAbort.abort(signal.reason);
            };
            signal.addEventListener("abort", forward, { once: true });
            void reached.then(() => {
              atProbe = true;
              forward();
            });
            abandoned = work(workAbort.signal);
            return abandoned.then(() => ({ status: "passed", summary: "done" }));
          },
        },
      ],
    });
    expect(run.actions[0]?.findings[0]?.code).toBe("action_timeout");
    await reached;
    expect(workAbort.signal.aborted).toBe(true);
    // Wrapped, as returning the promise itself would make this wait for the abandoned work.
    return { settled: abandoned.catch(() => undefined) };
  }

  async function pruneFixture(paths: string[], probe: (worktree: string) => Promise<unknown[]>) {
    const root = await makeTempDir("code60-hb-stale-");
    const removed: Array<{ repoDir: string; path: string; branch: string }> = [];
    const worktrees = paths.map((name) => ({
      path: join(root, name),
      branch: `code60/${name}`,
      createdAt: oldEnd,
      sizeBytes: null,
    }));
    const deps = makeFakeDeps(root, join(root, ".git"), {
      nowMs,
      removed,
      alivePids: new Set([4242]),
      worktrees,
    });
    deps.git.changedFiles = probe as Git["changedFiles"];
    const workspace = await openWorkspace(deps, root, {});
    for (const wt of worktrees) {
      await workspace.store.save({
        id: wt.branch.slice("code60/".length),
        agent: "claude",
        status: "finished",
        firstPrompt: "task",
        turns: 1,
        base: "a".repeat(40),
        branch: wt.branch,
        worktree: wt.path,
        ownerPid: 1,
        startedAt: oldEnd,
        endedAt: oldEnd,
      });
    }
    return { root, deps, workspace, removed, worktrees };
  }

  it.each(["pinned", "resumed"] as const)(
    "does not remove a worktree the user %s after the prune timed out",
    async (change) => {
      const probe = held<unknown[]>();
      const pinned = new Set<string>();
      const pinnedRunIds = new Set<string>();
      const { reached, mark } = reachedOnce();
      const { root, deps, workspace, removed } = await pruneFixture(["wt-a"], () => {
        mark();
        return probe.promise;
      });
      const options = (signal?: AbortSignal) => ({
        mode: "maintain" as const,
        autoPruneCleanWorktrees: true,
        minAgeMinutes: 1,
        pinnedWorktrees: new Set(pinned),
        pinnedRunIds: new Set(pinnedRunIds),
        currentPins: () => ({ worktrees: pinned, runIds: pinnedRunIds }),
        ...(signal ? { signal } : {}),
      });
      const { settled: abandoned } = await sweepThatTimesOut(
        "clean-worktree-prune",
        reached,
        (signal) => auditAndPruneWorktrees(deps, root, {}, options(signal)),
      );

      if (change === "pinned") pinned.add(join(root, "wt-a"));
      else {
        const record = await workspace.store.read("wt-a");
        await workspace.store.save({ ...record, status: "running", ownerPid: 4242 });
      }
      probe.release([]);
      await abandoned;

      expect(removed).toEqual([]);
      const after = await workspace.store.read("wt-a");
      expect(after.discardedAt).toBeUndefined();
      if (change === "resumed") expect(after.status).toBe("running");
      else {
        // Once the pin is gone a later sweep still cleans the eligible worktree.
        pinned.clear();
        deps.git.changedFiles = async () => [];
        const later = await auditAndPruneWorktrees(deps, root, {}, options());
        expect(later.prunedCount).toBe(1);
        expect(removed.map((entry) => entry.path)).toEqual([join(root, "wt-a")]);
      }
    },
  );

  it("keeps a second sweep off a worktree another sweep is still pruning, and prunes the rest", async () => {
    const probe = held<unknown[]>();
    let firstProbe = true;
    const { root, deps, removed, worktrees } = await pruneFixture(
      ["wt-a", "wt-b"],
      async (worktree) => {
        if (worktree.endsWith("wt-a") && firstProbe) {
          firstProbe = false;
          return probe.promise;
        }
        return [];
      },
    );
    const options = {
      mode: "maintain" as const,
      autoPruneCleanWorktrees: true,
      minAgeMinutes: 1,
    };
    const first = auditAndPruneWorktrees(deps, root, {}, options);
    await vi.waitFor(() => expect(firstProbe).toBe(false));
    const second = await auditAndPruneWorktrees(deps, root, {}, options);
    expect(second.prunedCount).toBe(1);
    expect(removed.map((entry) => entry.path)).toEqual([join(root, "wt-b")]);

    probe.release([]);
    expect((await first).prunedCount).toBe(1);
    expect(removed.map((entry) => entry.path).sort()).toEqual(
      worktrees.map((wt) => wt.path).sort(),
    );
  });

  it("does not interrupt a run that was resumed after dead-owner reconciliation timed out", async () => {
    const root = await makeTempDir("code60-hb-stale-owner-");
    const commandLine = held<string | undefined>();
    const firstCaller: number[] = [];
    const aliveGroups = new Set([7001, 7002]);
    const alivePids = new Set<number>();
    const deps = makeFakeDeps(root, join(root, ".git"), { alivePids, aliveGroups });
    const { reached, mark } = reachedOnce();
    deps.processes.commandLine = (pid) => {
      firstCaller.push(pid);
      mark();
      return commandLine.promise;
    };
    const workspace = await openWorkspace(deps, root, {});
    for (const [id, agentPid] of [
      ["run-one", 7001],
      ["run-two", 7002],
    ] as const) {
      await workspace.store.save({
        id,
        agent: "claude",
        status: "running",
        firstPrompt: "hi",
        turns: 1,
        base: "a".repeat(40),
        branch: `code60/${id}`,
        worktree: join(root, id),
        ownerPid: agentPid + 1000,
        agentPid,
        agentCommandLine: "claude --acp",
        startedAt: oldEnd,
      });
    }

    const { settled: abandoned } = await sweepThatTimesOut(
      "dead-owner-reconcile",
      reached,
      (signal) => reconcileWorkspaceRuns(deps, root, {}, "maintain", signal),
    );
    // The first run's leftover-agent probe is held; resume the other one with a live owner.
    expect(firstCaller).toHaveLength(1);
    const otherId = firstCaller[0] === 7001 ? "run-two" : "run-one";
    const other = await workspace.store.read(otherId);
    alivePids.add(5150);
    await workspace.store.save({ ...other, ownerPid: 5150, agentPid: 5151 });
    commandLine.release(undefined);
    await abandoned;

    const after = await workspace.store.read(otherId);
    expect(after.status).toBe("running");
    expect(after.ownerPid).toBe(5150);
    expect(after.agentPid).toBe(5151);
  });

  it("removes no temporary files once its deadline has passed", async () => {
    const removedPaths: string[] = [];
    const listing = held<string[]>();
    const { reached, mark } = reachedOnce();
    const fsOps: TempCleanupFs = {
      readdir(dir) {
        if (dir !== join("/tmp")) return Promise.resolve([]);
        mark();
        return listing.promise;
      },
      async lstat() {
        return {
          isDirectory: () => true,
          isFile: () => false,
          isSymbolicLink: () => false,
          mtimeMs: nowMs - 2 * 60 * 60_000,
        };
      },
      async rm(path) {
        removedPaths.push(path);
      },
    };
    const { settled: abandoned } = await sweepThatTimesOut(
      "temp-and-git-hygiene",
      reached,
      (signal) => cleanStaleTempArtifacts(join("/tmp"), [], nowMs, "maintain", fsOps, signal),
    );
    listing.release(["code60-index-old"]);
    await abandoned;
    expect(removedPaths).toEqual([]);
  });
});

describe("heartbeat finding bounds", () => {
  it("fits free-text findings to the saved schema without losing valid fields", () => {
    const [bounded, kept] = boundHeartbeatFindings([
      {
        code: "action_failed",
        audience: "user",
        severity: "error",
        title: "   ",
        summary: "s".repeat(500),
        howToFix: "   ",
        remediation: "escalate",
        targetLabel: "  ",
        targetHash: "NOT-A-HASH",
        runId: "Bad Run Id",
        count: -1,
        deepLink: { kind: "page", id: "x".repeat(100), label: " " },
      },
      {
        code: "action_failed",
        audience: "user",
        severity: "warning",
        title: "Kept",
        summary: "Kept summary",
        howToFix: "h".repeat(400),
        remediation: "escalate",
        targetLabel: "r".repeat(200),
        targetHash: "0123456789abcdef",
        runId: "run-1",
        count: 3,
      },
    ]);
    expect(bounded).toMatchObject({
      title: "Heartbeat finding",
      summary: "s".repeat(300),
      deepLink: { id: "x".repeat(64), label: "Open" },
    });
    for (const field of ["howToFix", "targetLabel", "targetHash", "runId", "count"])
      expect(bounded).not.toHaveProperty(field);
    expect(kept).toMatchObject({
      howToFix: "h".repeat(300),
      targetLabel: "r".repeat(120),
      targetHash: "0123456789abcdef",
      runId: "run-1",
      count: 3,
    });
  });
});
