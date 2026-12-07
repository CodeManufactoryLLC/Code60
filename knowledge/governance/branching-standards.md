---
id: KB-GOV-004
title: Branching and Release Line Standards
domain: governance
kind: normative
status: active
summary: Normative rules for the main release line, long-lived next/X.Y branches for the next minor or major release, task branch targets, syncing, landing, and hotfixes.
updated: 2026-12-03
rule_prefix: BRANCH
code_refs:
  - .github/rulesets/protected-branches.json
  - .github/rulesets/next-release-branches.json
  - .github/workflows/desktop.yml
  - .github/workflows/release-desktop.yml
  - scripts/release/common.mjs
  - test/workflows.test.mjs
related:
  - KB-OPS-016
  - KB-OPS-013
  - KB-ARCH-010
tags:
  - git
  - branching
  - release
  - hotfix
  - governance
---

# Branching and Release Line Standards

This policy governs which branches exist, where each change goes, and how release branches reach `main`. The commands that follow these rules are in [Branching Strategy](../operations/branching.md) (`KB-OPS-016`); the release steps are in [Releasing Code60](../operations/releasing.md) (`KB-OPS-013`).

> The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), as mandated by [CONSTITUTION.md](../../CONSTITUTION.md). Each normative stipulation appears on its own line with a unique identifier (`BRANCH-<section>.<subsection>.<number>`).

## 1. Branch roles

### 1.1 Long-lived branches

- `BRANCH-1.1.1` `main` MUST be the current release line and MUST carry only changes that are safe to ship in the next patch release.
- `BRANCH-1.1.2` Work for the next minor or major release MUST live on a `next/<major>.<minor>` branch (for example `next/1.1` or `next/2.0`) created from `main`, until that release ships.
- `BRANCH-1.1.3` At most one next minor branch and one next major branch SHOULD be open at a time.

### 1.2 Task branches

- `BRANCH-1.2.1` Bug fixes, security fixes, and other changes safe for a patch release MUST target `main`; new features and behavior changes MUST target the next minor branch; breaking changes MUST target the next major branch.
- `BRANCH-1.2.2` A task branch MUST be created from, rebased onto, and opened as a pull request against the same base branch.
- `BRANCH-1.2.3` A task branch SHOULD carry one task and SHOULD live for hours or days, not weeks.

## 2. Changing long-lived branches

### 2.1 Protection

- `BRANCH-2.1.1` Every change to `main` or a `next/` branch MUST arrive by pull request with a passing **CI passed** check, and these branches MUST NOT receive direct or force pushes.
- `BRANCH-2.1.2` `main` and `next/**` MUST be protected by the checked-in rulesets in `.github/rulesets/`, whose shape `test/workflows.test.mjs` MUST pin.
- `BRANCH-2.1.3` A `next/` branch MUST NOT be rebased, because its history is shared.

### 2.2 Merging and syncing

- `BRANCH-2.2.1` Task pull requests into `main` or a `next/` branch MUST squash merge.
- `BRANCH-2.2.2` A pull request that merges `main` into a `next/` branch MUST land as a merge commit and MUST NOT be squashed.
- `BRANCH-2.2.3` Each open `next/` branch MUST merge `main` after every hotfix release and SHOULD merge it at least weekly.

### 2.3 Landing a release branch

- `BRANCH-2.3.1` A `next/` branch MUST land on `main` only when its release is ready to ship, and only through the merge queue.
- `BRANCH-2.3.2` A `next/` branch MUST merge the latest `main` and MUST have a passing packaged desktop smoke run (L2, `KB-ARCH-010`) on its latest commit before its pull request into `main` is opened.
- `BRANCH-2.3.3` A `next/` branch MUST be deleted after it lands on `main` and MUST NOT be reused.

## 3. Releases and hotfixes

### 3.1 Release sources

- `BRANCH-3.1.1` Every release, hotfixes included, MUST be tagged, validated, and published only from a commit on `main`.
- `BRANCH-3.1.2` A hotfix MUST merge to `main` first and MUST NOT be developed on, or wait for, a `next/` branch.
- `BRANCH-3.1.3` A minor or major release MUST land its `next/<major>.<minor>` branch on `main` before release preparation starts.
