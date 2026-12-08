# Execution kernel implementation plan

Give Code60 one execution kernel in `src/core` that every agent session runs on:
chats, Relay, scheduled jobs, workflows, one-shot helpers and future channels.

The decision lives in `KB-ARCH-013`
[ADR: Execution kernel in src/core](../knowledge/architecture/decisions/execution-kernel.md).
This plan sequences the work.

Phases 0 to 3 were authorized on 2026-12-04 and Phases 4 to 8 on 2026-12-07. Each phase
is its own pull request or short series, and each must pass `npm run check:pr`.

## Status (2026-12-07)

- Merged: PR 0 (#503), 1a (#507), 2a (#508).
- Merged: Phases 0 to 6 (#569, #570).
- Implemented, not yet merged: Phases 7 and 8. This completes the plan.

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

## Design notes from Phase 4 to 6

- `ActiveClock` and `activeDeadline` take the injected `Clock`. A run's clock runs only
  while a turn is running: it stops while the run is `waiting`, idle, queued or paused.
  `activeMs` is saved in the run record once it is above zero.
- `WorkflowEngine` uses the kernel `ActiveClock` but keeps arming its own timers,
  because its whole-workflow budget is above the kernel. Phase 7 moves its turn
  deadline onto `activeDeadline`.
- K7 reports refusals as `WorkspaceError` with kind `usage` or `refused`, because the
  kernel cannot import core's error types; `prepareRuns` and `prepareDiff` map them.
- The K6 writer lock replaces the lease set behind `TaskLoop.coordinate`, which stays
  as the entry point for the application's apply, undo and baseline transactions.
- Runs do not take the writer lock: a worktree run owns its checkout, and chats that
  share a project folder run their turns concurrently by design. So a pause has no
  lock to release yet. Workflows take the lock in Phase 7, and pause releases it then.
- A pause request is the record field `pausing` (`turnEnd` or `now`), not a status.
  The paused state is the status `paused` plus `pause` (time, whether the last turn
  was cut short, and a private snapshot of the run's own worktree as the baseline).
  A direct-folder run gets no baseline, so resume says the changes are unknown.
- A paused run keeps its `maxParallel` slot, as an idle run does, and shutting its
  owner down leaves it `paused`. `restore`, `handoff` and `switchProvider` refuse a
  paused run; only `resume` brings it back. Heartbeat pruning skips paused runs.
- Resume sends nothing. The pause facts are the read-only prompt
  `context.resume-notice`, sent once at the start of the next delivered turn.
- Release note for Phase 4: a chat turn no longer times out while a person decides a
  permission. The turn timeout now counts only the time the turn is running.

## Design notes from Phase 7 and 8

- Workflow records live in their own store, `<workflows>/engine/runs/`, written by the same
  `createRecordStore` as every other run. They are not in a project's run store, so the Runs
  page, leftover detection and Heartbeat pruning do not see child runs.
- The parent record's fields are `children` and `workflow` (plan, guidance, question, retry and
  repair counts, the event cursor). A child has `parent` and `role`. The parent's ledger holds
  `workflow` events; a child's ledger holds ordinary run events (prompt, message, tool call,
  permission, turn end, status).
- Only records that use these fields are written as format 2. A chat or Relay record stays
  format 1, so an older Code60 keeps reading them after a downgrade.
- The engine is asynchronous to load (`ready`) and to start; `status` reads memory. A step is
  appended to the ledger before subscribers hear of it.
- Imported events keep their old sequence numbers, which were shared by every workflow, so
  cursors saved in the application's registry stay valid. `workflows.sqlite` is renamed to
  `workflows.sqlite.imported` only when every workflow in it was imported; otherwise it stays
  in place, the failure is reported through `warn` and `importFailure`, and the next start
  tries again, skipping what is already on run records.
- A workflow holds its checkout's writer lock while it runs and releases it when it waits for
  a person, pauses or ends. The application's workflow worktrees are siblings of the project
  folder, so the lock does not block applies to the project.
- `pause` takes `{ at: "turnEnd" | "now" }`; the application still asks for `now`. A resumed
  workflow restores a saved session when the provider can. Only a session that existed before
  the pause gets the `context.resume-notice`; a step that starts afresh is told nothing.
- A request that offers options but no once-only allow option is now decided by the gate:
  allowed by auto-approve (the ACP client answers cancelled), otherwise denied. Nobody is asked.
- The `worktree` workspace creates `code60/workflow-<id>` under the workflow's state folder.
  The application keeps preparing its own worktree and passes `direct`, as before.
- Phase 8 made three modules: `search` (RAG and codebase search), `usage` and `debugger`
  (debug cases and the escalation ladder). The workflow engine takes `allowPermission` instead
  of importing the codebase search permission match. The kernel stays a folder in `src/core`.

## Pull requests for Phases 0 to 3

| PR  | Content                                                          | Depends on |
| --- | ---------------------------------------------------------------- | ---------- |
| 0   | ADR, plan, kernel folder, boundary rule, AGENTS.md fixes         | none       |
| 1a  | Isolated orchestrator listeners                                  | 0          |
| 1b  | Event sequence numbers, persisted-before-published, cursor reads | 1a         |
| 2a  | Kernel turn primitives, `oneShot`, the five helpers              | 0          |
| 2b  | Kernel `openSession` and `closeSession`; `Run` on them           | 2a, 1b     |
| 3a  | The kernel is the only permission answerer                       | 2a         |
| 3b  | Permission gate, policy chain, saved asks                        | 3a, 2b, 1b |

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
- Append to the ledger before publishing, or publish with `persisted: false` when the
  append is still pending. Measure the latency cost on streamed message chunks first.
- Add cursor reads to the record store. Implemented as `eventsAfter(runId, after)`, which
  returns the later events and the cursor to pass next time; an event saved without a
  sequence number takes the one after its predecessor.
- The log sink stays at run lifecycle points and usage and Mission Control stay in
  `src/agents` (see the design notes), so no sink moved.

As built (1b): `createEventStream` in `src/core/kernel/events.ts` delivers each event when
its append settles, or after a 50 ms grace period marked `persisted: false`. Measured on a
local disk, a streamed chunk's append settles in about 0.6 ms (p99 2.5 ms), so views
normally take the persisted path. View state from `runs()` can lead the event feed by that
long; code that needs both waits for the event.

## Phase 2: sessions (K1), turns (K2) and `oneShot`

- Extract `openSession`, `closeSession`, `applySelections`, `runTurn` and
  `cancelTurn` from `Run` into the kernel. `Run` calls them; behavior is unchanged.
- Fold `sessionResourceAgents` into `openSession`.
- Add `oneShot(spec, prompt, limits)` and move chat title, search summary, episodic
  memory, agent memory and workflow draft onto it. Each keeps its own prompt,
  limits, timeout, output parsing and error wording.

As built (2b): `openSession` (start or restore, session resources, wall-time start
deadline) and `closeSession` are in `src/core/kernel/sessions.ts` and `Run` uses them at
every start and stop site. Still in `Run`: `applySelections`, `runTurn` and `cancelTurn`,
which are tied to run status and move with Phase 4's turn deadline. `WorkflowEngine`
still decorates its agents with `sessionResourceAgents` directly until Phase 7.

## Phase 3: permission gate (K3)

- Move `decide`, `allowPermission` and `orchestrationAutoApproval` into one policy
  chain.
- Move pending asks from `Run` into K3; save them in the run record; add the
  `notify(ask)` port. `controller.ts` and `relay-service.ts` answer through K3 only.
- Enforce `SEC-2.2.1` and `SEC-2.2.2` in K3 alone, and add a test that no other code
  answers ACP permission requests.

As built (3a, 3b): `bindPermissions` and `createPermissionGate` are in
`src/core/kernel/permissions.ts`. `basePolicy` in `src/core/policy.ts` is the first link
of the chain and `OrchestratorOptions.restrict` adds restricting links. Pending asks are
saved as `pendingPermissions` in the run record. A request that offers options but no
once-only allow option is denied by policy without asking anyone. `WorkflowEngine` answers
through `bindPermissions` but keeps its own questions until Phase 7.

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

As built: see the design notes from Phase 7 and 8. Still to do one release later: delete
`src/core/workflow-import.ts` and the `workflows.sqlite.imported` files.

## Phase 8: slim `src/core` (optional)

- Move RAG, codebase search, `UsageStore` and the debugger out of `src/core` into
  their own modules. This changes module boundaries, so update
  `test/boundaries.test.ts`, the Structurizr model, `KB-ARCH-003` and
  `ARCHITECTURE.md` (`CON-3.1.2`).

As built: `src/search`, `src/usage` and `src/debugger`, each with its own `AGENTS.md` and
boundary rule. `core` imports none of them.

## Open questions

- Should the kernel become its own `src` module instead of a folder inside `src/core`?
  Phase 8 left it a folder: its boundary rule already holds, and a move would only rename
  imports.
- Should the Runs page show workflows and their child runs? They are in a separate store today.
- Should the application use the engine's `worktree` workspace instead of preparing its own?
- Does `automation` keep its own durable schedule store, or does it move onto run
  records later?
