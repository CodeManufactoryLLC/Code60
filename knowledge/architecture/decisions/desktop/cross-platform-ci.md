---
id: KB-ARCH-010
title: "ADR: Layered Cross-Platform CI"
domain: architecture
kind: adr
status: active
summary: Pull requests stay gated on Linux; macOS and Windows runners execute only a small platform contract layer, with packaged smoke tests nightly.
updated: 2026-12-03
code_refs:
  - .github/workflows/ci.yml
  - .github/workflows/release.yml
  - .github/workflows/desktop.yml
  - .github/workflows/release-desktop.yml
  - .github/workflows/flake-hunt.yml
  - scripts/ci-impact.mjs
  - scripts/flake-ledger.mjs
  - test/quarantine.json
  - scripts/verify-artifact-handoff.mjs
related:
  - KB-ARCH-008
  - KB-ARCH-009
  - KB-ARCH-011
  - KB-GOV-002
  - KB-OPS-016
tags:
  - adr
  - ci
  - testing
  - flaky-tests
---

# ADR: Layered Cross-Platform CI

Status: active, accepted 2026-12-01. Implemented: L1 is the `platform` job in `ci.yml` and L2 is `desktop.yml`; see `KB-ARCH-008`.

## 1. Context and motivation

In the earlier desktop attempt, macOS and Windows build and test times became a bottleneck that the project could not get past. Flaky results multiplied the cost, because every rerun paid the full price again.

The pipeline at that time ran the whole desktop suite on every OS: three desktop shards per platform plus a unit job, each with a 45-minute timeout, across twenty routed suites. Since 2026-11-29 CI runs on Linux only, with three routed suites.

Adding three operating systems and five targets must not bring that cost back.

## 2. Decision

### 2.1 Four layers

| Layer | Runners | Trigger | Contents | Blocks |
| --- | --- | --- | --- | --- |
| L0 | Linux | every pull request | `check`, browser journeys, burn-in | merge |
| L1 | macOS, Windows, Linux | pull requests that touch platform paths | helper compile, adapter contract suite | merge |
| L2 | all five targets | merge to `main` or a `next/` branch, nightly | unsigned package, launch, smoke journeys, update | release |
| L3 | all five targets | release tag | sign, notarize, publish | publication |

### 2.2 L0: the default gate

L0 is today's pipeline. Most changes touch only cross-platform code and are fully validated here, against the fake adapter and the real Linux adapter (`KB-ARCH-009`).

### 2.3 L1: the platform contract layer

- L1 runs only when a change touches `src/platform`, `native/`, `src/shell`, packaging scripts or the workflows themselves. `scripts/ci-impact.mjs` already routes suites by path and gains this one.
- Merge queue runs route the same way. A queue entry is tested as its base on `main` plus the entries ahead of it plus its own pull request, so `scripts/ci-impact.mjs` routes it by every path changed between the group's `base_sha` and `head_sha`.
- L1 runs one job per OS, on that OS's primary architecture. It does not run once per target. Today that is `ubuntu-24.04` and `macos-15`; Windows joins with its adapter.
- L1 contains no Electron and no packaging: it compiles the native helper and runs the adapter contract suite on plain Node.
- L1 has a budget of 10 minutes per job. Exceeding the budget fails the job, so growth is noticed when it happens.

### 2.4 L2: packaged smoke

- L2 builds the real package for each of the five targets and runs it on a native runner for that target.
- It launches the app, waits for gateway health, and runs a short fixed set of journeys (5 to 10) through the shell, followed by an update from the previous build.
- L2 does not block pull requests. A failure opens an issue, and a release cannot be cut from a commit whose L2 run is red.
- L2 also runs on every merge into a `next/<major>.<minor>` release branch (`KB-OPS-016`), so the next minor or major release is packaged and smoke-tested before it lands on `main`. L3 accepts only an L2 run on `main`.
- L2 is the evidence that `CON-7.1.4` requires for a Tier 1 platform row.

### 2.5 L3: release

L3 signs, notarizes and publishes the exact artifacts that L2 accepted. `scripts/verify-artifact-handoff.mjs` already checks that kind of handoff. L3 rebuilds nothing.

Amended 2026-12-02 for Windows: programs inside a finished installer cannot be signed. L2 therefore also hands over the unpacked tree it tested, with a manifest of every file (`scripts/desktop-tree.mjs`). L3 checks the tree against that manifest and the accepted run's commit, signs it, and wraps it in a new installer by assembly only (`scripts/release-desktop.mjs`). The released installer holds the tested files plus signatures. `release-desktop.yml` runs this as a dry run that stops before publishing.

### 2.6 Build once, package per target

The JavaScript payload (`dist` and the renderer bundle) is platform-independent. One Linux job builds it. Target jobs download it and add only Electron, the bundled Node runtime, prebuilt dependencies and native helpers. Helper binaries are cached by source hash.

### 2.7 Flake containment across operating systems

- Quarantine entries in `test/quarantine.json` may name a `platform` (`linux`, `macos` or `windows`); such an entry is quarantined only there. Flake ledger records carry the operating system of the job that produced them.
- The nightly flake hunt (`flake-hunt.yml`, `platform` job) runs the L1 suite five times, shuffled and without retries, on all three operating systems, so native flakes are found away from pull requests.
- Burn-in of changed tests applies to L1 tests on the OS they target.
- The existing rule stands: rerun only failed jobs, quarantine with an owner, issue and expiry, and never merge past a red check.

## 3. Tradeoffs

### 3.1 Pros

- Typical pull requests cost what they cost today.
- macOS and Windows minutes are spent on the smallest suite that can detect an OS difference.
- A failing check names its layer: cross-platform logic, adapter, or packaging.
- Five targets cost five nightly jobs, not five jobs per pull request.

### 3.2 Cons

- A packaging or shell regression can reach `main` and be caught only by the next L2 run.
- Path routing can be wrong; a missed path lets a platform change skip L1. Unknown paths therefore select every suite, as they do today.
- L2 needs native runners for Windows arm64 and Linux arm64. Their availability on the project's GitHub plan is not yet confirmed.
- Someone has to triage nightly failures promptly, or L2 loses its value.

## 4. Verification and code boundaries

- `test/ci-impact.test.mjs` pins the path routing, including that unknown paths select all suites.
- `test/workflows.test.mjs` pins the workflow shape: L1 has no packaging step, L2 is not a required pull-request check, and L3 has no build step.
- The L1 budget is the `platform` job's `timeout-minutes: 10`, pinned by `test/workflows.test.mjs`.
- `npm run check:quarantine` validates the platform field and expiry of quarantine entries.
- `COMPATIBILITY.md` names the L1 and L2 jobs as evidence for each platform row (`CON-7.1.4`).
