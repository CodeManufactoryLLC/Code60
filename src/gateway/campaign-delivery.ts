import {
  type CampaignDelivery,
  GithubError,
  type GithubService,
  type HostGithub,
} from "../application/index.js";
import type { GithubWriteResult } from "../contracts/index.js";
import type { CoreDeps } from "../core/index.js";
import type { UsageStore } from "../usage/index.js";
import type { ChangeReviewRun } from "./change-review.js";

export interface CampaignDeliveryPorts {
  github: Pick<HostGithub, "forProject" | "pushBranch" | "fetchBase">;
  git: Pick<
    CoreDeps["git"],
    | "listWorktrees"
    | "resolveCommit"
    | "changedFiles"
    | "commitWorktree"
    | "mergeBase"
    | "commitDiff"
    | "exportTree"
    | "branchHeads"
  >;
  review: ChangeReviewRun;
  usage: Pick<UsageStore, "turnTime">;
}

const refused = (result: GithubWriteResult & { reason?: string }) =>
  new GithubError(result.problem ?? "invalid-response", null, result.uncertain);

/** A campaign's way out of Code60: its own branches, the project's GitHub repository. */
export function campaignDelivery({
  github,
  git,
  review,
  usage,
}: CampaignDeliveryPorts): CampaignDelivery {
  const use = <T>(project: string, operation: (service: GithubService) => Promise<T>) =>
    github.forProject(project, operation);
  const need = <T>(operation: T | undefined): T => {
    if (!operation) throw new Error("This build of Code60 cannot do this.");
    return operation;
  };
  const worktree = async (project: string, branch: string) => {
    // Only the path is wanted. Sizing every worktree walks all their files, which took minutes.
    const found = (await git.listWorktrees(project, { sizes: false })).find(
      (entry) => entry.branch === branch,
    );
    return found?.path;
  };
  return {
    async tip(project, branch, message) {
      const path = await worktree(project, branch);
      let commit = await git.resolveCommit(project, `refs/heads/${branch}`);
      if (path && message) commit = await need(git.commitWorktree)(path, branch, message);
      // A branch without a worktree holds only what is committed.
      const uncommitted = !!path && (await git.changedFiles(path, commit)).length > 0;
      return { commit, uncommitted };
    },
    async push(project, branch, commit, force) {
      await github.pushBranch(project, branch, branch, commit, force);
    },
    heads: (project) => need(git.branchHeads)(project),
    repository: (project) => use(project, (service) => service.repositoryDefaults(project)),
    find: (project, branch) => use(project, (service) => service.branchPulls(project, branch)),
    branches: (project) => use(project, (service) => service.pullBranches(project)),
    pull: (project, number) => use(project, (service) => service.pullState(project, number)),
    remarks: (project, number) => use(project, (service) => service.pullRemarks(project, number)),
    open: (project, pull) => use(project, (service) => service.openBranchPull(project, pull)),
    edit: (project, number, change) =>
      use(project, (service) => service.editPull(project, number, change)),
    async merge(project, merge) {
      const result = await use(project, (service) => service.mergePull(project, merge));
      if (!result.done) throw refused(result);
      return { queued: result.queued };
    },
    async write(project, write) {
      const result = await use(project, (service) => service.write(project, write));
      if (!result.done) throw refused(result);
    },
    async update(project, branch, base) {
      const path = await worktree(project, branch);
      if (!path) throw new Error(`${branch} has no worktree to update.`);
      const head = await git.resolveCommit(project, `refs/heads/${branch}`);
      if ((await git.changedFiles(path, head)).length)
        throw new Error(`The worktree of ${branch} has uncommitted files. Commit them first.`);
      const commit = await github.fetchBase(project, base);
      return need(git.mergeBase)(path, branch, commit);
    },
    async review(
      project,
      { branch, commit, base, title, brief, instructions, campaignRules },
      conversationId,
    ) {
      const from = await github.fetchBase(project, base);
      const diff = await need(git.commitDiff)(project, from, commit);
      if (!diff.trim()) throw new Error(`${branch} has no committed changes against ${base}.`);
      return review(
        {
          instructions,
          title,
          intent: brief,
          requirements: [],
          notes: "",
          diff,
          ...(campaignRules ? { campaignRules } : {}),
        },
        (dest, signal) => need(git.exportTree)(project, commit, dest, signal),
        conversationId,
      );
    },
    turnTime: (conversationIds, since) => usage.turnTime(conversationIds, since),
  };
}
