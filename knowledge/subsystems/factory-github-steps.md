---
id: KB-SUB-002
title: Factory GitHub Steps
domain: subsystems
kind: subsystem
status: active
summary: What the Factory does on GitHub after a build today (push, pull request, review, base updates, labels, checks); product behaviour, not security policy.
updated: 2026-12-21
code_refs:
  - src/application/plugins/factory/host.ts
  - src/application/plugins/factory/builds.ts
  - src/contracts/plugins/factory.ts
  - src/contracts/plugins/spec-file.ts
related:
  - KB-SUB-001
  - KB-GOV-001
tags:
  - factory
  - github
  - behaviour
---

# Factory GitHub Steps

This page describes what a Factory does on GitHub once a build finishes. None of it is a security rule. Change it with an ordinary pull request that updates the code, its tests and this page.

## 1. Start of a build

- A Factory nobody saved yet takes its base branch and merge method from the project's `origin` repository, which the backend reads from GitHub when the Factory's page or New Factory opens: the default branch, and squash where the repository allows it, else the first it allows of merge and rebase. The form shows both; they are saved when a person saves it or turns the Factory on. A saved value is never replaced. While GitHub cannot be read, or does not report the merge methods, the built-in `main` and squash stand.
- Just before a build starts, the Factory fetches the tip of the saved base branch from GitHub and starts from exactly that commit, never from a local or remote-tracking branch.
- When the fetch fails the build does not start. The task stays in Queued, is not counted as a build, and carries a note that says why.
- Each build has its own branch, `code60/factory-<workflow id>`.

## 2. Push, pull request and review

- A finished build leaves Code60 in two steps the backend takes itself: a push of the build's branch, then one request that opens its pull request.
- The reviewer independently checks the commit against the approved intent and active requirements. It can read prior verification and risk decisions as evidence. It records lower-severity concerns in the summary. Material failures are posted as a comment. The Work Owner then has them repaired on the same pull request within the saved limit, or accepts them with a recorded reason, and the reviewed commit goes on to the merge. Without its decision they are repaired.
- Review progress stays visible. Only an unambiguous final answer can decide the review. A reviewer blocked by missing access reports that to the Factory without starting code repair.
- The reviewer is a read-only agent. Each review gets a private folder holding `repo/`, the committed text files of exactly the reviewed commit, and `change.diff`, the whole diff. Its private read_file and search_files tools are available only for that review, and every request to edit, run a command or reach the network is refused. A diff up to 100,000 characters is also in its prompt; a longer one it reads from `change.diff`, so a change's size never stops the review.
- An answer that cannot be read, files that cannot be copied for the reviewer, or a branch that is not at the pushed commit moves the task to Needs attention.

## 3. Merge

- An approved pull request merges when the gate into Merging is the system's, or a person pressed play on the spec held there (`KB-SUB-001`).
- Before asking, the Factory reads the pull request from GitHub. It merges only when the pull request is open with its head at the approved commit, and every check run and commit status that the base branch requires for that commit has ended with none failed.
- GitHub says which checks are required (branch protection and rulesets together). A check that is not required never blocks a merge; one that failed is named in the task's note.
- When GitHub does not say for every check whether it is required, every check counts: one that failed blocks the merge.
- A commit with no check is not merged unless a person saved that no check is needed. Where checks ran and none is required, one that passed is enough; with none passed the Factory waits while checks run and does not merge once all have failed, unless a person saved that no check is needed.
- When someone pushed to the pull request after the approval, the build's branch takes that commit and the reviewer reads it before any merge. This allows one review more.
- When a check fails, the Work Owner has it run again, has it repaired on the same pull request (one review more), or leaves it. A failed check never merges.
- It asks once on its own for each approved commit, for the merge or for the merge queue where the base branch has one.
- When GitHub refuses, the outcome is unknown, or a queued pull request leaves the queue without a merge for a reason other than a conflict, the task moves to Needs attention.
- Going on from there takes a Continue (a person's, Relay's, or the workflow's own recorded decision). The Factory then reads the pull request again, follows a merge that already happened, and asks once more only when every condition holds again. The same applies to opening the pull request.

- The Factory keeps no merge order of its own. Each approved pull request is asked to merge as soon as its own conditions hold, so one that waits (for a person, for checks) never holds another.

## 4. Base updates

- The Factory fetches the base branch again only when GitHub reports that its approved pull request conflicts with the base or must be up to date with it before merging.
- It does not update a branch just because another pull request merged. Two changes that each passed review alone are checked together only where the repository requires it: required up-to-date branches or a merge queue. Without either, they can merge unchecked against each other.
- It merges the fetched commit into the build's own branch in the build's worktree, as a merge commit and never a rebase. Files Git could not combine are committed as Git left them and resolved only by a repair.
- The result goes out with an ordinary push, as a step of its own. The earlier approval does not count: the reviewer reads the new commit before any merge. A base update allows one review more.
- Conflict repairs and further reviews spend the remaining agent-minutes of the same build. A moving base does not reset that allowance.

## 5. Protected paths

- A person can save that changes to protected paths are theirs to merge (off by default). The Factory then leaves such a pull request for a person.
- The Factory computes changed paths itself with Git, from the commit the build started from (or the base commit last merged in) to the approved commit, counting both names of a renamed file. When it cannot compute them it does not merge.
- Protected paths always include everything under `.github/` and every file named `CODEOWNERS`, `SECURITY.md` or `CONSTITUTION.md`, compared without regard to case. A person can add patterns; no setting removes the fixed ones.

## 6. After a merge

- After its pull request merges, by the Factory or by a person, the Factory reads the checks of the merge commit.
- The task moves to Done when they have all ended and none failed. When one fails, the Work Owner has it run again, or finishes the spec when the cause is not its change; Delivery then shows **Failed checks accepted**. Checks that do not complete within the saved limit stop the task.
- A merge commit on which no check or status has reported for 5 minutes after the merge also moves to Done, recorded as merged with no checks, whether or not checks are required: that setting is about the approved commit before the merge, and many repositories run their checks on pull requests only.
- Apart from running failed checks again, it changes nothing on GitHub for that task after the merge.

## 7. Stage labels

- While a person has the Factory on, it keeps one stage label on the issue the spec was made from and on the pull request it opened: `code60:queued`, `code60:building`, `code60:in-review`, `code60:deploying`, `code60:needs-attention` or `code60:done`.
- It adds the current stage's label and removes the others of that set, comparing names without regard to case, and touches no other label.
- A label is sent again after a failure, with a growing wait, at most four times per stage. A label that fails never fails a build or moves a spec; the first failure for a stage is recorded on the task.

## 8. Specs in pull requests

- A person can choose, per project, that specs go in its pull requests (the default is Code60 only).
- The Factory then writes `.code60/specs/<spec id>.md` from the built spec revision, just before each push and after each base update, replacing whatever the build left there. It writes no other path, refuses a path through a symbolic link, and stops with a message instead of pushing a commit that leaves out a file Git ignores.
- The file lists the spec's context items without their text. The reviewer leaves the file out of the change only at a commit where the Factory wrote it. Code60 does not read the file back.

## 9. Verification

`test/factory-rules.test.ts` and `src/application/plugins/factory/host.test.ts` cover these steps. A change here needs those tests updated, not a security amendment.
