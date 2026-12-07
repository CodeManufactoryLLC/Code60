---
id: KB-GOV-002
title: Testing and Verification Standards
domain: governance
kind: normative
status: active
summary: Normative rules for collaborator mock discipline, post-recovery liveness, multi-cycle maintenance tests, cross-subsystem seams, and fault-injected E2E journeys.
updated: 2026-12-01
rule_prefix: TEST
code_refs:
  - src/application/controller.ts
  - src/application/heartbeat.ts
  - src/application/memory-service.ts
  - src/application/health-check.ts
  - src/gateway/server.ts
related:
  - KB-GOV-001
tags:
  - testing
  - verification
  - governance
  - self-healing
  - qa
---

# Testing and Verification Standards

This policy governs automated unit, integration, seam, and browser end-to-end verification across Code60. Performance benchmarks and manual native-platform release checklists remain out of scope.

> The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), as mandated by [CONSTITUTION.md](../../CONSTITUTION.md). Each normative stipulation appears on its own line with a unique identifier (`TEST-<section>.<subsection>.<number>`).

## 1. Automated Verification Rules

### 1.1 Collaborator boundaries and mock discipline

- `TEST-1.1.1` Tests MUST restrict mocking to external boundaries (agent binaries, native service supervisors, network or registry transports, clocks, or process-spawn boundaries such as `fork()`) rather than replacing internal domain state machines.
- `TEST-1.1.2` Tests for lifecycle, teardown, or recovery paths MUST NOT stub or spy-replace an internal collaborator's lifecycle method (such as `close()`, `stop()`, `retireSidecar()`, or `restart()`) and assert call counts as proof of correctness.
- `TEST-1.1.3` Healthy baseline assertions MUST explicitly verify empty issue and error collections (such as `sidecarIssues: []`) rather than checking only that zero remediations occurred.

### 1.2 Recovery, self-healing, and multi-cycle invariants

- `TEST-1.2.1` Every recovery, retry, or self-healing mechanism MUST include a post-recovery liveness assertion proving that follow-up operations succeed against the real collaborator state machine.
- `TEST-1.2.2` Autonomous or periodic maintenance loops (such as Heartbeat sweeps) MUST be verified across at least two consecutive cycles (fault injection, recovery, post-heal liveness, and subsequent steady-state or cap enforcement) to catch second-order latch or loop regressions.
- `TEST-1.2.3` Fault-injection tests MUST reproduce failure shapes actually emitted by the real collaborator (such as rejected IPC promises for unresponsive sidecars) rather than synthetic payloads that the collaborator never produces.

### 1.3 Cross-subsystem seam integration

- `TEST-1.3.1` Changes that compose two or more internal runtime services (such as Heartbeat, ApplicationHost, MemoryService, and HealthCheckService in `src/gateway/server.ts`) MUST include at least one seam integration test exercising the real wiring without mocking internal methods across the seam.
- `TEST-1.3.2` Passing line or branch coverage gates (`npm run test:coverage`) MUST NOT be treated as evidence of seam or recovery correctness when mocks drive the covered branches.

### 1.4 End-to-end and fault-injection journeys

- `TEST-1.4.1` Features whose purpose includes fault detection, graceful degradation, or self-healing MUST include fault-injected verification in addition to happy-path browser E2E coverage.
- `TEST-1.4.2` Browser E2E tests MUST NOT wrap expected outcome assertions in conditional guards (such as `if (await element.isVisible())`) that allow regressions to pass silently.

### 1.5 New-code coverage and synthetic secrets

- `TEST-1.5.1` A pull request MUST cover at least 80% of the executable lines it adds or changes in `src/` (enforced by `scripts/check-new-coverage.mjs` once at least 20 executable lines change); contributors MUST NOT rely on a per-file coverage tolerance or baseline, and SHOULD run `npm run check:pr` before pushing to see uncovered new lines locally.
- `TEST-1.5.2` New or changed tests, fixtures, and comments MUST NOT contain literals that look like real provider credentials; they MUST assemble synthetic secrets at runtime with `syntheticSecret` from `test/support/synthetic-secrets.ts`, because history scanning ignores allow markers and a committed literal can only be removed by rewriting history. Existing fixtures SHOULD migrate to the helper when next touched, provided the token formats their redaction tests exercise are preserved.

### 1.6 Flaky tests, quarantine, and red merge gates

- `TEST-1.6.1` A flake is a test that passed only on a retry, or that both failed and passed on the same commit (including across reruns); a test that passes only on retry MUST be reported as flaky in the job summary and the flake ledger and MUST NOT be counted as a clean pass.
- `TEST-1.6.2` A known-flaky test file MUST be quarantined in `test/quarantine.json` within one working day, with an owner, a linked GitHub issue, and an expiry at most 14 days after it was added; `npm run check` MUST fail once an entry has expired, so the test is fixed, deleted, or explicitly re-justified.
- `TEST-1.6.3` Quarantined tests MUST keep running in the non-gating quarantine job so they keep producing data, and gating runs MUST exclude them with `CODE60_QUARANTINE=exclude`.
- `TEST-1.6.4` A red merge-gating check caused by a flake MUST be answered by re-running only the failed jobs (`gh run rerun --failed <run-id>`) and quarantining the test; contributors MUST NOT admin-merge past a red merge-gating check.
- `TEST-1.6.5` Scheduled flake hunts (`.github/workflows/flake-hunt.yml`) and the weekly report (`.github/workflows/flake-report.yml`) are informational and MUST NOT be added to the merge-gating checks.

### 1.7 Hermetic, condition-based tests

- `TEST-1.7.1` Tests MUST be hermetic: they MUST use a private `HOME`, `XDG_*` directories, and `PATH` (see `createHermeticEnvironment` in `test/support/hermetic-env.ts`) and MUST NOT depend on the developer's real configuration or on a globally installed command such as `code60`.
- `TEST-1.7.2` Tests MUST wait on conditions (`expect.poll`, `vi.waitFor`, `waitForCondition`, a readiness file or socket) instead of elapsed time, and MUST use `FakeClock` or fake timers to exercise time-dependent logic; `npm run check:test-hygiene` MUST fail any new bare `setTimeout`, `sleep`, or `delay` in a test file beyond the shrinking baseline in `test/hygiene-baseline.json`.
- `TEST-1.7.3` Numeric timeouts and wait budgets MUST be named constants from `test/support/budgets.ts`, set from the measured p99 duration times three once the flake ledger has data; the hygiene check MUST reject new numeric timeout literals beyond the baseline.
- `TEST-1.7.4` Tests MUST NOT share mutable state across tests and MUST NOT leave child processes, locks, or open handles behind (see `expectNoLeakedChildren` in `test/support/process-leaks.ts`).
- `TEST-1.7.5` Every new or changed unit test file MUST pass 20 shuffled, retry-free burn-in runs (`npm run burn-in`, run by the `burn-in` CI job) and a single failure MUST block the pull request; focused tests (`.only`) MUST NOT be committed.
- `TEST-1.7.6` Credential-shaped test values MUST be built with `syntheticSecret` as `TEST-1.5.2` requires.

### 1.8 Operating-system seam

- `TEST-1.8.1` Production code outside `src/platform` MUST reach operating-system behavior through the host platform port (`KB-ARCH-009`); `npm run check:platform-seam` MUST fail any new platform check, signal name, octal file mode, user-identity call, system path, or service-manager command outside that module, and its baseline in `test/platform-seam-baseline.json` MUST only shrink.
- `TEST-1.8.2` Every host adapter and the in-memory fake (`createFakeHost`) MUST pass the adapter contract suite in `test/support/host-contract.ts` unchanged, and the `platform` CI job MUST run that suite on every supported operating system within its ten-minute budget.
- `TEST-1.8.3` Tests above `src/platform` SHOULD use `createFakeHost` instead of stubbing `process`, and a test that needs a real operating-system effect MUST live in `src/platform`.
