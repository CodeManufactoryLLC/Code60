import { describe, expect, it } from "vitest";
import { HostSnapshots, type HostSnapshotsPorts } from "./host-snapshots.js";

type Run = { id: string; status: string };

/**
 * One loaded project: its chats (each with the workers it owns), the batches the person started
 * directly (no chat owns their runs) and its worktrees.
 */
function project(chats: Run[][], worktrees: number, manual: Run[][] = []) {
  const sessions = chats.map((_workers, index) => ({ chatGeneration: index + 1 }));
  return {
    state: {
      workspace: { dir: "/work/project" },
      batches: new Map(
        [...chats.flat().map((run) => [run]), ...manual].map((runs) => [
          { runs: () => runs },
          { active: true },
        ]),
      ),
      worktrees: { worktrees: Array.from({ length: worktrees }, (_, i) => ({ path: `/w/${i}` })) },
      conversations: {
        sessions,
        // The count the chat's own capacity check uses: its workers in an active status.
        liveWorkerCount: (session: { chatGeneration: number }) =>
          (chats[session.chatGeneration - 1] ?? []).filter((run) => run.status !== "finished")
            .length,
      },
    },
  };
}

function snapshots(relayOwners: number[], projects: ReturnType<typeof project>[]): HostSnapshots {
  return new HostSnapshots({
    projects: { all: () => projects, run: (_owner: unknown, read: () => number) => read() },
    relay: {
      workerSnapshot: () => ({
        liveIds: relayOwners.flatMap((count, owner) =>
          Array.from({ length: count }, (_, i) => `relay-${owner}-${i}`),
        ),
      }),
      busiestWorkerCount: () => Math.max(0, ...relayOwners),
    },
  } as unknown as HostSnapshotsPorts);
}

const idle = (id: string): Run => ({ id, status: "idle" });

describe("HostSnapshots.workload (#1165)", () => {
  it("reports the busiest owner apart from the machine-wide count", () => {
    // Relay has 3 workers, a Custom Assistant 1, one chat 2 and another chat 3: 9 in all, and no
    // owner has more than 3.
    const workload = snapshots(
      [3, 1],
      [
        project(
          [
            [idle("a"), idle("b")],
            [idle("c"), idle("d"), idle("e")],
          ],
          5,
        ),
      ],
    ).workload();
    expect(workload).toEqual({ liveWorkers: 9, busiestOwnerWorkers: 3, worktrees: 5 });
  });

  it("takes the busiest owner from a project chat when it outnumbers Relay", () => {
    const chat = [idle("a"), idle("b"), idle("c"), idle("d")];
    expect(snapshots([1], [project([chat], 4)]).workload().busiestOwnerWorkers).toBe(4);
  });

  it("leaves a chat's ended workers out of its owner count", () => {
    const chat = [idle("a"), { id: "b", status: "finished" }];
    expect(snapshots([], [project([chat], 2)]).workload().busiestOwnerWorkers).toBe(1);
  });

  it("leaves a batch the person started directly out of the busiest owner (#1165)", () => {
    // Eight runs at a limit of 4: the batch's own admission starts 4 and keeps 4 queued. It
    // refuses nothing and cannot pass its limit, so it is no owner at its limit. The chat's one
    // worker is the busiest owner.
    const batch = [
      ...["m1", "m2", "m3", "m4"].map(idle),
      ...["m5", "m6", "m7", "m8"].map((id) => ({ id, status: "queued" })),
    ];
    const workload = snapshots([], [project([[idle("a")]], 1, [batch])]).workload();
    expect(workload).toEqual({ liveWorkers: 9, busiestOwnerWorkers: 1, worktrees: 1 });
  });

  it("is zero with no workers anywhere", () => {
    expect(snapshots([], []).workload()).toEqual({
      liveWorkers: 0,
      busiestOwnerWorkers: 0,
      worktrees: 0,
    });
  });
});
