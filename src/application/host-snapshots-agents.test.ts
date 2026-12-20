import { expect, it } from "vitest";
import { HostSnapshots, type HostSnapshotsPorts } from "./host-snapshots.js";

it("counts only running spec chats and their workers once per run", () => {
  const run = (id: string, status = "running") => ({ id, status });
  const owner = { spec: { id: "spec-a" }, chat: { runs: () => [run("owner")] } };
  const other = { spec: { id: "spec-b" }, chat: { runs: () => [run("other", "idle")] } };
  const runs = [run("worker"), run("waiting", "waiting"), run("unrelated"), run("second")];
  const state = {
    conversations: {
      sessions: [owner, other, { chat: { runs: () => [run("plain")] } }],
      workerOwner: (id: string) => {
        if (id === "unrelated") return undefined;
        return id === "second" ? other : owner;
      },
    },
    batches: new Map([
      [{ runs: () => runs }, true],
      [{ runs: () => [run("worker")] }, true],
    ]),
  };
  const snapshots = new HostSnapshots({
    projects: { all: () => [{ state }] },
  } as unknown as HostSnapshotsPorts);
  expect(snapshots.workingSpecAgents()).toEqual(
    new Map([
      ["spec-a", 2],
      ["spec-b", 1],
    ]),
  );
});
