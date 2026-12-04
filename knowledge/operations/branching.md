---
id: KB-OPS-016
title: Branching Strategy
domain: operations
kind: runbook
status: active
summary: Branch types, which changes go to main versus a long-lived next/X.Y release branch, how to sync and land a release branch, and why hotfixes on main are never blocked by the next release.
updated: 2026-12-03
code_refs:
  - .github/rulesets/protected-branches.json
  - .github/rulesets/next-release-branches.json
  - .github/workflows/ci.yml
  - scripts/release/common.mjs
related:
  - KB-GOV-004
  - KB-OPS-013
  - KB-ARCH-010
tags:
  - git
  - branching
  - release
  - hotfix
---

# Branching Strategy

`main` is the current release line: it only carries work that may ship in the next patch release, so a hotfix can be cut from it at any time ([Releasing Code60](releasing.md)). Work for the next minor or major release lives on a long-lived `next/<major>.<minor>` branch (for example `next/1.1` or `next/2.0`) until that release is ready.

The binding rules are the `BRANCH-*` stipulations in [Branching and Release Line Standards](../governance/branching-standards.md) (`KB-GOV-004`, bound by `CON-8.1.1`); this runbook shows how to follow them.

## Branches

| Branch | Lifetime | Purpose | Merges into |
| --- | --- | --- | --- |
| `main` | Permanent | Current release line. Every release and hotfix is tagged here. | Nothing |
| `next/<major>.<minor>` | Until that release ships | Integration branch for the next minor or major release. | `main`, once, when that release is ready |
| Task branch | Hours to days | One task in one worktree, one pull request. | `main`, or a `next/<major>.<minor>` branch |

Choose the target for a task branch by what kind of change it is:

- **Bug fix, security fix, or anything safe for a patch release:** branch from `origin/main` and open the pull request against `main`.
- **New feature or behavior change:** branch from the next minor branch (`next/1.1`) and target it.
- **Breaking change:** branch from the next major branch (`next/2.0`) and target it.

Keep at most one open branch per release line: normally one `next/<major>.<minor>`, and at most one next minor plus one next major.

## Start a next release branch

Create it from the latest `main` when the first change for that release is ready. A maintainer pushes the new branch once; every later change arrives by pull request.

```sh
git fetch origin
git push origin origin/main:refs/heads/next/<major>.<minor>
```

## Beta milestone branch

`next/1.0-beta` is the integration branch for the work that takes Code60 from alpha to beta. `main` already carries 1.0 as a pre-release (`1.0.0-alpha.N`), so the name keeps the `-beta` suffix instead of looking like a future minor. It is the open next release branch for 1.0 and follows every rule on this page, with these differences:

- **Scope:** features and behavior changes needed to reach beta go to `next/1.0-beta`. Bug fixes and anything safe for the next alpha still go to `main`.
- **No release from the branch:** nothing is tagged or published from it. `v1.0.0-beta.1` is tagged on `main` after the branch lands ([Releasing Code60](releasing.md#versions-and-hotfixes) has the version commands).
- **Landing:** follow [Ship a next release branch](#ship-a-next-release-branch) when the beta scope is done. Then prepare the first beta from `main`, and delete `next/1.0-beta`.
- **After the landing:** later betas, and the GA release (`v1.0.0`), ship from `main` as ordinary releases, and fixes reach them through `main`. Work for the next minor or major starts a new `next/` branch (`next/1.1` or `next/2.0`).
- **Protection:** the `next/**` ruleset covers it. A maintainer pushes the branch once from the latest `main`, as in [Start a next release branch](#start-a-next-release-branch).

## Work on a next release branch

```sh
git fetch origin
git switch -c code60/<task> origin/next/<major>.<minor>
# commit, then rebase onto the release branch before opening the PR
git rebase origin/next/<major>.<minor>
gh pr create --base next/<major>.<minor>
```

Task pull requests into a release branch **squash merge**, like pull requests into `main`. CI runs the same workflow; the impact router and the new-code coverage gate diff against the release branch, not `main`.

## Sync a next release branch with main

Merge `main` into each open release branch after every hotfix and at least weekly, so the release carries every fix and the final landing stays small:

```sh
git fetch origin
git switch -c sync/<major>.<minor> origin/next/<major>.<minor>
git merge origin/main
# resolve conflicts and run `npm run check` before opening the PR
gh pr create --base next/<major>.<minor> --title "sync: merge main into next/<major>.<minor>"
```

Land a sync pull request with **Create a merge commit**, never squash. The merge commit makes `main`'s commits ancestors of the release branch, so the next sync does not replay the same conflicts. Never rebase a release branch; its history is shared and force pushes are blocked.

When a next minor and a next major are both open, the major branch picks up the minor's work by syncing with `main` after the minor lands.

## Ship a next release branch

1. Sync with `main` one last time (see above).
2. Check that the **Desktop packages** run (`desktop.yml`, layer L2 of `KB-ARCH-010`) passed on the branch's latest commit. It runs on every merge into a `next/` branch.
3. Open a pull request from `next/<major>.<minor>` to `main`. It goes through the merge queue like any other change and lands as one squashed commit; its pull request keeps the full list of commits.
4. Prepare and tag the release from `main` with `npm version <minor|major>`, or with the pre-release commands for a pre-release milestone such as [`next/1.0-beta`](#beta-milestone-branch) ([Releasing Code60](releasing.md)).
5. Delete `next/<major>.<minor>`. `main` now holds its work as a different commit, so the branch cannot be reused. `main` becomes the new release line, and the following minor or major starts a new `next/` branch.

## Hotfixes

The next release never blocks a hotfix. Fix on a task branch from `origin/main`, merge it to `main` (jumping the merge queue if urgent, see [.github/rulesets/README.md](../../.github/rulesets/README.md#urgent-fixes)), then follow [Releasing Code60](releasing.md). Do not fix on a release branch first; each open release branch picks up the fix at its next sync.

Releases come only from `main`: the release scripts refuse a commit that is not on `main` (`scripts/release/common.mjs`), and the desktop release accepts only a Desktop packages run on `main` (`release-desktop.yml`), so nothing is published from a `next/` branch.

## Protection

| Ruleset | Branches | Rules |
| --- | --- | --- |
| `protected-branches.json` | Default branch, `main`, `dev` | Pull request, **CI passed** on an up-to-date branch, squash merge queue, no force push, no deletion |
| `next-release-branches.json` | `next/**` | Pull request, **CI passed**, merge commit or squash only, no force push |

Release branches skip the merge queue and the up-to-date requirement, since `main`'s queue validates the combined result when the release lands. Deletion stays allowed so a shipped branch can be removed. [.github/rulesets/README.md](../../.github/rulesets/README.md) explains how to apply both rulesets.
