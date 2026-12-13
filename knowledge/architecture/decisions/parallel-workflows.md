---
id: KB-ARCH-017
title: "ADR: Parallel Workflows with a Coordinator Role"
domain: architecture
kind: adr
status: active
summary: The workflow engine runs the tasks of one stage at the same time, one worktree per lane, with an engine-owned coordinator agent; an approved spec plan compiles into such a workflow.
updated: 2026-12-13
code_refs:
  - src/core/workflow-engine.ts
  - src/core/kernel/checkout-locks.ts
  - src/core/kernel/admission.ts
  - src/core/kernel/workspace.ts
  - src/core/orchestrator.ts
  - src/contracts/workflows.ts
  - src/contracts/workflow-roles.ts
  - src/contracts/plugins/specs.ts
  - src/contracts/spec-workflow.ts
  - src/git/index.ts
  - ad-hoc-plans/parallel-workflows-plan.md
related:
  - KB-ARCH-013
  - KB-ARCH-016
tags:
  - adr
  - core
  - workflows
  - specs
  - orchestration
---

# ADR: Parallel Workflows with a Coordinator Role

Status: accepted 2026-12-07. Phases 1 to 6 are implemented. The work is sequenced in [parallel-workflows-plan.md](../../../ad-hoc-plans/parallel-workflows-plan.md).

## 1. Context and motivation

- A spec's Plan step is already a parallel graph: stages, lanes (Lane A to Lane L) and `needs` that point only to earlier stages. The Specs capability says running an approved plan is not part of Specs yet.
- `WorkflowEngine` runs one task at a time. Its run state holds one cursor (`index`, `phase`, one worker, one verifier, one candidate, one question) and all work happens in one checkout.
- The kernel (`KB-ARCH-013`) already gives child run records, a per-checkout writer lock, workspaces, active time, and pause and resume. Its `maxParallel` queue lives only in `orchestrator.ts`, and the `Git` port cannot commit or merge.
- On 2026-12-06 the owner chose the spec's chat as orchestrator, because workflows were sequential. On 2026-12-07 the owner replaced that: the plan runs on the workflow engine, with a coordinating agent as an engine role, so worktrees stay bounded.

## 2. Decision

### 2.1 Staged plans

- A workflow task gains an optional `id`, `stage`, `lane` and `needs`. Tasks in one stage run at the same time; a task may need only tasks from earlier stages.
- A plan without stages is one task per stage, so today's workflows, templates and scheduled workflows run unchanged on the same engine.
- Two tasks in one stage cannot share a lane. Plans with stages require the `worktree` workspace; `direct` stays one task at a time.
- `core` learns nothing about specs. It knows only stages, lanes and needs.
- A person can also set them by hand: Run tasks in stages on the wizard's Tasks page.
- A template task holds them too; the copies of a repeating task can share one stage.

### 2.2 Per-task state

- The single cursor becomes one slot per task: phase, sessions, child runs, candidate, feedback, repair count, format errors and question.
- A scheduler loop in the engine starts the ready slots of the current stage, waits at the stage barrier, then moves to the next stage. Each slot runs today's worker and verifier loop.
- Repairs and retries are counted per task. The workflow budget stays on active time, which runs while any turn of the workflow runs.

### 2.3 Lane worktrees

- The workflow has one integration worktree and branch. Each lane has one worktree and branch, created from the integration tip when the lane first runs and reused across stages.
- At a stage barrier each live lane is brought up to the integration tip before its next task starts.
- Only the engine creates and removes worktrees. A lane worktree is removed when the lane's last task has merged. When the workflow ends early, lanes whose work is all merged are removed and a lane with a task in progress is kept, because it holds unmerged work.
- This needs an exception to core's rule against commits, merges and worktree removal. The owner approved it on 2026-12-07 for a workflow's own `code60/workflow-*` branches and worktrees only; `src/core/AGENTS.md` and `src/git/AGENTS.md` record it.
- The workflow holds one writer lock (K6) over its checkout and its lanes folder while it runs. The person reviews only the integration branch.

### 2.4 Merge on accept

- When the verifier accepts a task, the engine commits the lane worktree and merges it into the integration branch under that checkout's writer lock, one merge at a time.
- A merge conflict is not a failure. It goes to the coordinator (2.6); the default is a repair for that task: the engine leaves the integration branch as it was, merges the accepted work into the lane so the conflict markers sit there, and the worker resolves them and resubmits to the verifier.
- The `Git` port gains `commitWorktree`, `mergeBranch` and `abortMerge`. Each acts only where the named `code60/*` branch is checked out, and commits without hooks or signing, as the repository's author when it has one.

### 2.5 Admission

- The `maxParallel` queue moves into the kernel (K6) as `createAdmission`. Chats keep one queue per dispatch, as before. Each workflow has its own queue: 4 by default, and a person may set 1 to 4.
- Verifier and coordinator turns count against the same limit.

### 2.6 Coordinator role

- A third child-run role beside worker and verifier: one session per workflow, in the integration checkout, answering in structured JSON. This ADR calls it the coordinator, because Supervisor already names the incident owner.
- The engine wakes it at five fixed decision points (`KB-ARCH-013` section 2.7). Each has a deadline and a safe default:

| Decision point | Coordinator action | Default on failure or timeout |
| --- | --- | --- |
| Stage start | Brief each worker on earlier changes and files to leave alone | The plain task is sent |
| Worker question | Answer from the plan, or pass it to the person | Pass it to the person; unattended, the agent decides |
| Merge conflict | Resolve in the integration checkout, or return it to the lane | Return it to the lane as a repair |
| Stage barrier | Run the stage's checks on the merged tree; name the task to repair | The workflow waits for the person; unattended, it fails |
| Task out of repairs | Propose a plan revision | The workflow waits for the person |

- The coordinator cannot create or remove worktrees, accept a task, answer a permission ask (K3 only), or approve a plan revision. A conflict it resolves is checked by the task's verifier before the task is accepted. Any other change it makes in the integration checkout is committed there and recorded.
- The engine runs correctly with the coordinator absent or failing, because every decision point has a default. A person may turn it off.
- The worker uses the workflow's provider. A person may give the verifier and the coordinator each another provider; all must be ready before the start.

### 2.7 Records, snapshot and controls

- Each child run records its task id, role and worktree. Workflow events carry a task id. The `workflow` field of the parent record holds the slots; records saved with the single cursor still load as a one-lane workflow.
- The snapshot's task rows gain `id`, `stage`, `lane` and `needs`. `decision` becomes a list; `answer` already names a question id. `message` gains an optional task target and otherwise reaches every running task.
- Pause, resume and cancel apply to every slot. The workflow is `paused` when every slot has stopped. It is `needs_input` only when a task waits for an answer and no other task can run.
- If a task runs out of repairs, the other tasks of its stage finish and merge, the next stage does not start, and the workflow waits for recover or revise.

### 2.8 Running a spec's plan

- The Specs plugin (`KB-ARCH-016`) adds Run Manually (first named Run plan), enabled when all four steps are approved and none is outdated. Since 2026-12-12 it sits beside Add To Factory Queue (`KB-ARCH-019`), and the spec's task shows Running until the workflow ends.
- A pure function in `contracts` turns the plan into a workflow draft. A task's instructions come from its details, the text of its requirements and the design sections that name them. Its `verify` text is derived from those EARS requirements; the plan step gains no new fields.
- The draft goes through the existing workflow review and approval. The spec saves the workflow id and the spec revision at that time, and the Plan tab shows live task states.
- A person starts the run with Run Manually on the Plan tab. The spec's chat points to it and does not dispatch workers; it has no workflow tools.

## 3. Tradeoffs

### 3.1 Pros

- One engine for sequential and parallel work, with the kernel's records, locks, pause and permission rules.
- Worktrees are bounded by lanes and by `maxParallel`, and removed by code, not by an agent.
- The person answers one filtered stream of questions and reviews one branch.

### 3.2 Cons

- A large change to `workflow-engine.ts` and its saved state, with migration risk.
- More agent turns: the coordinator adds cost, and merge conflicts add repairs.
- Deriving `verify` from requirements is less precise than criteria written per task.
- Merge on accept can leave the integration branch holding part of a failed stage.
- New model-facing text (coordinator, conflict repair) needs catalog entries and eval records (`KB-GOV-005`).

## 4. Verification and code boundaries

- Engine tests use fake agents, git and clock (`TEST-1.5` to `TEST-1.7`): stage barriers, `needs`, the shared limit, per-task repairs, several open questions, pause and cancel across slots, and restart in mid-stage.
- Worktree tests prove that every lane worktree is removed on completion, failure, cancel and restart, and that at most one worktree exists per lane.
- Merge tests cover a clean merge, a conflict returned as a repair, and a conflict the coordinator resolves and a verifier then checks.
- Coordinator tests prove each default applies on timeout, invalid JSON and a failed start, and that it cannot accept a task or answer a permission ask.
- Migration tests load single-cursor workflow records as one-lane workflows.
- `test/boundaries.test.ts` keeps the kernel's import rule; the plan compiler stays in `contracts` and the Specs plugin.
- Phases that change module boundaries update the Structurizr model and the C4 pages (`CON-3.1.2`).
