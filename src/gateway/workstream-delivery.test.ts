import { expect, it, vi } from "vitest";
import { workstreamDelivery } from "./workstream-delivery.js";

it("finds a branch's worktree without sizing every worktree of the project", async () => {
  const listWorktrees = vi.fn(async () => [
    { path: "/work/a", branch: "code60/a", createdAt: null, sizeBytes: null },
  ]);
  const delivery = workstreamDelivery({
    github: {},
    git: {
      listWorktrees,
      resolveCommit: async () => "c".repeat(40),
      changedFiles: async () => [],
    },
    review: async () => {
      throw new Error("unused");
    },
    usage: {},
  } as never);
  await expect(delivery.tip("/project", "code60/a")).resolves.toEqual({
    commit: "c".repeat(40),
    uncommitted: false,
  });
  // Sizes walk every file of every worktree, which made each delivery and review take minutes.
  expect(listWorktrees).toHaveBeenCalledExactlyOnceWith("/project", { sizes: false });
});
