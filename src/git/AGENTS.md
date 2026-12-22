# Git

- Structured review snapshots use a private index and bounded blob reads. Desktop task
  snapshots may retain internal commits only under `refs/code60/tasks/`; preserve HEAD,
  branches, staging and raw Git diff behavior. Distinguish binary, oversized, symlink and
  submodule content.

`src/git` wraps the `git` executable for worktrees, diffs, and status. Read [ARCHITECTURE.md](../../ARCHITECTURE.md) before changing it.

- Do not import `core` or `agents`.
- Run `git` with argument arrays, an explicit working directory, and a timeout. Never build shell strings.
- Touch only worktrees and `code60/<run-id>` branches that the tool created.
- Never merge, rebase, or prune, except that `commitWorktree`, `mergeBranch` and `abortMerge`
  serve staged workflows: each acts only in a worktree whose checked-out branch
  is the named `code60/*` branch, merges only another `code60/*` branch, and runs without
  hooks or signing. Push only on an explicit user command for that push, only a
  `code60/<run-id>` branch that the tool created, and only to the `origin` remote. The one
  push without a command for it is `pushFactoryBranch`: a full commit hash at
  the tip of a `code60/*` branch, for a Factory a person turned on or a workstream.
  Force-push only there, and only when a workstream's Work Owner asks for it. Never push to another branch name, and never push tags. Run the push with
  `GIT_TERMINAL_PROMPT=0` and a timeout. Use normal Git operations for guided initial commits,
  preserving hooks, signing and unrelated staged entries. Internal desktop task commits are
  limited to snapshot refs.
- Return structured results and errors. Do not print.
- Worktree inventory may omit recursive sizes and accept a caller-current check.
  Stop size traversal when that check becomes false and report an unknown size,
  never a partial total. Calls without options retain existing default behavior.
- Coordinate worktree create/remove, internal snapshots and initial commits by
  canonical common-directory identity across instances/checkouts. Keep other
  repositories independent, reject changed identities after waiting and preserve
  cancellation before queued work and subprocess cleanup after work starts.
  This does not replace Git's cross-process locks or checkout-local apply locks.
  Optional worktree cancellation propagates through that queue and uses the owned
  Git runner, including hook cleanup. Calls without a signal retain the non-cancellable runner.

- Pass optional diff cancellation through every temporary-index Git command. Wait for subprocess completion before removing its temporary index, and never alter the real index. Preserve default command timeouts for callers without cancellation.

- Codebase indexing reads (`codebase.ts`) use non-mutating `git fetch --no-tags --quiet origin main`
  with `GIT_TERMINAL_PROMPT=0` and stream blobs via `git ls-tree` and `git cat-file --batch` without
  modifying working files, staging indexes or local branches. `folderState` reads a folder's `HEAD`,
  its distance from the fetched remote default branch and its uncommitted entry count with
  `git --no-optional-locks status`, so it never rewrites the user's index.
- Windows long paths: on Windows every Code60 `git` command runs with `-c core.longpaths=true`
  (`ownGitArgs`), and worktree creation first runs `git config --local core.longpaths true` in the
  repository (`worktreeConfigCommands`) so an agent's own `git` commands in the worktree can check
  out paths over 260 characters. Use the shared local config, which every worktree reads; do not
  enable `extensions.worktreeConfig`. Never change the user's global configuration. Line endings are
  left to each repository's `.gitattributes`: do not set `core.autocrlf` or `core.symlinks`.
- Setup mutations use owned process trees so cancelling a commit stops its hooks/signers too. Never remove repository locks or roll back partial initialization/staging automatically. The default subprocess behavior is unchanged.
