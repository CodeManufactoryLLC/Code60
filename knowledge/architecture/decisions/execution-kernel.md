---
id: KB-ARCH-013
title: "ADR: Execution Kernel in src/core"
domain: architecture
kind: adr
status: active
summary: One kernel in src/core runs every agent session under policy and on the record; chats, workflows, helpers, automation and channels are built on it.
updated: 2026-12-07
code_refs:
  - src/core/orchestrator.ts
  - src/core/run.ts
  - src/core/workflow-engine.ts
  - src/core/policy.ts
  - src/core/records.ts
  - src/core/workflow-import.ts
  - src/core/session-resources.ts
  - src/agents/types.ts
  - test/boundaries.test.ts
  - ad-hoc-plans/execution-kernel-plan.md
related:
  - KB-ARCH-003
  - KB-ARCH-005
  - KB-ARCH-009
  - KB-ARCH-012
tags:
  - adr
  - core
  - kernel
  - orchestration
  - security
---

# ADR: Execution Kernel in src/core

Status: accepted 2026-12-04. Phases 0 to 8 are authorized and implemented (Phase 7: workflows on run records; Phase 8: `search`, `usage` and `debugger` moved out of `core`). The work is sequenced in [execution-kernel-plan.md](../../../ad-hoc-plans/execution-kernel-plan.md).

## 1. Context and motivation

`Orchestrator` and `Run` already form a small kernel: chats, Relay and scheduled jobs all enter through `prepareRuns` and `prepareRecovery`, with injected `Agents`, `Git`, `RecordStore`, `Clock` and `Processes`. It is not the only way agents run:

- `WorkflowEngine` is a second engine. It has its own SQLite store, permission handling, active-time clock, retries and session lifecycle, and runs directly in the repository.
- Five helpers (chat title, search summary, episodic memory, agent memory, workflow draft) call `agents.start` themselves and each repeat one-turn cleanup.
- The only layer everything shares is `Agents.start` and `AgentSession`, which have no policy, records or lifecycle.

Rules have drifted as a result. Workflow auto-approve granted always-allow options against `SEC-2.2.1`. Orchestrator listeners are unguarded while workflow listeners and diagnostic sinks are. Chats time turns by wall clock, workflows by active time. `src/core/AGENTS.md` cites non-goals that `ARCHITECTURE.md` no longer contains.

The project owner decided on 2026-12-04 that workflows move onto run records, that the workspace is part of the kernel, and that sections 2.4 to 2.8 are accepted. The kernel stays a folder inside `src/core`; Phase 8 kept it there.

## 2. Decision

### 2.1 Scope

The kernel holds everything needed to run one agent session safely, under policy and on the record. It knows no product concept: chats, Relay, workflows, schedules, projects and channels are built on it. It lives in `src/core/kernel/` and may import only `agents`, `git`, `contracts`, `platform` and other kernel files.

### 2.2 Kernel functions

- **K1 Sessions:** `openSession` (start or restore, session resources, usage tag), `closeSession` (listeners, timers, resources, then process group, always), `applySelections`.
- **K2 Turns:** `runTurn` returns stop reason, outcome (completed, timeout, cancelled, transport failure), text and timing; `cancelTurn`; a bounded output collector. One turn at a time; completion is never read from agent text.
- **K3 Permission gate:** policy chain, pending asks, `answer`, `withdrawAll` (section 2.4).
- **K4 Ledger:** one run-record store with atomic `run.json`, append-only `events.jsonl`, mode `0600`, and checked status transitions.
- **K5 Liveness:** `ownerAlive`, `reconcile` (interrupted only when the owner is gone), `stopGroup`.
- **K6 Admission:** a `maxParallel` queue and a per-checkout writer lock.
- **K7 Workspace:** `prepareWorkspace` (direct or worktree, base, `requireIsolation`), `baseline`, `diff`.
- **K8 Events:** the event stream of section 2.6.

### 2.3 Workflows on run records

- A workflow is a parent run record; each worker and verifier session is a child run linked to it (`parent`, `role`, and `children` on the parent).
- Plan, guidance, questions and retry count are the `workflow` field of the parent; the kernel stores them but does not interpret them. Workflow steps are `workflow` events in the parent's ledger.
- `RUN_RECORD_FORMAT` is 2. Readers keep reading format 1, and only parent and child records are written as format 2. `workflows.sqlite` is imported once; on import failure it stays in place and is reported, never silently dropped.
- Workflows choose `direct` or `worktree` through K7 like every other caller, and hold the checkout writer lock (K6) while they run.

### 2.4 Permission asks

- The kernel decides, holds, saves and withdraws asks. Callers supply one `notify(ask)` port that only presents them.
- Policies form a chain: a base policy (today's `allowPermission` or `decide`), then restricting policies. The strictest verdict wins and a throwing policy denies. Headless turns `ask` into deny (`SEC-2.1.3`).
- K3 is the only code that answers ACP permission requests. It selects once-only options and never always-allow (`SEC-2.2.1`), and answers cancelled when no once-only option exists (`SEC-2.2.2`). `PermissionAnswer` is only allow or deny, so no code can name an always option.
- A saved ask (`pendingPermissions` in the run record) cannot outlive its agent process; saving buys audit and accurate status after a crash, not resumption.

### 2.5 Time

- The kernel measures active time: it runs only while a turn runs, never while waiting for a person, paused or queued. Elapsed time is saved in the record.
- The kernel enforces the per-turn deadline on active time, and the agent start deadline on wall time.
- Whole-run budgets, retries and repair belong to layers above (workflows today). The non-goal line in `src/core/AGENTS.md` is restated to say this and stops pointing at `ARCHITECTURE.md`.

### 2.6 Events

- Every event has a per-run sequence number, stamped when the run emits it, and is appended to the ledger before subscribers see it. A failed or deferred append marks the delivery, never the event, `persisted: false`, so live and saved copies stay identical.
- Subscribers are isolated: a throwing or slow subscriber cannot change execution or starve other subscribers.
- Two deliveries: a live feed for views, and a cursor read (`eventsAfter(runId, after)` on the record store) for consumers that must not miss events.
- The log sink stays at run lifecycle points (already payload-free and isolated). Usage and Mission Control stay in `agents`, where their data originates.

### 2.7 Decision points, not hooks

- The kernel defines a fixed set of decision points: permission policy (K3), session setup (K1), prompt context (K2) and initial selections (K1). Each has a deadline and a safe default on failure or timeout: deny, no extra resources, no extra context, provider defaults.
- User-configurable hooks are built on top: "before tool call" is a K3 policy, "after an event" is a subscriber. The kernel never runs user code directly.

### 2.8 Pause and resume

- The kernel offers `pause(runId, { at: "turnEnd" | "now" })` and `resume(runId)` for every multi-turn run, chats and workflows alike. Headless runs stay one turn and can only stop.
- `turnEnd` lets the current turn finish, then pauses. `now` cancels the turn (K2) and records it as cancelled; a dispatched prompt is never replayed.
- Pausing withdraws pending asks, stops the agent process group, keeps the workspace, saves the session ID, stops the active clock (2.5) and releases the checkout writer lock (K6). `paused` is a run status; a pause cut short by a restart ends as `paused`.
- Resume restores the saved ACP session when the provider supports it (`Agents.restore`), so the agent keeps its context. Otherwise it starts a fresh session with a handoff prompt built from the ledger, as `Run` does today.
- Either way, the agent is told the run was paused, whether its last turn was cut short, and which workspace files changed while paused (K7 diff against the saved baseline).

### 2.9 Built on the kernel

- `oneShot(spec, prompt, limits)`: K1, deny-all K3, K2, then close. Replaces the five helper copies.
- `Run` and `Orchestrator`: reply, restore, handoff, provider switch and memory.
- `WorkflowEngine`: plans, verifiers, retries and repair on child runs.
- `automation`, Relay, `TaskLoop` checkpoints and channels (`KB-ARCH-012`).

## 3. Tradeoffs

### 3.1 Pros

- Safety rules (`SEC-2.1`, `SEC-2.2`, process-group stops, atomic records) are enforced and tested once.
- One record format, event stream and time model for every agent the app runs.
- Helpers, workflows and future channels get cancellation, cleanup and audit without new code.

### 3.2 Cons

- A large migration across `run.ts`, `workflow-engine.ts` and the application facades, with record-format and SQLite import risk.
- Chats stop timing out while a person decides a permission. This is user-visible and needs a release note.
- The kernel must know that a person may answer, so it is not a pure transport.
- Workflows that ran directly in the repository must now choose a workspace mode.
- Resume keeps the agent's context only on providers that support ACP session restore; elsewhere work from a cut-short turn is redone.

## 4. Verification and code boundaries

- A kernel contract suite runs against fake agents, git and clock (`TEST-1.5` to `TEST-1.7`) and covers K1 to K8.
- `test/boundaries.test.ts` checks that `src/core/kernel/` imports only its allowed modules.
- Security tests prove that no caller outside K3 answers permission requests, that always-allow is never selected (`SEC-2.2.1`), and that missing once-only options cancel (`SEC-2.2.2`).
- Event tests cover ordering, persisted-before-published, a throwing subscriber, and cursor resume after restart.
- Migration tests read format 1 records and import `workflows.sqlite` fixtures.
- Pause tests cover both modes, restart while pausing, resume by restore and by handoff, no prompt replay, and edits made while paused.
- Phases that change module boundaries update the Structurizr model, `KB-ARCH-003` and `KB-ARCH-005` (`CON-3.1.2`).
