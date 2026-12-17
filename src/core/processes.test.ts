import { describe, expect, it } from "vitest";
import { createFakeHost } from "../platform/index.js";
import {
  type AgentOwnership,
  createProcesses,
  LEADER_START_WINDOW_MS,
  type Processes,
  recordedAgentAlive,
  recordedAgentOwnership,
  recordedEndedMs,
  runEndedMs,
} from "./processes.js";
import type { RunRecord } from "./record-schemas.js";
import type { RunEvent } from "./types.js";

const run = (over: Partial<RunRecord> = {}): RunRecord => ({
  id: "run-1",
  agent: "claude",
  status: "finished",
  firstPrompt: "fix it",
  turns: 1,
  base: "abc",
  branch: "code60/run-1",
  worktree: "/repo.worktrees/run-1",
  ownerPid: 7,
  startedAt: "2026-11-27T08:00:00.000Z",
  ...over,
});
const events = (list: RunEvent[] = []) => ({ readEvents: async () => list });

describe("leftover ownership checks", () => {
  it("reads process and group state through the host platform", async () => {
    const host = createFakeHost({
      processes: [42],
      groups: [42],
      commandLines: { 42: "node agent" },
    });
    const processes = createProcesses(host);
    expect(processes.isAlive(42)).toBe(true);
    expect(processes.isAlive(43)).toBe(false);
    expect(processes.groupAlive(42)).toBe(true);
    expect(await processes.commandLine(42)).toBe("node agent");
    expect(await processes.commandLine(43)).toBeUndefined();
  });

  it("treats a record without an agent process as not alive", async () => {
    const processes = createProcesses(createFakeHost({ groups: [42] }));
    expect(await recordedAgentAlive(processes, events(), run())).toBe(false);
    expect(await recordedAgentAlive(processes, events(), run({ agentPid: 42 }))).toBe(true);
    expect(await recordedAgentAlive(processes, events(), run({ agentPid: 43 }))).toBe(false);
  });

  it("asks politely first and forces a group that does not stop", () => {
    const host = createFakeHost({ groups: [42], stubbornGroups: [42] });
    const processes = createProcesses(host);
    processes.stopGroup(42, false);
    expect(processes.groupAlive(42)).toBe(true);
    processes.stopGroup(42, true);
    expect(processes.groupAlive(42)).toBe(false);
    expect(host.stops.map((stop) => stop.force)).toEqual([false, true]);
  });

  it("refuses to stop a group that cannot be an agent's", () => {
    const processes = createProcesses(createFakeHost());
    for (const group of [0, 1, -1, 1.5, Number.NaN])
      expect(() => processes.stopGroup(group, true)).toThrow("refusing to signal");
  });
});

describe("recorded agent ownership", () => {
  const startedAt = "2026-11-27T08:00:00.000Z";
  const endedAt = "2026-11-27T08:05:00.000Z";
  const at = (iso: string, offsetMs = 0) => Date.parse(iso) + offsetMs;
  const record = run({
    agentPid: 42,
    agentCommandLine: "claude --acp",
    startedAt,
    endedAt,
    worktree: "/repo.worktrees/run-1",
  });
  const { agentCommandLine: _, ...unrecorded } = record;
  const ownership = (processes: Processes, over: object = {}, endedMs?: number) =>
    recordedAgentOwnership(processes, { ...record, ...over }, endedMs);

  it("is none without a recorded ID or a live group", async () => {
    const processes = createProcesses(createFakeHost({ processes: [43], groups: [43] }));
    expect(await recordedAgentOwnership(processes, {})).toBe("none");
    expect(await ownership(processes)).toBe("none");
    // A historical identity changes nothing once the group is gone.
    expect(await ownership(processes, { agentIdentity: { createdAt: "1" } })).toBe("none");
  });

  it("is unknown for a historical identity whenever the group exists", async () => {
    const processes = createProcesses(
      createFakeHost({ processes: [42], groups: [42], commandLines: { 42: "claude --acp" } }),
    );
    expect(await ownership(processes, { agentIdentity: { createdAt: "1" } })).toBe("unknown");
    expect(await ownership(processes, { ownerIdentity: { createdAt: "1" } })).toBe("unknown");
  });

  it("decides a live leader by its recorded command line", async () => {
    const equal = createProcesses(
      createFakeHost({ processes: [42], groups: [42], commandLines: { 42: "claude --acp" } }),
    );
    expect(await ownership(equal)).toBe("owned");
    const different = createProcesses(
      createFakeHost({
        processes: [42],
        groups: [42],
        commandLines: { 42: "/usr/libexec/assessmentagent" },
        // A stranger stays a stranger whatever its directory and start time.
        groupMembers: {
          42: [{ pid: 42, startedAt: at(startedAt), workingDirectory: record.worktree }],
        },
      }),
    );
    expect(await ownership(different)).toBe("stranger");
    const unreadable: Processes = {
      ...equal,
      isAlive: () => true,
      commandLine: async () => undefined,
    };
    expect(await ownership(unreadable)).toBe("unknown");
  });

  it("ties a live leader without a recorded command line by its own start and directory", async () => {
    const leader = (startedMs: number, workingDirectory = record.worktree) =>
      createProcesses(
        createFakeHost({
          processes: [42],
          groups: [42],
          groupMembers: { 42: [{ pid: 42, startedAt: startedMs, workingDirectory }] },
        }),
      );
    expect(await recordedAgentOwnership(leader(at(startedAt, 1_000)), unrecorded)).toBe("owned");
    expect(
      await recordedAgentOwnership(
        leader(at(startedAt, LEADER_START_WINDOW_MS + 60_000)),
        unrecorded,
      ),
    ).toBe("stranger");
    expect(
      await recordedAgentOwnership(leader(at(startedAt, 1_000), "/elsewhere"), unrecorded),
    ).toBe("stranger");
  });

  it("ties a group whose leader exited by a member that worked in the run", async () => {
    const member = (startedMs: number) =>
      createProcesses(
        createFakeHost({
          processes: [43],
          groups: [42],
          groupMembers: {
            42: [{ pid: 43, startedAt: startedMs, workingDirectory: `${record.worktree}/app` }],
          },
        }),
      );
    const ended = at(endedAt);
    expect(await ownership(member(at(startedAt, 60_000)), {}, ended)).toBe("owned");
    // Started after the run ended: someone else's process in the same directory.
    expect(await ownership(member(at(endedAt, 60 * 60_000)), {}, ended)).toBe("stranger");
    // Without a known end, any start after the run's own counts.
    expect(await ownership(member(at(endedAt, 60 * 60_000)))).toBe("owned");
  });

  it("is unknown when members cannot be listed or the start time cannot be read", async () => {
    const unlisted = createProcesses(createFakeHost({ groups: [42], groupMembers: { 42: [] } }));
    expect(await ownership(unlisted)).toBe("unknown");
    const listed = createProcesses(
      createFakeHost({
        processes: [43],
        groups: [42],
        groupMembers: { 42: [{ pid: 43, startedAt: at(startedAt), workingDirectory: "/" }] },
      }),
    );
    expect(await ownership(listed, { startedAt: "not a date" })).toBe("unknown");
    expect(await recordedAgentOwnership(listed, { agentPid: 42 })).toBe("unknown");
  });

  it("counts only owned and unknown groups as alive", async () => {
    const answer = (claim: Awaited<ReturnType<Processes["claimingMember"]>>): Processes => ({
      isAlive: () => false,
      groupAlive: (pgid) => pgid === 42,
      commandLine: async () => undefined,
      claimingMember: async () => claim,
      stopGroup: () => undefined,
    });
    const cases: [Processes, object, AgentOwnership, boolean][] = [
      [answer(null), { agentPid: 43 }, "none", false],
      [answer({ pid: 43 }), {}, "owned", true],
      [answer(undefined), {}, "stranger", false],
      [answer(null), {}, "unknown", true],
    ];
    for (const [processes, over, expected, alive] of cases) {
      expect(await ownership(processes, over)).toBe(expected);
      expect(await recordedAgentAlive(processes, events(), { ...record, ...over })).toBe(alive);
    }
  });

  it("reads when a run ended from its record alone", () => {
    expect(recordedEndedMs({ endedAt })).toBe(at(endedAt));
    expect(recordedEndedMs({})).toBeUndefined();
    expect(recordedEndedMs({ endedAt: "never" })).toBeUndefined();
  });

  it("passes a recorded end to the claim of a leaderless group", async () => {
    const claims: unknown[] = [];
    const processes: Processes = {
      isAlive: () => false,
      groupAlive: () => true,
      commandLine: async () => undefined,
      claimingMember: async (_pgid, claim) => {
        claims.push(claim);
        return undefined;
      },
      stopGroup: () => undefined,
    };
    expect(await recordedAgentAlive(processes, events(), record)).toBe(false);
    expect(claims).toEqual([
      { directory: record.worktree, startedFrom: at(startedAt), startedUntil: at(endedAt) },
    ]);
  });

  it("reads when an ended run without an end time ended from its last ended status", async () => {
    const { endedAt: _ended, ...open } = record;
    const interruptedAt = "2026-11-27T08:03:00.000Z";
    const ledger = events([
      { runId: "run-1", at: "2026-11-27T08:01:00.000Z", type: "status", status: "running" },
      { runId: "run-1", at: interruptedAt, type: "status", status: "interrupted" },
      { runId: "run-1", at: "2026-11-27T08:04:00.000Z", type: "status", status: "running" },
    ] as RunEvent[]);
    expect(await runEndedMs(ledger, { ...open, status: "interrupted" })).toBe(at(interruptedAt));
    expect(await runEndedMs(ledger, record)).toBe(at(endedAt));
    expect(await runEndedMs(ledger, { ...open, status: "running" })).toBeUndefined();
    expect(await runEndedMs(events(), open)).toBeUndefined();
    const unreadable = { readEvents: async () => Promise.reject(new Error("gone")) };
    expect(await runEndedMs(unreadable, open)).toBeUndefined();
  });

  it("bounds a leaderless group by the stored end of a run that recorded none", async () => {
    const { endedAt: _ended, agentCommandLine: _line, ...open } = record;
    const interruptedAt = "2026-11-27T08:03:00.000Z";
    const ledger = events([
      { runId: "run-1", at: interruptedAt, type: "status", status: "interrupted" },
    ] as RunEvent[]);
    // Only a member that started after the run ended works in its worktree.
    const processes = createProcesses(
      createFakeHost({
        groups: [42],
        groupMembers: {
          42: [{ pid: 50, workingDirectory: open.worktree, startedAt: at(interruptedAt, 60_000) }],
        },
      }),
    );
    const interrupted = { ...open, status: "interrupted" as const };
    expect(await recordedAgentAlive(processes, ledger, interrupted)).toBe(false);
    expect(await recordedAgentOwnership(processes, interrupted, at(interruptedAt))).toBe(
      "stranger",
    );
  });
});
