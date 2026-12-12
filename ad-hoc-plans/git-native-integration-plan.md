# Git-native worker integration plan

Status: superseded on 2026-12-10. The owner decided that project chats merge their
workers straight into the project folder, like a coding agent working in that folder,
with no per-chat working tree and no human landing step. The rest of this document is
kept as a record of the proposal.

Original status: proposed on 2026-12-05, not authorized.

Project chats integrate their workers with private snapshot commits, a per-chat
working tree and file-by-file journaled merges. This plan replaces the worker-to-chat
step with ordinary commits and merges on Code60-owned `code60/*` branches. The
project folder stays protected: nothing reaches it without a human action.

## Today

- Each worker runs on `code60/<run-id>` in its own worktree
  ([orchestrator.ts](../src/core/orchestrator.ts)), but never commits.
- At a chat's first dispatch, `createIntegrationWorktree`
  ([core/index.ts](../src/core/index.ts)) checks out `code60/chat-<uuid>` from a
  private snapshot of the project's saved files.
- After every worker in a review settles, `captureProjectReview`
  ([host-reviews.ts](../src/application/host-reviews.ts)) snapshots each worker
  into `refs/code60/tasks/<sha>`. Then `TaskLoop.prepare`
  ([task-loop.ts](../src/core/task-loop.ts)) merges the snapshots file by file into
  the chat's working tree with `git merge-file`, through checkpoint journals
  ([chat-checkpoints.ts](../src/application/chat-checkpoints.ts)).
- **Apply to project** ([host-chat-changes.ts](../src/application/host-chat-changes.ts))
  snapshots the chat tree and applies it to the project folder through a second
  journal.

### Problems

- The chat branch never gets commits, so `git log`, review tools and PRs cannot see
  the chat's work.
- One conflicting file blocks the whole batch, and only after every worker settles.
- The chat working tree is a snapshot that never follows the project, and it is
  never removed.
- Incremental source bookkeeping, inverse journals and byte budgets reimplement what
  commits, `git merge` and refs already provide.

## Goals

- Every settled worker turn is a commit on its own branch.
- The chat branch is a real branch made of merge commits that any Git tool can read.
- Workers integrate one at a time as they settle. A conflict blocks only that worker.
- Message Undo moves a ref instead of replaying inverse file journals.
- The project folder changes only on a human action, as it does today.

## Non-goals

- Relay, Custom Assistants and Workflows keep their current integration in this plan
  (see Phase 6).
- Non-Git folders keep `TaskLoop.folderGit` journals.
- Code60 does not push or open pull requests before Phase 6.

## Proposed model

### Branches

| Ref                   | Created                  | Moved by                    | Checked out         |
| --------------------- | ------------------------ | --------------------------- | ------------------- |
| `code60/<run-id>`     | Worker dispatch          | Worker turn commits         | The worker worktree |
| `code60/chat-<uuid>`  | First dispatch of a chat | Integration merges and Undo | Nowhere, by default |
| User branch (`main`…) | The user                 | Only a human landing action | The project folder  |

- The chat branch starts at a project snapshot commit whose parent is `HEAD`, so
  uncommitted project edits are one visible commit instead of hidden state. When the
  project is clean it starts at `HEAD` itself.
- Workers fork from the chat branch tip at dispatch time, not from a per-review
  baseline. A later worker therefore sees everything already merged.

### Worker commits

- When a worker turn settles, Code60 builds a commit of the worker worktree with the
  existing private-index snapshot code (`commit-tree`, parent = the branch tip). It
  advances `code60/<run-id>` with a compare-and-swap `update-ref`, then resets the
  worktree's own index so `git status` is clean.
- No hooks or signing run on these internal commits. Message: the task title.
  Trailers: `Code60-Run`, `Code60-Chat`, `Code60-Turn`.
- A turn with no changes makes no commit.
- Review capture reads `base..commit` from the worker branch instead of
  `refs/code60/tasks/*`.

### Integration into the chat branch

- Per chat, serialized: `git merge-tree --write-tree <chat-tip> <worker-tip>`. On a
  clean result, `commit-tree` a two-parent merge commit and `update-ref` the chat
  branch, compare-and-swap against the tip that was merged. If the swap fails, the
  merge is recomputed.
- `merge-tree` needs no checkout, so the chat working tree goes away. "Open in
  worktree" creates one on demand for a user who wants to run the result.
- Pending changes and diffs read `landed..chat-tip` straight from objects.

### Conflicts

- `merge-tree` reports the conflicting paths without writing anything.
- Code60 runs `git merge <chat-tip>` inside that worker's own worktree, which leaves
  normal conflict markers on the worker's branch. It then resumes the worker with a
  fixed conflict prompt (a catalogued, evaluated revision of
  `review.conflict-revision.project`).
- The worker resolves the markers. Its next settled turn commits, and that commit
  already contains the chat tip, so integration succeeds. Other workers are not held
  up.

### Message Undo

- Each request checkpoint records the chat branch tip before the request.
- Undo is a compare-and-swap `update-ref` back to that tip. The reflog and the worker
  branches keep the undone commits, so nothing is lost.
- Transcript, task, plan and memory rewind stay as they are.

### Landing (replaces Apply to project)

| Action                         | Mechanism                                                      | Undo                                      |
| ------------------------------ | -------------------------------------------------------------- | ----------------------------------------- |
| **Apply to project** (default) | Existing journaled `TaskLoop` apply, sourced from the chat tip | Existing Undo apply                       |
| **Commit to `<branch>`**       | `git merge --squash` + normal commit; project clean only       | Offered while `HEAD` is still that commit |
| **Merge with history**         | `git merge --no-ff code60/chat-…`; project clean only          | Same as above                             |

- Apply keeps working on a dirty project folder, because that is the one place the
  journals earn their keep.
- "Ask orchestrator to resolve" merges a snapshot commit of the project's current
  state into the chat branch through a worker, using the conflict flow above.
- The commit actions use the user's identity, hooks and signing, so the internal
  unsigned commits never reach a user branch unless the user picks
  "Merge with history".

### Cleanup

- Heartbeat guard 5 accepts a worker worktree once its branch is an ancestor of its
  chat branch and the worktree is clean. Its commits stay reachable through the
  chat's merge commits.
- A chat branch is deleted only on an explicit user action, or when the chat is
  removed after its tip has landed.

### What gets removed

- `createIntegrationWorktree` and per-chat checkouts.
- Worker-to-chat `TaskLoop.prepare` calls, `appliedSources`, `resolutions`, and the
  integration operations in `chat-checkpoints.ts`.
- `refs/code60/tasks/*` for project-chat workers.

`TaskLoop` itself stays for landing, Relay, Custom Assistants and non-Git folders.

## Rule changes

The no-commit and no-merge rules live in module instructions, not in
`CONSTITUTION.md`. All three files are guardrail paths in `.github/CODEOWNERS`.

| File                        | Current rule                                                                   | Proposed rule                                                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/git/AGENTS.md`         | Never merge, rebase or prune.                                                  | May create commits and merges only on `code60/*` refs it created, with compare-and-swap ref updates. May merge into a user branch only on an explicit landing command. Never rebase or prune. |
| `src/core/AGENTS.md`        | Never commit to project branches or merge Git branches without a user command. | Same, except automatic commits and merges between Code60-owned `code60/*` branches.                                                                                                           |
| `src/application/AGENTS.md` | Isolated captures integrate through guarded journals, never automatic commits. | Project-chat workers integrate by automatic commits and merges on `code60/*` branches; Relay and folders keep guarded journals.                                                               |

Phase 6 would also need a `SEC-4.5.4` amendment. Since
[CodeManufactoryLLC/Code60#541](https://github.com/CodeManufactoryLLC/Code60/pull/541)
the GitHub integration may
comment, merge a pull request, close or reopen, and rerun failed checks with the user's
approval, but it still MUST NOT push and has no request that creates a pull request.
The amendment would add only a push of a `code60/chat-*` branch and the creation of a
pull request from it, both behind the same user approval.

## Decisions needed

1. **Minimum Git version.** `merge-tree --write-tree` needs Git 2.38. Recommended:
   require 2.38 for project chats and record it in `COMPATIBILITY.md`, with a
   temporary-worktree merge fallback only if a supported Linux target ships older Git.
2. **Default landing action.** Recommended: keep **Apply to project** as the
   default, so the change in day-to-day behavior is small.
3. **Who resolves conflicts.** Recommended: the worker that conflicted, in its own
   worktree. The alternative is a fresh resolver worker.
4. **Existing chats.** Recommended: on first open, commit a legacy chat working tree
   onto its branch as one "Imported working tree" commit, then stop using the
   checkout. Leave the old checkout in place and offer its removal.

## Phases

Each phase is its own pull request and passes `npm run check:pr`.

| PR  | Content                                                                                                         | Depends on |
| --- | --------------------------------------------------------------------------------------------------------------- | ---------- |
| 0   | ADR (next free `KB-ARCH` number; `KB-ARCH-017` is now parallel workflows), this plan, rule changes, minimum Git version in `src/contracts/compatibility.ts`           | approval   |
| 1   | `src/git`: worker commit, `mergeTree`, compare-and-swap `updateOwnRef`, `isAncestor`; hermetic tests            | 0          |
| 2   | Worker turn commits; review capture reads worker branches                                                       | 1          |
| 3   | Chat branch without checkout; per-worker integration; ref-based Message Undo; behind a setting, default off     | 2          |
| 4   | Conflict flow and revised conflict prompt with eval record (`CON-9.1.2`)                                        | 3          |
| 5   | Landing actions, heartbeat guard 5, legacy chat import; setting on by default; capabilities, FAQ and C4 updates | 4          |
| 6   | Later, separately authorized: push and PR for chat branches; Relay and Custom Assistants                        | 5          |

## Risks

- **Object growth.** Every turn keeps commits alive through refs. Snapshots already
  do this; deleting landed worker branches bounds it.
- **Branch noise.** Users see more `code60/*` branches in IDEs. Run branches already
  appear there today.
- **Hooks skipped on internal commits.** Hooks run when the user lands with a commit
  action; Apply produces no commit.
- **Behavior change on conflicts.** Workers now see conflicts as markers in their own
  tree. The prompt eval in Phase 4 must cover that.

## Verification

- Unit tests for each new `src/git` operation against real temporary repositories,
  following `TEST-1.5` to `TEST-1.7`.
- Integration tests: two parallel workers on disjoint files merge without waiting;
  a conflicting worker is resolved and merges while the other is unaffected; Undo
  restores the previous tip; Apply on a dirty project keeps today's results.
- `npm run check:platform-seam`, `npm run c4:check`, `npm run kb:check`,
  `npm run evals:status`.
