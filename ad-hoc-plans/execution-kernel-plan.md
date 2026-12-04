# Execution kernel implementation plan

Give Code60 one execution kernel in `src/core` that every agent session runs on:
chats, Relay, scheduled jobs, workflows, one-shot helpers and future channels.

The decision lives in `KB-ARCH-013`
[ADR: Execution kernel in src/core](../knowledge/architecture/decisions/execution-kernel.md).
This plan sequences the work.

Phases 0 to 3 were authorized on 2026-12-04; later phases are not yet. Each phase is
its own pull request or short series, and each must pass `npm run check:pr`.

## Agreed decisions (2026-12-04)

- Workflows move onto run records. `workflows.sqlite` is retired after a one-time
  import.
- The workspace (direct or worktree, baseline, diff) is part of the kernel.
- The kernel owns permission asks; callers supply only a `notify(ask)` port
  (Phase 3).
- The kernel measures active time and enforces per-turn deadlines on it; whole-run
  budgets, retries and repair stay above the kernel (Phase 4).
- The kernel owns the event stream with sequence numbers, persisted-before-published
  delivery, isolated subscribers and a cursor read (Phase 1).
- The kernel exposes a fixed set of decision points with deadlines and safe
  defaults; user hooks are built on top as policies and subscribers (Phases 1 to 3).
- The kernel offers pause (at turn end, or now) and resume for every multi-turn run;
  resume restores the ACP session where the provider supports it and otherwise hands
  off to a fresh session (Phase 6).
- The kernel stays a folder inside `src/core`; Phase 8 revisits a separate module.

## Design notes from Phase 0 to 3 planning

- Sequence numbers are stamped by the run when it emits an event, not by the store,
  so live and saved copies serialize identically and the JSON-based duplicate checks
  in `controller.ts`, `relay-service.ts` and `rag-sources.ts` keep working.
- `persisted: false` is a flag on the delivery to subscribers, never a field in the
  event.
- Orchestrator methods wait until their events are delivered before they resolve,
  because buffer-then-replay code relies on that order.
- `PermissionAnswer` narrows to `"allow" | "deny"`; the kernel's `bindPermissions` is
  the only `session.onPermission` caller outside `src/agents` and `src/commuter`.
- The log sink stays at run lifecycle points; usage and Mission Control stay in
  `src/agents`.

## Pull requests for Phases 0 to 3

| PR  | Content                                                          | Depends on |
| --- | ---------------------------------------------------------------- | ---------- |
| 0   | ADR, plan, kernel folder, boundary rule, AGENTS.md fixes         | none       |
| 1a  | Isolated orchestrator listeners                                  | 0          |
| 1b  | Event sequence numbers, persisted-before-published, cursor reads | 1a         |
| 2a  | Kernel turn primitives, `oneShot`, the five helpers              | 0          |
| 2b  | Kernel `openSession` and `closeSession`; `Run` on them           | 2a, 1b     |
| 3a  | The kernel is the only permission answerer                       | 2a, #500   |
| 3b  | Permission gate, policy chain, saved asks                        | 3a, 2b, 1b |

## In review

- Workflow auto-approve stops selecting always-allow options
  ([CodeManufactoryLLC/Code60#500](https://github.com/CodeManufactoryLLC/Code60/pull/500)).

## Phase 0: groundwork

- Create `src/core/kernel/` and a boundary test that lets it import only `agents`,
  `git`, `contracts`, `platform` and other kernel files.
- Restate the non-goal line in `src/core/AGENTS.md`: the kernel measures active time
  and enforces deadlines; whole-run budgets, retries, repair and durable queues
  belong to layers above it. Remove the reference to non-goals in
  `ARCHITECTURE.md`, which no longer has that section. This file is owned in
  `.github/CODEOWNERS`, so the owner reviews it.
- Add a kernel contract test suite skeleton with fake agents, git, clock and
  processes under `test/support/`.

## Phase 1: event stream (K8) and subscriber isolation

- Guard every orchestrator listener (`onEvent`, `onChange`, `onWarning`) so a
  throwing subscriber cannot reach `Run` or other subscribers.
- Add per-run sequence numbers to run events. Older events without one stay readable.
- Append to the ledger before publishing; a failed append still delivers, with
  `persisted: false` on the delivery. Measured on macOS with the real record store:
  p95 under 7 ms for up to 500 streamed chunks per event-loop turn, so message chunks
  take the same path as every other event.
- Add `eventsAfter(runId, seq)` cursor reads to the record store.
- The log sink stays at run lifecycle points; usage and Mission Control stay in
  `src/agents` (design notes above).

## Phase 2: sessions (K1), turns (K2) and `oneShot`

- Extract `openSession`, `closeSession`, `applySelections`, `runTurn` and
  `cancelTurn` from `Run` into the kernel. `Run` calls them; behavior is unchanged.
  PR 2b moved `openSession` (start or restore under a wall-clock deadline, stopping a
  late session) and `closeSession`; `Run` uses them for restore, handoff, reconnect,
  provider switch, memory rollover and its final stop. The first start keeps its
  run-wide cancellation until Phase 4 reworks deadlines; `applySelections`, `runTurn`
  and `cancelTurn` move then too.
- Move `sessionResourceAgents` into the kernel. PR 2b moved it; the wrapping stays
  per run because its controls read run state.
- Add `oneShot(spec, prompt, limits)` and move chat title, search summary, episodic
  memory, agent memory and workflow draft onto it. Each keeps its own prompt,
  limits, timeout, output parsing and error wording.

## Phase 3: permission gate (K3)

- Move `decide`, `allowPermission` and `orchestrationAutoApproval` into one policy
  chain. PR 3b added `createPermissionGate` with the chain: the strictest verdict
  wins, a failing check denies, and headless runs deny asks. `Run` passes its
  existing `allowPermission` and `decide` (which already applies
  `orchestrationAutoApproval`) as the base policy, so callers did not change.
  Restricting policies join the chain when a later phase needs one.
- Move pending asks from `Run` into K3; save them in the run record; add the
  `notify(ask)` port. `controller.ts` and `relay-service.ts` answer through K3 only.
  PR 3b did this: `Run` keeps only its `waiting` and `idle` status logic in
  `notify`, saves up to 64 asks as `pendingAsks`, and marking a run interrupted
  clears them and adds a note that they were withdrawn. Saved asks are never
  answered or replayed.
- Enforce `SEC-2.2.1` and `SEC-2.2.2` in K3 alone, and add a test that no other code
  answers ACP permission requests. PR 3a did this.

## Phase 4: active time and deadlines

- Move `ActiveClock` from `WorkflowEngine` into the kernel and save elapsed time in
  run records.
- Switch the chat turn timeout to active time. Release note: a turn no longer times
  out while a person decides a permission.
- Keep the agent start deadline on wall time.

## Phase 5: workspace (K7)

- Extract direct and worktree preparation, `requireIsolation`, baseline and diff from
  `prepareRuns`, `prepareDiff`, `executeDiff` and `TaskLoop` baselines into K7.
- Add the per-checkout writer lock (K6) and route existing per-checkout
  serialization through it.

## Phase 6: pause and resume

- Add `paused` to the run statuses in `src/contracts/values.ts`. Older readers that
  see it treat the run as not active.
- Add kernel `pause(runId, { at: "turnEnd" | "now" })`: withdraw pending asks, cancel
  the turn for `now`, stop the process group, save the session ID, stop the active
  clock and release the checkout writer lock.
- Add kernel `resume(runId)`: restore the saved ACP session when `Agents.restore` and
  the provider support it; otherwise start a fresh session with the existing
  `buildHandoffPrompt`. Tell the agent the run was paused, whether its last turn was
  cut short, and which files changed while paused.
- On restart, a run left `pausing` ends as `paused`; paused runs never start on
  their own.
- Expose pause and resume to `Orchestrator`. Showing them in the chat UI is a
  separate product decision and follows `KB-GOV-003`.

## Phase 7: workflows on run records

- Bump `RUN_RECORD_FORMAT` to 2 with parent and child records; readers keep reading
  format 1.
- Rebuild `WorkflowEngine` on kernel sessions, turns, gate, clock, workspace,
  pause and resume, and ledger. Plans, verifiers, retries and repair stay in the
  workflow layer.
- Import `workflows.sqlite` once at startup. On failure, keep it readable and
  report it; never drop it silently. Remove the SQLite path one release later.
- Workflows choose `direct` or `worktree` explicitly. Existing workflows keep
  `direct`.

## Phase 8: slim `src/core` (optional)

- Move RAG, codebase search, `UsageStore` and the debugger out of `src/core` into
  their own modules. This changes module boundaries, so update
  `test/boundaries.test.ts`, the Structurizr model, `KB-ARCH-003` and
  `ARCHITECTURE.md` (`CON-3.1.2`).

## Open questions

- Should the kernel become its own `src` module (the 14th, or 15th after
  `channels`) instead of a folder inside `src/core`?
- What parent and child record fields do workflows need, and does the Runs page
  show child runs?
- Does `automation` keep its own durable schedule store, or does it move onto run
  records later?
