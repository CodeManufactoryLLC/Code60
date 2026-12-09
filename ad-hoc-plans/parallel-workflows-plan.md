# Parallel workflows implementation plan

Let the workflow engine run the tasks of one stage at the same time, with one worktree per
lane and an engine-owned coordinator agent, so an approved spec plan can run as a workflow.

The decision lives in `KB-ARCH-017`
[ADR: Parallel Workflows with a Coordinator Role](../knowledge/architecture/decisions/parallel-workflows.md).
This plan sequences the work.

The owner said "implement the plan" on 2026-12-07. Each phase is its own pull request or
short series, and each must pass `npm run check:pr`.

## Status (2026-12-08)

- Implemented and merged (CodeManufactoryLLC/Code60#574): Phases 1 to 6.
- The eval for the two prompts of Phase 5 is recorded: 36 of 36 on the third run
  (`evals/records/workflow-coordinator.json`).

## Core rule exception (2026-12-07)

`src/core/AGENTS.md` said core must never commit, merge Git branches or remove a worktree
without an explicit user command. ADR sections 2.3 and 2.4 need all three. The owner chose
to amend the rule ("Amend the rule") over integrating private tree snapshots without
commits. The exception covers only a workflow's own `code60/workflow-*` integration and
lane branches and their worktrees; `src/core/AGENTS.md` and `src/git/AGENTS.md` record it.

## Agreed decisions (2026-12-07)

- A spec's plan runs on the workflow engine, not through the spec's chat dispatching
  workers. This replaces the choice of 2026-12-06.
- A coordinating agent is an engine role beside worker and verifier.

## Proposed defaults, not yet confirmed

- Merge on accept, not at the stage barrier (ADR section 2.4).
- One worktree per lane, created and removed only by the engine (2.3).
- `verify` text is derived from EARS requirements; the plan step gains no fields (2.8).
- The role is named coordinator, because Supervisor names the incident owner.
- When a task runs out of repairs, its stage finishes and the next stage does not start (2.7).

## Phases

Every phase before Phase 4 keeps running one task at a time, so each can ship alone.

### Phase 1: staged plan and per-task state

- `src/contracts/workflows.ts`: optional `id`, `stage`, `lane` and `needs` on tasks; the
  same fields on snapshot task rows; plan checks (needs point to earlier stages, one task
  per lane in a stage, stages need the `worktree` workspace).
- `src/core/workflow-engine.ts`: replace the single cursor with task slots; move the body
  of `drive()` into a per-slot loop; add the scheduler loop with concurrency fixed at 1.
- Load records saved with the single cursor as one-lane workflows.
- Done when: every existing workflow test passes unchanged, and a migration test loads an
  old record.
- Implemented. Tasks must be listed in stage order, so one task at a time in plan order
  keeps every stage barrier. A message with no running task goes to the task that runs
  next. The capability text is unchanged, because no page can write stages yet; a scheduled
  job or a drafted workflow may now carry them and they run in order.

### Phase 2: lane worktrees and merge on accept

- `src/git`: commit, merge and abort-merge on Code60's own branches.
- Engine: an integration worktree per workflow, a worktree per lane, bring lanes up to
  the integration tip at each stage barrier, merge on accept under the integration
  checkout's writer lock, a conflict becomes a repair.
- Remove lane worktrees on last merge, completion, failure, cancel and restart.
- Done when: a staged plan runs end to end with concurrency 1 and leaves one branch and
  no lane worktrees.
- Implemented. Notes:
  - A lane with a task in progress is kept when the workflow fails or is cancelled, so
    unmerged work is never deleted; the ADR was changed to say so.
  - One task at a time cannot conflict by itself, because a lane is brought up to date
    when its task starts. The conflict path is tested by changing the integration branch
    during a task; Phase 4 makes it reachable in normal use.
  - The conflict feedback sent to the worker is a string in the engine, like its other
    repair feedback. Phase 5 moves it into the prompt catalog with an eval.
  - The application does not use this yet: it starts the engine in `direct` mode inside a
    worktree it creates itself and passes no Git. Phase 4 must either pass Git and the
    `worktree` workspace, or let a staged plan use the application's worktree as its
    integration checkout when that checkout is on a `code60/*` branch.

### Phase 3: admission in the kernel

- Move the `maxParallel` queue from `orchestrator.ts` into `src/core/kernel` (K6), behind
  the same behavior for chats.
- Update `KB-ARCH-013` section 2.2 wording only if the kernel surface changes.
- Done when: orchestrator tests pass unchanged against the kernel queue.
- Implemented as `createAdmission` in `src/core/kernel/admission.ts`. Finding: the
  orchestrator's limit is per `prepareRuns` call, not one limit for the whole app, and that
  is kept. ADR section 2.5 ("one limit" shared by chat workers and workflow tasks) would
  change chat behavior, so Phase 4 gives each workflow its own queue unless the owner
  asks for a shared one.

### Phase 4: real concurrency

- Engine: start every ready slot of a stage through the kernel queue; active time runs
  while any turn runs; pause, resume and cancel across slots; the failure rule of 2.7.
- Contracts and bridge: `decision` becomes a list; `message` takes an optional task.
- MCP tools `answer_workflow_question` and `send_workflow_message`: same changes.
- Renderer: the workflow view shows stages and lanes, several running tasks and several
  open questions, in one page scroll.
- Capabilities: update `src/contracts/knowledge.ts`, then
  `npm run generate:capabilities && npm run kb:check`.
- Done when: tasks of one stage run at the same time under the limit, and restart in
  mid-stage resumes every slot.
- Implemented. Notes:
  - The workflow is `running` while any task is worked on or could start. It is
    `needs_input` only when a task waits for an answer and nothing else can run. A task
    that waits shows `needs_input` in its own row either way.
  - Each workflow has its own limit (`maxParallel`, default 4). It is not shared with
    chat workers.
  - The workflow holds one writer lock over its checkout and its lanes folder for as long
    as it runs, and a per-workflow queue runs lane and merge steps one at a time. The ADR
    said one lock per lane; this is simpler and no other writer uses those folders.
  - Known limit: when every place is taken, time one task spends waiting for a permission
    answer counts as active time while another task waits for a place.
  - A pause saves one workspace snapshot per task being worked on, so each resumed worker
    is told what changed in its own lane.
  - The application passes its own `code60/workflow-*` branch as `integrationBranch`. The
    engine first commits the saved files in that checkout to the branch, so lanes start
    with them.
  - This repository has no workflow MCP tools, so that item did not apply.
  - The player shows each task's stage and lane and one answer form per open question. It
    has no stage and lane grid yet; Phase 6 adds one on the Specs Plan tab.

### Phase 5: coordinator role

- Engine: the coordinator child run and the five decision points, each with its deadline
  and default.
- Prompts: coordinator turn text and conflict-repair text in `PROMPT_CATALOG`, each with
  an eval and a committed passing record (`KB-GOV-005`). Recording is a billed run and
  needs the owner's approval.
- Done when: each default is proven on timeout, invalid JSON and failed start, and the
  coordinator cannot accept a task or answer a permission ask.
- Implemented. Notes:
  - A plan turns the coordinator on with `coordinator: true`, only together with stages.
    The application sets it for every workflow with stages.
  - The coordinator has one session at a time, in the integration checkout, as a child run
    with the role `coordinator`. Its turns run in the workflow's queue of lane and merge
    steps, so no merge happens while it works. A turn may take 10 minutes of active time,
    or the plan's turn limit when that is shorter. After a failed turn or a pause the next
    decision point starts a new session; every turn carries the plan and the accepted
    results, so no session context is needed.
  - Its permission requests are allowed when the plan approves them itself, else denied.
    They are never shown to the person.
  - Stage start: one turn briefs all tasks of the stage; a briefing goes into the worker's
    task data.
  - Stage barrier: runs after every stage, the last one too, so with a coordinator the
    workflow completes only after the last check. A task sent back loses its accepted
    result, works in a new lane from the integration tip and is verified again. The check
    may send tasks back `repairs` times per stage; then, or when the coordinator fails,
    the person is asked, and any answer lets the stage pass.
  - Merge conflict: the merge stays in place while the coordinator works. If it answers
    `resolved` and no conflict markers are left, the engine commits the merge, brings the
    lane up to it and sends the task back to its verifier. The integration branch can
    hold a resolution the verifier then rejects; the worker's repair is merged on top.
  - Task out of retries: the proposal is added to the failure reason. Nothing is applied.
  - The coordinator is told not to change files outside a merge conflict. If it does, the
    engine commits the change to the integration branch and records `coordinator_changed`.
    No verifier turn checks such a change by itself; later tasks, the stage check and the
    person see it.
  - Prompts: `workflow.coordinator` and `workflow.coordinator-feedback` (conflict, resolved
    conflict, failed stage check) are in the catalog. The owner chose an eval over a waiver
    on 2026-12-08: `workflow-coordinator` (E15, `scripts/workflow-coordinator.mjs`), twelve
    one-turn cases. Seven of them run unrestricted in a private temporary folder, because a
    conflict or a failed check can only be graded by the files left behind.

### Phase 6: run a spec's plan

- `src/contracts`: the pure plan-to-draft function.
- Specs plugin: Run plan, the saved workflow id and plan revision, live task states on
  the Plan tab; remove "Running an approved plan is not part of Specs yet" from the
  capability text.
- Spec assistant rules: allow starting and following the workflow. This changes
  catalogued text, so it needs an eval re-record (billed, needs approval).
- Done when: an approved four-step spec runs from the Specs page to one reviewable
  branch.
- Implemented. Notes:
  - `specPlanWorkflow` in `src/contracts/spec-workflow.ts` builds the name and tasks;
    `specPlanRunProblems` says why a spec cannot run.
  - Run plan opens the Workflows wizard with those tasks. The person chooses the
    repository, reviews and starts the workflow there. The Workflows page then tells the
    Specs plugin (`linkRun`), which saves the workflow id on the spec.
  - The saved run holds the spec revision after the save. A later revision means the spec
    changed after the run began, and the Plan tab says so.
  - The Plan tab reads the workflow every 3 seconds while it works and the page is shown.
    The plan can be run again when that workflow has ended or cannot be read.
  - The chat does not start the run: this repository has no workflow tools for chats. The
    spec tool result tells the chat to point the person to Run plan. The catalogued spec
    assistant rules did not change, so no eval was recorded again.
  - Lifted by Part B of the follow-up: the wizard's assistant now sees the stages and keeps
    them unless asked to change them.
  - Known limit: nothing checks that the saved workflow id is a real workflow; only the
    Workflows page calls `linkRun`, with the workflow it just started.
  - Fixed a Phase 4 fault found here: the application rejected a workflow snapshot when
    the tasks of one stage were accepted out of plan order.

## Open questions

- Should a lane keep its worker's session across stages, to keep context, or start
  fresh each task as today?
- Should the coordinator see every worker's result summary, or only those of the
  current stage and the tasks it needs?
- Does the stage barrier check need its own verifier session, or can it reuse the last
  verifier of the stage?
- Which release line: `main`, or the next `next/<major>.<minor>` branch?

## Not verified while writing this plan

- The reviews merge path (`src/application/reviews.ts`) was not read; Phase 2 may be able
  to reuse part of it.
- The workflow renderer was not read; the Phase 4 UI scope is an estimate.
