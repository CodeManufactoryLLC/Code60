import type { ChangedFile, Git, WorktreeSpec } from "../../git/index.js";

/**
 * A workspace request the kernel will not serve. `usage` is invalid input and `refused` is a
 * request the kernel declines; callers map them onto their own error types.
 */
export class WorkspaceError extends Error {
  override name = "WorkspaceError";
  constructor(
    readonly kind: "usage" | "refused",
    message: string,
  ) {
    super(message);
  }
}

/** Why a run works directly in its directory when nobody asked for that. */
export type NoWorktreeReason = "not_a_repository" | "no_commits";

interface WorkspaceRequest {
  /** The directory the run was asked to work in. */
  dir: string;
  /** The Git repository containing `dir`, or null when there is none. */
  repo: { topLevel: string } | null;
  /** Explicit choice. Omitted: a worktree when the repository has a commit, otherwise direct. */
  mode?: "direct" | "worktree";
  /** Never fall back to the shared directory. */
  requireIsolation?: boolean;
  /** Revision the worktree starts from. Defaults to `HEAD`. */
  base?: string;
}

type WorkspacePlan =
  /** Each run gets its own worktree, started from the resolved commit `base`. */
  | { kind: "worktree"; base: string }
  /** Runs work in `dir` itself. `reason` is set when that was a fallback, not a choice. */
  | { kind: "direct"; reason?: NoWorktreeReason };

/** Rejects contradictory requests before anything is read or created. */
export function checkWorkspaceRequest(
  request: Pick<WorkspaceRequest, "mode" | "requireIsolation" | "base">,
): void {
  if (request.mode === "direct" && (request.requireIsolation || request.base !== undefined))
    throw new WorkspaceError("refused", "Direct execution cannot use isolation or a Git base.");
}

/**
 * K7: decides where a run works (KB-ARCH-013 section 2.2). Direct always uses the supplied
 * directory, even inside Git; `worktree` and `requireIsolation` never fall back to it. Nothing is
 * created here: `createWorktree` does that when the run starts.
 */
export async function prepareWorkspace(
  git: Pick<Git, "resolveCommit">,
  request: WorkspaceRequest,
): Promise<WorkspacePlan> {
  checkWorkspaceRequest(request);
  if (request.mode === "direct") return { kind: "direct" };
  let reason: NoWorktreeReason;
  if (request.repo === null) {
    if (request.base !== undefined)
      throw new WorkspaceError(
        "usage",
        `--base needs a Git repository, and ${request.dir} is not in one`,
      );
    reason = "not_a_repository";
  } else {
    try {
      const base = await git.resolveCommit(request.repo.topLevel, request.base ?? "HEAD");
      return { kind: "worktree", base };
    } catch (error) {
      if (request.base !== undefined)
        throw new WorkspaceError("usage", error instanceof Error ? error.message : String(error));
      // HEAD resolves to no commit only in a repository that has none yet.
      reason = "no_commits";
    }
  }
  if (request.requireIsolation || request.mode === "worktree")
    throw new WorkspaceError(
      "refused",
      "Set up Git with an initial commit before starting desktop workers.",
    );
  return { kind: "direct", reason };
}

/** K7: creates a run's worktree. `signal` cancels a creation that has not finished. */
export function createWorktree(
  git: Pick<Git, "addWorktree">,
  spec: WorktreeSpec,
  signal?: AbortSignal,
): Promise<void> {
  return signal ? git.addWorktree(spec, signal) : git.addWorktree(spec);
}

/** What a diff reads: a checkout and the commit it is compared with. */
export interface DiffTarget {
  readonly worktree: string;
  readonly base: string;
}

/** K7: the diff target of a run, or a refusal when the run has no separate checkout to compare. */
export function diffTarget(run: {
  id: string;
  worktree: string;
  base: string | null;
  discardedAt?: string | undefined;
}): DiffTarget {
  if (run.discardedAt !== undefined)
    throw new WorkspaceError("refused", `run ${run.id} was discarded`);
  if (run.base === null)
    throw new WorkspaceError(
      "refused",
      `run ${run.id} ran directly in ${run.worktree} without a worktree, so there is no separate diff; review the changes in that directory`,
    );
  return { worktree: run.worktree, base: run.base };
}

/** K7: the text diff of a checkout against its base. Reads only; never changes a record. */
export function diff(
  git: Pick<Git, "diff">,
  target: DiffTarget,
  signal?: AbortSignal,
): Promise<string> {
  return git.diff(target.worktree, target.base, signal);
}

/** K7: the files that differ between a checkout and a commit, such as its base or a baseline. */
export function changedFiles(
  git: Pick<Git, "changedFiles">,
  worktree: string,
  base: string,
): Promise<ChangedFile[]> {
  return git.changedFiles(worktree, base);
}

/**
 * K7: binds a workspace baseline once. A baseline already bound is returned and never captured
 * again; binding a different capture over it is refused. Returns the baseline and whether this
 * call bound it, so the caller knows to save it.
 */
export async function bindBaseline(options: {
  /** The baseline saved earlier, if any. */
  bound?: string | undefined;
  /** A snapshot captured elsewhere to bind instead of taking a new one. */
  captured?: string | undefined;
  /** Takes a private snapshot of the workspace and returns its commit. */
  capture(): Promise<string>;
}): Promise<{ baseline: string; bound: boolean }> {
  const { bound, captured } = options;
  if (captured !== undefined && bound && bound !== captured)
    throw new Error("Task baseline is already bound to another capture");
  if (bound) return { baseline: bound, bound: false };
  return { baseline: captured ?? (await options.capture()), bound: true };
}
