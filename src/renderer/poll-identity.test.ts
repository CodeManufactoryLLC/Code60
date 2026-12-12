import { expect, it, vi } from "vitest";
import type { Polling } from "../bridge/index.js";
import { pollEveryProject, pollRequestIdentity } from "./poll-identity.js";

it("keeps Refresh on the displayed target and database address", () => {
  const scoped = (id: string, epoch: number) =>
    ({
      sources: [
        { key: "config", scope: { kind: "application", id: "configuration" } },
        { key: "history", scope: { kind: "target", id } },
        { key: "configurations", scope: { kind: "database", id: String(epoch) } },
      ],
    }) as Polling;
  const first = scoped("a", 7);
  expect(pollRequestIdentity(first)).toEqual({ projectId: "a", databaseEpoch: 7 });
  expect(pollRequestIdentity(scoped("b", 8))).toEqual({ projectId: "b", databaseEpoch: 8 });
  expect(pollRequestIdentity(first)).toEqual({ projectId: "a", databaseEpoch: 7 });
  expect(pollRequestIdentity({ paused: false, sources: [] })).toBeUndefined();
  expect(
    pollRequestIdentity({
      paused: false,
      sources: [first.sources[2] as Polling["sources"][number]],
    }),
  ).toEqual({ projectId: undefined, databaseEpoch: 7 });
});

/** A known project loaded as the runtime `runtime-<name>`. */
const runtime = (name: string) => ({
  id: `stored-${name}`,
  instanceId: `runtime-${name}`,
  path: `/work/${name}`,
  openedAt: "2026-12-01T00:00:00.000Z",
  loaded: { active: false, chatIds: [], workerIds: [] },
});

it("polls the shared sources and every loaded project's history in its own project", async () => {
  const poll = vi.fn(async () => {});
  await pollEveryProject(
    { poll },
    { databaseEpoch: 2, knownProjects: [runtime("a"), runtime("b")] },
  );
  expect(poll.mock.calls).toEqual([
    [["config", "configurations"], { databaseEpoch: 2 }],
    [["history"], { projectId: "runtime-a", databaseEpoch: 2 }],
    [["history"], { projectId: "runtime-b", databaseEpoch: 2 }],
  ]);
});

it("polls every project even when one fails, then reports the failure", async () => {
  const poll = vi.fn(async (_keys: unknown, identity?: { projectId?: string }) => {
    if (identity?.projectId === "runtime-a") throw new Error("This project is no longer open");
  });
  await expect(
    pollEveryProject({ poll }, { databaseEpoch: 2, knownProjects: [runtime("a"), runtime("b")] }),
  ).rejects.toThrow("no longer open");
  expect(poll).toHaveBeenCalledTimes(3);
  await pollEveryProject({ poll }, undefined);
  expect(poll).toHaveBeenLastCalledWith(["config", "configurations"], { databaseEpoch: undefined });
});
