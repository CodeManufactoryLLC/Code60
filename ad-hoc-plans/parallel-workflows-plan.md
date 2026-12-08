# Parallel workflows implementation plan

Let the workflow engine run the tasks of one stage at the same time, with one worktree per
lane and an engine-owned coordinator agent, so an approved spec plan can run as a workflow.

The decision lives in `KB-ARCH-017`
[ADR: Parallel Workflows with a Coordinator Role](../knowledge/architecture/decisions/parallel-workflows.md).
This plan sequences the work.

No phase is authorized yet. Each phase is its own pull request or short series, and each
must pass `npm run check:pr`.

## Status (2026-12-07)

- Proposed. Nothing is implemented.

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

### Phase 2: lane worktrees and merge on accept

- `src/git`: commit, merge and abort-merge on Code60's own branches.
- Engine: an integration worktree per workflow, a worktree per lane, bring lanes up to
  the integration tip at each stage barrier, merge on accept under the integration
  checkout's writer lock, a conflict becomes a repair.
- Remove lane worktrees on last merge, completion, failure, cancel and restart.
- Done when: a staged plan runs end to end with concurrency 1 and leaves one branch and
  no lane worktrees.

### Phase 3: admission in the kernel

- Move the `maxParallel` queue from `orchestrator.ts` into `src/core/kernel` (K6), behind
  the same behavior for chats.
- Update `KB-ARCH-013` section 2.2 wording only if the kernel surface changes.
- Done when: orchestrator tests pass unchanged against the kernel queue.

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

### Phase 5: coordinator role

- Engine: the coordinator child run and the five decision points, each with its deadline
  and default.
- Prompts: coordinator turn text and conflict-repair text in `PROMPT_CATALOG`, each with
  an eval and a committed passing record (`KB-GOV-005`). Recording is a billed run and
  needs the owner's approval.
- Done when: each default is proven on timeout, invalid JSON and failed start, and the
  coordinator cannot accept a task or answer a permission ask.

### Phase 6: run a spec's plan

- `src/contracts`: the pure plan-to-draft function.
- Specs plugin: Run plan, the saved workflow id and plan revision, live task states on
  the Plan tab; remove "Running an approved plan is not part of Specs yet" from the
  capability text.
- Spec assistant rules: allow starting and following the workflow. This changes
  catalogued text, so it needs an eval re-record (billed, needs approval).
- Done when: an approved four-step spec runs from the Specs page to one reviewable
  branch.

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
