import { describe, expect, it } from "vitest";
import type { KnownProject, PollState, WorktreeListing } from "../bridge/index.js";
import { ALL_PROJECTS } from "./plugins/index.js";
import {
  findWorktree,
  formatWorktreeSize,
  type WorktreeState,
  worktreesView,
} from "./worktrees.js";

describe("worktree sizes", () => {
  it("formats logical sizes in binary units", () => {
    expect(formatWorktreeSize(0)).toBe("0 B");
    expect(formatWorktreeSize(1023)).toBe("1023 B");
    expect(formatWorktreeSize(1024)).toBe("1 KiB");
    expect(formatWorktreeSize(1024 ** 2)).toBe("1 MiB");
    expect(formatWorktreeSize(1024 ** 3)).toBe("1 GiB");
  });

  it("labels unavailable or invalid measurements as unknown", () => {
    for (const size of [null, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatWorktreeSize(size)).toBe("Unknown");
    }
  });
});

describe("worktrees of every loaded project", () => {
  const worktree = (path: string) =>
    ({
      path,
      branch: "main",
      head: "abc",
      createdAt: null,
      sizeBytes: null,
    }) as unknown as WorktreeListing["worktrees"][number];
  /** A project loaded as the runtime `id`; without a stored ID the database did not save it. */
  const open = (id: string, path: string, knownId?: string): KnownProject => ({
    id: knownId ?? id,
    instanceId: id,
    ...(knownId ? {} : { unsaved: true as const }),
    path,
    openedAt: "",
    loaded: { active: false, chatIds: [], workerIds: [] },
  });
  const state: WorktreeState = {
    projectViews: {
      "runtime-a": {
        detail: { worktrees: { repository: "alpha", worktrees: [worktree("/repos/alpha")] } },
      },
      "runtime-b": {
        detail: { worktrees: { repository: "beta", worktrees: [worktree("/repos/beta/wt")] } },
      },
      "runtime-c": { detail: { worktrees: { repository: null, worktrees: [] } } },
    },
    snapshot: {
      knownProjects: [
        open("runtime-a", "/repos/alpha", "stored-a"),
        open("runtime-b", "/repos/beta", "stored-b"),
        open("runtime-d", "/repos/delta"),
        open("runtime-c", "/repos/gamma", "stored-c"),
        { id: "stored-e", path: "/repos/unloaded", openedAt: "" },
      ],
    },
  };

  it("lists each project's worktrees, notes plain folders and projects still being read", () => {
    const all = worktreesView(state, ALL_PROJECTS);
    expect(all.rows.map((row) => [row.id, row.project, row.owner, row.repository])).toEqual([
      ["/repos/alpha", "alpha", "runtime-a", "alpha"],
      ["/repos/beta/wt", "beta", "runtime-b", "beta"],
    ]);
    // Only loaded known projects can be filtered on: an unloaded one has no listing to read.
    expect(all.projects.map((project) => project.id)).toEqual(["stored-a", "stored-b", "stored-c"]);
    expect([all.loaded, all.plain, all.pending]).toEqual([4, ["gamma"], ["delta"]]);
  });

  it("narrows to the chosen project, and shows every project for a stale filter", () => {
    const beta = worktreesView(state, "stored-b");
    expect([beta.filter, beta.loaded, beta.rows.map((row) => row.id)]).toEqual([
      "stored-b",
      1,
      ["/repos/beta/wt"],
    ]);
    expect(worktreesView(state, "stored-e").filter).toBe(ALL_PROJECTS);
    expect(worktreesView(undefined, ALL_PROJECTS)).toMatchObject({
      loaded: 0,
      rows: [],
      waiting: true,
    });
    expect(worktreesView(state, ALL_PROJECTS).waiting).toBeUndefined();
  });

  it("names the project of the reported poll's error, while that project is in view", () => {
    const failed = {
      ...state,
      snapshot: {
        ...state.snapshot,
        polling: {
          sources: [
            {
              key: "worktrees",
              scope: { kind: "target", id: "runtime-b" },
              lastError: "git failed",
            } as unknown as PollState,
          ],
        },
      },
    };
    expect(worktreesView(failed, ALL_PROJECTS).error).toBe(
      "Could not read the worktrees of beta. git failed",
    );
    expect(worktreesView(failed, "stored-b").error).toBe(
      "Could not read the worktrees of beta. git failed",
    );
    expect(worktreesView(failed, "stored-a").error).toBeUndefined();
    expect(worktreesView(state, ALL_PROJECTS).error).toBeUndefined();
  });

  it("finds a listed worktree and the project runtime that lists it", () => {
    expect(findWorktree(state, "/repos/beta/wt")).toMatchObject({
      owner: "runtime-b",
      worktree: { path: "/repos/beta/wt" },
    });
    expect(findWorktree(state, "/nowhere")).toBeUndefined();
    expect(findWorktree(state, undefined)).toBeUndefined();
  });
});
