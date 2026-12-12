import { describe, expect, it } from "vitest";
import type { Polling, PollResult, PollState } from "../bridge/index.js";
import { ALL_PROJECTS } from "./plugins/index.js";
import { pollSourceIdentity } from "./poll-identity.js";
import { findPollSource, lastResultText, pollingView, pollRows, statusText } from "./polling.js";

const result = (id: number, trigger: PollResult["trigger"], ok: boolean): PollResult => ({
  id,
  at: id,
  durationMs: 1,
  trigger,
  ok,
  error: ok ? null : "failed",
});
const source = (key: PollState["key"], history: PollResult[]): PollState => ({
  key,
  setting: { intervalMs: 5000, idleIntervalMs: 30000 },
  status: "healthy",
  effectiveIntervalMs: 30000,
  polledAt: 2,
  succeededAt: 2,
  durationMs: 1,
  nextAt: null,
  failures: 0,
  lastError: null,
  history,
});

describe("polling page", () => {
  it("summarizes the last result with its outcome, trigger, and duration", () => {
    expect(lastResultText(undefined)).toBe("None yet");
    expect(lastResultText({ ...result(1, "manual", true), durationMs: 23 })).toBe(
      "Success, manual, 23 ms",
    );
    expect(lastResultText(result(2, "timer", false))).toBe("Failed, timer, 1 ms");
  });

  it("nests an expanded source's results below it, newest first", () => {
    const sources = [
      source("history", [result(1, "timer", true), result(2, "manual", false)]),
      source("config", [result(3, "timer", true)]),
    ];
    expect(pollRows(sources, new Set()).map((row) => row.id)).toEqual(["history", "config"]);
    const rows = pollRows(sources, new Set(["history"]));
    expect(rows.map((row) => [row.id, row.parent])).toEqual([
      ["history", undefined],
      ["history:2", "history"],
      ["history:1", "history"],
      ["config", undefined],
    ]);
    expect(rows[0]?.lastResult).toBe("Failed, manual, 1 ms");
    expect(rows[1]?.lastResult).toBe("1 ms: failed");
    expect(rows[1]?.status).toBe("failed");
  });

  it("lists the shared sources and every loaded project's own, each named by its project", () => {
    const target = (id: string, key: PollState["key"]): PollState => ({
      ...source(key, [result(1, "timer", true)]),
      scope: { kind: "target", id },
    });
    const config = { ...source("config", []), scope: { kind: "application" as const, id: "c" } };
    const polling: Polling = {
      paused: false,
      sources: [config, target("runtime-a", "history")],
      projects: [
        target("runtime-a", "history"),
        target("runtime-b", "history"),
        target("runtime-gone", "history"),
      ],
    };
    const snapshot = {
      polling,
      databaseEpoch: 4,
      knownProjects: [
        {
          id: "stored-a",
          instanceId: "runtime-a",
          path: "/repos/alpha",
          openedAt: "",
          loaded: { active: false, chatIds: [], workerIds: [] },
        },
        {
          id: "stored-b",
          instanceId: "runtime-b",
          path: "/repos/beta",
          openedAt: "",
          loaded: { active: false, chatIds: [], workerIds: [] },
        },
        { id: "stored-c", path: "/repos/gamma", openedAt: "" },
      ],
    };
    const all = pollingView(snapshot, ALL_PROJECTS);
    // Only loaded projects can be filtered on; a source of no loaded project is left out.
    expect(all.projects.map((project) => project.id)).toEqual(["stored-a", "stored-b"]);
    const rows = pollRows(all.sources, new Set(["runtime-b:history"]));
    expect(rows.map((row) => [row.id, row.parent, row.project])).toEqual([
      ["config", undefined, ""],
      ["runtime-a:history", undefined, "alpha"],
      ["runtime-b:history", undefined, "beta"],
      ["runtime-b:history:1", "runtime-b:history", "beta"],
    ]);
    const beta = pollingView(snapshot, "stored-b");
    expect([beta.filter, beta.sources.map((entry) => entry.scope?.id)]).toEqual([
      "stored-b",
      ["runtime-b"],
    ]);
    expect(pollingView(snapshot, "stored-c").filter).toBe(ALL_PROJECTS);
    expect(pollingView(undefined, ALL_PROJECTS).sources).toEqual([]);
    // Poll now reaches the row's own project, and a shared source names none.
    const named = findPollSource(polling, "runtime-b:history");
    expect(named && pollSourceIdentity(named, snapshot)).toEqual({
      projectId: "runtime-b",
      databaseEpoch: 4,
    });
    const shared = findPollSource(polling, "config");
    expect(shared && pollSourceIdentity(shared, snapshot)).toEqual({
      projectId: undefined,
      databaseEpoch: 4,
    });
    expect(findPollSource(polling, undefined)).toBeUndefined();
    // Without a per-project list, the project sources of the request's project stand in.
    const { projects: _projects, ...older } = polling;
    expect(findPollSource(older, "runtime-a:history")?.scope?.id).toBe("runtime-a");
  });

  it("writes source states in sentence case", () => {
    expect(statusText("healthy")).toBe("Healthy");
    expect(statusText("unavailable")).toBe("Unavailable");
  });
});
