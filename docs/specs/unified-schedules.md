# One schedule system for timed and recurring work

Status: implemented 2026-12-17 (see Implementation notes); open questions decided 2026-12-17. Written in Code60's four spec steps (intent, requirements, design, plan) so it can be pasted into the Specs page or handed to Relay as is.

---

## 1. Intent

Replace Agent Timers, goal check-ins and the separate Scheduled Jobs model with one schedule system run by the backend scheduler, so people and agents use one thing for any timed or recurring work: a one-time reminder, a recurring duty where each run has its own done-when, or a goal that ends when it is achieved.

---

## 2. Requirements

### Model

**REQ-1.1 One system.** The system shall keep every piece of timed or recurring work (a conversation's reminder, recurring duty or goal, and a background job) as a schedule in the backend scheduler's store, and shall have no other mechanism that wakes an agent on a clock.

**REQ-1.2 Owner.** The system shall give each schedule exactly one owner: a conversation (the built-in Relay, a Custom Assistant or a project chat), or no conversation (a background job that runs a prompt or a workflow as a Scheduled Job does today).

**REQ-1.3 When.** The system shall let a schedule run once (10 seconds to 7 days from now, by delay or by a set time), every N (1 minute to 7 days), daily at a time in a time zone, or weekly on chosen days at a time in a time zone, and may stop it after a set number of runs from 1 to 1,000.

**REQ-1.4 Name and brief.** The system shall store with each conversation-owned schedule a name of at most 80 characters and a brief of at most 2,000 characters that says what to do on each run, written by the owner to its future self and sent back word for word.

**REQ-1.5 Each-run done-when.** Where a schedule has an each-run done-when of at most 600 characters, the system shall send it with every run and record the owner's report of whether that run was done.

**REQ-1.6 Goal.** Where a schedule has a goal (a statement and a done-when of at most 600 characters each), the system shall keep the schedule until its owner ends it as achieved or abandoned or the person ends it.

**REQ-1.7 Only if changed.** Where a schedule is set to run only if something changed, the system shall compare in code, before each run, the worker turns that ended in the owner conversation and the Factory line of each watched project since the last run it delivered, and shall skip the run with no model turn when nothing changed, however long that lasts.

**REQ-1.8 Limits.** The system shall allow at most 10 schedules per conversation, of which at most 3 have a goal, and at most 100 background jobs.

### Agent tools

**REQ-2.1 One tool set.** The system shall offer conversations four schedule tools (`code60_set_schedule`, `code60_list_schedules`, `code60_report_run`, `code60_end_schedule`) and shall no longer offer `code60_set_timer`, `code60_list_timers`, `code60_cancel_timer`, `code60_set_goal`, `code60_list_goals` or `code60_end_goal`.

**REQ-2.2 Own schedules only.** Each schedule tool shall reach only the calling conversation's own schedules.

**REQ-2.3 Who gets what.** The system shall offer the schedule tools to the built-in Relay, Custom Assistants and project chats; shall refuse a goal from a project chat; shall refuse watched projects from any conversation but the built-in Relay; and shall offer no schedule tool to workers, workflows or background jobs.

**REQ-2.4 Debugger brief turns.** While a turn was started by a Debugger brief, the system shall refuse every schedule tool except `code60_list_schedules`.

**REQ-2.5 No job tools.** The system shall offer no agent tool that creates, changes or runs a background job.

**REQ-2.6 Report a run.** When the owner calls `code60_report_run` for its latest delivered run with done or not done and a note of at most 400 characters, the system shall record the outcome on the schedule and show it to the person.

### Delivery

**REQ-3.1 Pending run.** When a conversation-owned schedule comes due and is not skipped, the system shall save a pending run on the schedule before it tells the owner conversation.

**REQ-3.2 Next free turn.** When a conversation has pending runs, the system shall send them at that conversation's next free turn, after the person's queued messages and worker updates, as one Code60 message that says it is from Code60 and not from the user.

**REQ-3.3 Merge, never queue.** If a schedule comes due again while its earlier run is still pending, then the system shall merge the new run into the pending one, count the merged runs and keep the newest changes, and shall never queue a second message for that schedule.

**REQ-3.4 Held while stopped.** While the person has stopped or cancelled a conversation and has not written since, the system shall hold its pending runs and start no turn, including across a backend restart.

**REQ-3.5 Own task.** When a pending run is sent before the person has written since the backend started, the system shall start it under a task of its own with the conversation's ordinary permissions.

**REQ-3.6 Clear on delivery.** When the owner conversation accepts the message that carries a pending run, the system shall clear that pending run; if the message is refused, the run shall stay pending.

**REQ-3.7 Person's changes are told.** When the person ends or pauses one of a conversation's schedules, the system shall name it to that conversation once, before its next message.

### Persistence and restart

**REQ-4.1 Saved.** The system shall save every schedule with its pending run, its run outcomes, its count of worker turns ended and its Factory baseline, so schedules, pending runs and only-if-changed comparisons all resume after the backend restarts.

**REQ-4.2 No replay.** While the backend is stopped, the system shall run no schedule; when it starts, it shall not replay recurring runs missed while it was stopped, shall record them once as missed, and shall continue each schedule from its next time.

**REQ-4.3 Missed one-time run.** If a one-time schedule's time passed while the backend was stopped, then the system shall deliver it once when the backend starts, with its original due time.

**REQ-4.4 Undo.** When the person undoes a request, the system shall end the schedules the conversation set during and after that request.

**REQ-4.5 Owner gone.** When an owner conversation is deleted, or its project is forgotten, the system shall end its schedules; archiving the owner shall neither end nor pause them.

### Background jobs

**REQ-5.1 Jobs run as today.** The system shall run background jobs as Scheduled Jobs run today: saved explicit allowlists that deny everything else, no interactive approval, concurrency lanes, one run per repository at a time, and no replay.

**REQ-5.2 Existing jobs kept.** The system shall keep every Scheduled Job saved before this change as a background job, with its schedule, action and history.

### Person controls

**REQ-6.1 Schedules page.** The system shall have one Schedules page that lists every schedule, conversation-owned and background, with its name, owner, when, next run, last run and its outcome, quiet runs skipped in a row, and goal if it has one.

**REQ-6.2 Row actions.** The system shall let the person pause, resume and end any schedule, and run a background job now, from each row's overflow menu, and shall confirm End with a danger modal whose default focus is Cancel.

**REQ-6.3 Create from the page.** The system shall let the person create a schedule for a conversation from the Schedules page with an owner, name, brief, when and an optional each-run done-when.

**REQ-6.4 In the chat.** Whenever a conversation owns schedules, the system shall list them in its composer with each one's name, next run, last outcome and an End, for the built-in Relay, Custom Assistants and project chats alike.

**REQ-6.5 Pause all.** The system shall keep one Pause all and one Resume all that cover every schedule.

### Security

**REQ-7.1 Ordinary permissions.** The system shall run every turn a schedule starts under its conversation's ordinary permissions, and the scheduler shall never run a conversation's turn itself.

**REQ-7.2 No new authority.** A turn a schedule starts shall gain no authority over the Factory, specs or approvals beyond what its conversation already has (`SEC-2.3.2`, `SEC-2.3.9`).

**REQ-7.3 One security rule.** The change shall replace `SEC-1.3.11` and `SEC-1.3.13` with one schedules rule in SECURITY.md, with rationale and tests, in the same pull request as the behaviour (`CON-4.1.3`).

### Migration and versions

**REQ-8.1 Goals move over.** When Code60 first starts after the change, the system shall move every goal in each conversation's `goals.json` into a schedule with its statement, done-when, interval, watched projects, Factory baseline and quiet-skip count, shall keep a copy of each file, and shall lose no goal.

**REQ-8.2 Store format.** The system shall raise the scheduler store's format, migrate formats 1 and 2 forward in one transaction with a test for each, retire the `chat-goals` registry entry and update the version registry (`VER-4.2.2`, `VER-4.2.5`).

**REQ-8.3 Breaking tool change.** The release notes shall list the removed timer and goal tools as a breaking change to Code60's MCP tool set (`VER-3.2.2`).

### Prompts and docs

**REQ-9.1 Prompt catalog.** The system shall define the schedule tool text, the run message and the person's-changes notice in `src/contracts` as prompt catalog entries, and shall retire `context.timer-tools`, `context.goal-tools`, `task.timer-wake`, `task.goal-check-in` and `task.goal-ended`.

**REQ-9.2 Eval.** The system shall cover the new entries with an eval that checks the agent picks the right kind of schedule, checks a run's done-when before it reports the run, ends an achieved goal and leaves an unmet one running, with a committed live record (`EVAL-3.1.1`).

**REQ-9.3 Capabilities.** The change shall replace the Agent Timers, Agent Goals and Scheduled Jobs capability entries with one Schedules entry and regenerate the capability reference (`CON-2.1.5`).

---

## 3. Design

### Summary

The backend scheduler in `src/automation` becomes the only clock. It already saves its state, claims a run before it starts it, never replays work, and keeps lanes and per-repository locks. It gains three things: a one-time schedule, a run limit, and a second way to dispatch, called **signal**, for schedules owned by a conversation. A signal run starts no agent: the scheduler saves a pending run on the schedule and tells a handler, and the owner conversation sends it at its next free turn. Background jobs keep today's **run** path unchanged.

`ChatTimers` (`src/application/chat-timers.ts`) and `ChatGoals` (`src/application/chat-goals.ts`) are removed. Each conversation gets a thin `ConversationSchedules` adapter that turns tool calls into scheduler requests and pending runs into a delivery lane. The six timer and goal tools become four schedule tools, and the two wake-up messages become one.

### Data model (scheduler store, format 3)

In `src/contracts/automation.ts`:

- `automationScheduleSchema` gains `once{at}` beside `interval`, `daily` and `weekly`.
- `automationSchema` gains an optional `runsLeft` (1 to 1,000). A run that reaches 0 ends the schedule.
- `automationActionTypeSchema` gains `conversation`. A conversation action holds:
  - `owner`: one of `{kind:"relay"}`, `{kind:"assistant", id}` or `{kind:"project-chat", project, chat}`. Use the stable ids those conversations already use (`VER-6.1.2`).
  - `brief` (at most 2,000 characters) and an optional `eachRunDoneWhen` (at most 600).
  - An optional `goal{statement, doneWhen}` (at most 600 each).
  - An optional `watch{workers: true, projects: string[] (at most 5, Relay only)}`. Its presence means "only if changed".
  - `setBy{requestId?}`, so Undo can end the schedules a request set.
- Each conversation schedule also carries runtime fields, which the scheduler updates the way it already advances `nextRunAt`:
  - `pending?{dueAt, merged, changes[]}`
  - `lastRun?{at, outcome?: "done"|"not_done", note?}`
  - `quietSkips`
  - `missed?{at, count}`
  - `watchState{workerTurns, baseline: Record<project, FactoryLine>}`
- The state gains `held: OwnerRef[]` (the conversations the person stopped and has not written to since) and `told: {owner, scheduleId, change: "ended"|"paused"}[]` for REQ-3.7.
- Limits: at most 100 background jobs, at most 10 schedules per owner and 3 goals per owner. Raise the overall cap from 100 to 1,000 entries.
- Raise `AUTOMATION_STATE_FORMAT` from 2 to 3. `parseAutomationState` migrates formats 1 and 2 forward in one transaction and keeps a copy of the format 2 file (`VER-4.2.3`).

Signal runs write no rows to the shared execution history. A schedule that runs every minute would otherwise use up the 5,000-row cap within days and push background-job history out. Their history is the runtime fields above.

### Scheduler: the signal path

In `src/automation/handlers.ts`, `ActionHandler` gains `mode: "run" | "signal"` and, for signal handlers:

- `precheck(automation) => Promise<{changes: string[], watchState}>`, which reads what the schedule watches.
- `notify(owner)`, which tells the owner it has pending runs.

`Scheduler.dispatch` (`src/automation/scheduler.ts:393`) branches on mode. For a signal schedule that is due:

1. If `pausedAll` is set or the schedule is disabled, advance it and do nothing else.
2. If the schedule watches something, call `precheck`. With no changes, increment `quietSkips`, advance `nextRunAt`, save, and stop there.
3. Otherwise set `pending`, or merge into it (`merged += 1`, keeping the newest 20 changes). Reset `quietSkips` and the watch counters, store the new baseline, decrement `runsLeft`, advance, **save**, then call `notify`. The save comes before `notify`, as claims do today.

The scheduler runs no lanes or repository locks for signal runs, because they start no agent.

New protocol requests, each scoped to one owner:

- `pendingFor(owner)`
- `acknowledge(owner, scheduleIds)`
- `reportRun(owner, scheduleId, outcome, note)`
- `noteWorkerTurn(owner)`
- `setHeld(owner, held)`
- `endForOwner(owner, filter)`, used for Undo and for an owner that is gone

Raise `AUTOMATION_PROTOCOL_VERSION`.

On restart, `initialize` already moves recurring schedules forward from now. For signal schedules it records the occurrences it skipped as `missed`. A `once` schedule whose time passed is made pending at once (REQ-4.3). Pending runs and holds load from the store, so nothing is lost or sent twice.

### Module boundaries

`automation` still imports only `core`, `contracts`, `platform` and `search`. It knows owners only as opaque values that it saves.

The conversation handler is built in `gateway`, as the workflow handler is today: a new `src/gateway/schedule-automation.ts` exports `createConversationActionHandler`, registered at `src/gateway/server.ts:549-566`. It:

- resolves an owner to the live `RelayService` (Relay or a Custom Assistant) or to a project chat session in `ConversationCoordinator`;
- reads Factory lines for `precheck`, moving `readFactoryLines` and `lineChanges` out of `relay-service.ts` and `chat-goals.ts` into a small application helper;
- returns `handler_unavailable` when the owner no longer exists. That ends the schedule under REQ-4.5.

`ConversationSchedules` (application) holds no clock. It:

- routes the four tools to scheduler requests through the in-process `scheduler.request`;
- sends `noteWorkerTurn` from `relay-service.ts:2870` and from the coordinator's worker turn-end path;
- exposes `pending()` and `acknowledge()` to the existing delivery code.

In Relay, the goal lane (`goalLaneOpen`, `deliverCheckIns` at `relay-service.ts:534-542`) becomes the schedule lane. In project chats it replaces `deliverWakes` (`conversation-coordinator.ts:731`). Stop and Cancel call `setHeld(owner, true)`, and the person's next message calls `setHeld(owner, false)`.

### Agent tools

Defined in a new `src/contracts/schedule-tools.ts` (`kind: "schedule"`), gated in `mcpToolsForRole` (`src/contracts/mcp-tools.ts:74`):

- `code60_set_schedule`
  - Required: `name`, `brief`, `when`.
  - `when` is one of: `{in: seconds}`, `{at: ISO date-time}`, `{every: seconds, start?: {in}|{at}}`, `{daily: "HH:MM", timeZone}` or `{weekly: {days, time, timeZone}}`.
  - Optional: `times`, `eachRunDoneWhen`, `goal{statement, doneWhen}`, `onlyIfChanged: boolean` and `projects` (Relay only).
  - A goal requires `every` of 15 minutes or more, today's shortest goal check-in interval.
- `code60_list_schedules`: returns each schedule's id, name, when, next run, pending, last run and outcome, quiet skips, and goal.
- `code60_report_run{scheduleId, outcome: "done"|"not_done", note}`.
- `code60_end_schedule{scheduleId, reason, outcome?: "achieved"|"abandoned"}`. `outcome` is required when the schedule has a goal.

The tool text should steer the choice the way the current timer and goal descriptions do: a single reminder is `in` or `at`; a recurring duty is `every`, `daily` or `weekly` with an each-run done-when; something to see through is a goal with `onlyIfChanged`. Debugger brief turns keep only `code60_list_schedules` (`INCIDENT_TURN_CONTROL_READS`, `relay-service.ts:175`).

### Messages

In a new `src/contracts/schedule-prompts.ts`. Catalog ids `task.schedule-run` and `task.schedule-changed`; context id `context.schedule-tools`.

```text
Code60 schedule: schedules this conversation owns came due. This message is from Code60, not from the user.
- Schedule {{scheduleId}} "{{name}}" ({{when}}), due at {{dueAt}}{{merged}}.
  Each run: {{brief}}
  This run is done when: {{eachRunDoneWhen}}
  Goal, set {{setAt}}: {{statement}}
  Goal is achieved when: {{doneWhen}}
  Changed since {{since}}:
    - {{change}}
Do what each schedule's brief asks. Where a run has a done-when, check it yourself, then record
the result with code60_report_run. Where a schedule has a goal, check it against its done-when,
reading what changed for yourself rather than trusting these lines: if it is achieved, end the
schedule with code60_end_schedule and tell the user; otherwise take the next step it needs, or
tell the user what you need from them.
```

Lines for absent fields are left out. The notice for the person's changes follows today's `task.goal-ended` text, covering both ended and paused schedules.

### Person controls

- **Schedules page.** Under System → Schedules. It's a dense table, so it uses full width. `retiredPages.automations` (`src/renderer/navigation.ts:48`) redirects to it instead of to the Factory.
  - Columns: Name, Owner, When, Next run, Last run, Goal.
  - Row overflow menu: Pause, Resume, End, and Run now (background jobs only). End uses a danger modal.
  - The header has Pause all and Resume all, plus New schedule (conversation owners only).
  - The page reads through the existing `automation` bridge operation (`src/bridge/automation.ts`).
- **Composer.** One `ChatScheduleList` replaces `ChatTimerList` and `ChatGoalList` (`src/renderer/chat-page.tsx:516-530`). The tray opens whenever the conversation owns a schedule. This also fixes two bugs today: Relay and Custom Assistant timers never show (`relay-service.ts:1670` fills only goals), and the goal list shows only when something else has opened the tray (`chat-page.tsx:484-490`).
- **Snapshot and actions.** `OrchestrationChat` gets `schedules?` and the actions `end-schedule` and `pause-schedule`/`resume-schedule`. These replace `end-goal` and `cancel-timer` (`src/bridge/index.ts:1133-1139`).

### Security

One new rule replaces `SEC-1.3.11` and `SEC-1.3.13`. It keeps their guarantees:

- Orchestrators only, never workers.
- A conversation reaches its own schedules only.
- Goals only for Relay and Custom Assistants; Factory watching only for Relay.
- Merge, never queue.
- Held while the person has stopped the conversation, now saved across restarts.
- A run after a restart starts under a task of its own with ordinary permissions.
- The person can see and end every schedule.

It changes one guarantee: chat schedules now survive a restart, which `SEC-1.3.11` forbade for timers. Stopping the backend still stops every schedule (`SEC-1.2.9`).

`SEC-2.1.2` and `SEC-2.1.3` stay as written, because the scheduler never runs a conversation's turn: the conversation does, under its own permissions.

### Migration

At startup, before the conversation handler registers, a one-time step reads `goals.json` from Relay's root and from each Custom Assistant's root. These files hold up to 3 goals each, format 1.

Each goal becomes a `conversation` schedule with:

- `every = checkEverySeconds`, anchored on its `nextCheckAt`;
- its `goal`;
- `watch{workers: true, projects}`;
- its baseline lines and `quietSkips`;
- the brief "Work toward this goal." (goals had no brief).

The step renames each file to `goals.json.migrated`. A file it cannot read is kept and reported, as today. Timers are not migrated: they are held only in memory, and the upgrade restarts the backend, which already ends them.

### Prompt evals

The `goal-check-in` eval becomes `schedule-run`, with cases for:

- a one-time reminder;
- a recurring duty whose each-run done-when is met;
- one whose done-when is not met (the agent must report not done);
- an achieved goal (the agent must end it);
- an unmet goal (the agent must leave it running).

Plus a tool-choice case for the set call. The live `--record` run is billed and needs the person's OK before it runs.

The `context.timer-tools` waiver (it expires on 2026-12-31) is dropped along with that entry.

### Risks

- **Store writes.** A 1-minute schedule writes the store once a minute, which is well within its 16 MB limit and lock. Quiet skips also write, because `nextRunAt` and `quietSkips` change. If this shows up in telemetry, batch the saves.
- **Breaking tool change.** Removing six tools breaks the MCP tool set. Only Code60's own conversations receive these tools, so no outside caller breaks, but the release notes must still say so.
- **Changing scheduler code.** The scheduler is safety-critical code. The signal path must not change the run path: the existing scheduler tests must pass unchanged.

### Not in this spec

- An editor for background jobs (prompt and workflow jobs stay view, pause, run now and end only).
- Event triggers such as webhooks.
- Custom Assistants watching a project's Factory.
- A minimum number of runs for only-if-changed schedules: there is still no floor.

---

## 4. Plan

Stages run one after another; tasks in one stage run at the same time, each in its own worktree.

### Stage 1: Foundations

**T1 (Lane A) Scheduler store, one-time schedules and the signal path.** Requirements: REQ-1.1, 1.3, 1.7, 1.8, 3.1, 3.3, 4.1, 4.2, 4.3, 8.2.
Files: `src/contracts/automation.ts`, `src/core/recurrence.ts`, `src/automation/handlers.ts`, `src/automation/scheduler.ts`, `src/automation/store.ts`, `src/contracts/versions.ts`.
Work:
- Add `once` schedules and `runsLeft`, the `conversation` action type, the runtime fields, `held` and `told`.
- Add signal mode with `precheck` and `notify`, plus the new protocol requests.
- Migrate format 2 to 3.
Check, with injected clocks and fake handlers:
- a quiet skip writes no history row and counts up;
- a due run is saved before `notify`;
- a second due run merges;
- a missed recurring run is recorded once;
- a missed one-time run is delivered once after restart;
- formats 1 and 2 migrate;
- every existing scheduler test passes unchanged.

**T2 (Lane B) Schedule tool and message contracts.** Requirements: REQ-1.4, 1.5, 1.6, 2.1, 2.6, 9.1.
Files: new `src/contracts/schedule-tools.ts` and `src/contracts/schedule-prompts.ts`; entries in `src/contracts/prompt-catalog.ts` and `src/contracts/prompt-evals.ts`; `src/contracts/tool-text.ts`.
Check:
- the parse tests cover every `when` form, the limits and the 15-minute minimum for goals;
- render tests cover the run message with and without each optional line, and the changes notice.

**T3 (Lane C) Security and versioning text.** Requirements: REQ-7.1, 7.2, 7.3, 8.3.
Files: `SECURITY.md` (one schedules rule replacing `SEC-1.3.11` and `SEC-1.3.13`, with rationale), `knowledge/governance/versioning-standards.md` if any rule text changes, release notes entry.
Check: `npm run kb:check` passes, and every guarantee listed under Design → Security is in the new rule.

### Stage 2: Wiring

**T4 (Lane A) Conversation handler.** Needs T1, T2. Requirements: REQ-1.2, 1.7, 4.5, 7.1.
Files: new `src/gateway/schedule-automation.ts`, registration in `src/gateway/server.ts`, a new application helper for Factory lines (moved from `relay-service.ts` and `chat-goals.ts`).
Check:
- `precheck` reports worker turns and Factory changes, and nothing when quiet;
- an owner that no longer exists ends its schedules;
- Factory lines are read only for Relay owners.

**T5 (Lane B) Conversations use schedules.** Needs T1, T2. Requirements: REQ-2.2, 2.3, 2.4, 2.5, 3.2, 3.4, 3.5, 3.6, 3.7, 4.4, 6.4 (snapshot and actions), 7.2.
Files: new `src/application/conversation-schedules.ts`; `relay-service.ts`, `conversation-coordinator.ts`, `host-chats.ts`, `host-chat-tools.ts`, `src/contracts/mcp-tools.ts`, `src/bridge/index.ts`.
Work:
- Route the four tools and gate them by role.
- Replace the timer and goal lanes with the schedule lane.
- Save holds on Stop and Cancel, end schedules on Undo, and send `noteWorkerTurn`.
- Add `schedules` to the chat snapshot, with its actions.
Check:
- project chats cannot set a goal;
- Custom Assistants cannot watch projects;
- Debugger brief turns can only list;
- a held conversation gets no turn, before or after a restart;
- runs come after queued messages and worker updates;
- a refused message keeps its runs pending.

**T6 (Lane C) Goals migration module.** Needs T1. Requirements: REQ-8.1.
Files: new `src/application/schedule-migration.ts` and its test.
Check: goals from Relay and from two assistants become schedules with the same interval, baseline and quiet-skip count; files are renamed; an unreadable file is kept and reported; running it twice adds nothing.

### Stage 3: Surfaces and cleanup

**T7 (Lane A) Turn on migration, remove timers and goals.** Needs T4, T5, T6. Requirements: REQ-1.1, 2.1, 9.1.
Files:
- `src/gateway/server.ts`: run the migration before the handler registers.
- Delete `src/application/chat-timers.ts`, `src/application/chat-goals.ts`, `src/contracts/timer-tools.ts`, `timer-prompts.ts`, `goal-tools.ts` and `goal-prompts.ts`, and their bridge re-exports.
- Retire the five old catalog ids.
- Move `TimerClock` to where `worker-stall.ts` can still use it.
Check: `npm run check` passes, and no source file names the old tools.

**T8 (Lane B) Schedules page and composer list.** Needs T5. Requirements: REQ-6.1, 6.2, 6.3, 6.4, 6.5.
Files: a new Schedules page in `src/renderer`, `navigation.ts` (the redirect), new `chat-schedule-list.tsx` replacing `chat-timer-list.tsx` and `chat-goal-list.tsx`, `chat-page.tsx`, `src/bridge/automation.ts`.
Check:
- renderer tests for the list, the row actions, the End modal (focus on Cancel) and the create form;
- the composer tray opens when the only item is a schedule;
- the old `automations` link opens Schedules;
- UX rules: title case, no em dashes, dates as "November 5th, 2026, 8:00 AM".

**T9 (Lane C) Eval.** Needs T2. Requirements: REQ-9.2.
Files: `scripts/schedule-run.mjs`, `scripts/evaluate-schedule-run.mjs`, `test/schedule-run.test.mjs`, and the coverage entry. Remove the `goal-check-in` eval files.
Check:
- the unit test passes with no model calls;
- ask the person before the billed `--record` run, then commit `evals/records/schedule-run.json`;
- `npm run check:prompt-evals` passes.

### Stage 4: Docs and end-to-end

**T10 (Lane A) Capabilities and architecture docs.** Needs T7, T8. Requirements: REQ-9.3.
Files:
- `src/contracts/knowledge.ts`: one Schedules entry replacing `agent-timers`, `agent-goals` and `automations`.
- The regenerated capability reference.
- `architecture/structurizr/`, `knowledge/architecture/c4/` and `test/boundaries.test.ts` if the new gateway handler changes a relationship.
Check: `npm run generate:capabilities`, `npm run kb:check`, `npm run c4:check`.

**T11 (Lane B) Security and restart tests.** Needs T7, T8. Requirements: REQ-3.4, 3.5, 4.1, 4.2, 4.3, 5.1, 5.2, 7.1, 7.3.
Files: `test/relay-service.test.ts`, `test/e2e.test.ts`, and a new security test for the schedules rule.
Check: an end-to-end restart with a pending run, a held conversation and a migrated goal behaves as the requirements say; an existing background job keeps its history and still denies tools outside its allowlist; `npm run check:pr` passes.

---

## Implementation notes (2026-12-17)

The build follows the design above, with these differences:

- **Own list, not an action type.** Conversation schedules are a `schedules` list in the scheduler store (`src/contracts/schedules.ts`, `src/automation/schedules.ts`), beside `automations`, `held` and `notices`. Background jobs, their lanes, claims and executions are untouched, and a signal run writes no execution row.
- **Owners.** `{kind:"relay"}`, `{kind:"assistant", id}` and `{kind:"chat", id}`, where a project chat's id is its chat folder's id, which stays the same across restarts and projects.
- **Signals, not a handler.** The scheduler takes a `ScheduleSignals` (`changed(owner, due)`, `readLines(owner, projects)`). The application's `ScheduleHub` implements it, and the gateway passes it to `startSchedulerRuntime` and attaches the scheduler to it. `readLines` reaches only Relay's Factory reads (`SEC-2.3.9`), bounded to 10 seconds.
- **Protocol requests.** `schedules`, `scheduleCreate`, `scheduleEnd`, `scheduleSetEnabled`, `scheduleInbox`, `scheduleDelivered`, `scheduleReport`, `scheduleWorkerTurn`, `scheduleHold` and `scheduleRetain`; `AUTOMATION_PROTOCOL_VERSION` is 2.
- **A block stops jobs only.** A leftover agent's block stops background jobs from launching but not conversation schedules, which start no agent. Pause all stops both, and resuming does not catch up.
- **A closed Custom Assistant** is opened in the background (not selected) when a run waits for it, at the run or after a restart. Archiving an assistant ends its schedules.
- **Notices.** Ending a schedule replaces an earlier paused or resumed notice for it, so the conversation hears the final state once.
- **Goals migration.** `goals.json` is read once when Relay's or an assistant's store opens and the scheduler is attached, each goal becomes a schedule with that goal, and the file is renamed `goals.json.migrated`.
- **Store copy.** Opening a format 1 or 2 store keeps `state.format-<n>.json` before the first save (`VER-4.2.3`), and a newer format is refused unchanged (`VER-4.2.1`).

## Decisions (2026-12-17)

1. **Page location.** The Schedules page goes under System → Schedules.
2. **Background job editing.** Not in this spec. People can view, pause, resume, run now and end background jobs; an editor for them is a later spec.
3. **Holds across restart.** A conversation the person stopped stays held across a backend restart (REQ-3.4). This is stricter than today, where a goal check-in can wake a stopped Relay after a restart.
4. **Eval record.** Not approved in advance. T9 asks the person before the billed `--record` run.
