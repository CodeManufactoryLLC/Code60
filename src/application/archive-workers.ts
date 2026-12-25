import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  type CoreDeps,
  commandDeps,
  discardRun,
  listRuns,
  openWorkspace,
  type RunRecord,
} from "../core/index.js";
import { diagnosticMessage } from "../platform/index.js";

/**
 * Removes the workers `owned` picks among a project's runs: each one's worktree and its local
 * `code60/` branch (Git refuses any other branch), then its run record. A running worker, or one
 * whose agent may still be alive, is refused by `discardRun` and reported, never forced. Nothing
 * outside the project's own Git repository and run records is touched, and nothing is pushed.
 * Returns what could not be removed; `removed` hears of each worker whose worktree it removed.
 */
export type WorkerCleanup = (
  project: string,
  owned: (record: RunRecord) => boolean,
  removed?: (record: RunRecord) => void,
) => Promise<string[]>;

export function workerCleanup(
  deps: CoreDeps,
  env: Readonly<Record<string, string | undefined>>,
): WorkerCleanup {
  return async (project, owned, removed) => {
    const name = basename(project);
    let runs: Awaited<ReturnType<typeof listRuns>>;
    let cmd: ReturnType<typeof commandDeps>;
    let repo: string;
    let records: string;
    try {
      const workspace = await openWorkspace(deps, project, env);
      cmd = commandDeps(deps, workspace);
      repo = workspace.repo?.topLevel ?? workspace.dir;
      records = workspace.store.dir;
      runs = await listRuns(cmd);
    } catch {
      return [`The workers in ${name} could not be read, so their worktrees were left in place.`];
    }
    const notRemoved: string[] = [];
    for (const { record } of runs) {
      if (!owned(record)) continue;
      const label = record.handle ?? record.id.slice(0, 8);
      try {
        // One already discarded has no worktree left, so it is not heard of as removed.
        if (record.branch !== null && record.discardedAt === undefined) {
          await discardRun(cmd, repo, record.id, async () => true);
          removed?.(record);
        }
        await rm(join(records, record.id), { recursive: true, force: true });
      } catch (cause) {
        notRemoved.push(`Worker ${label} in ${name}: ${diagnosticMessage(cause)}`);
      }
    }
    return notRemoved;
  };
}
