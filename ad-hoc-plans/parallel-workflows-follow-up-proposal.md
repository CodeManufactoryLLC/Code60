# Parallel workflows follow-up proposal

Status: Part A is implemented, with the recommended defaults of decisions 1, 2, 3 and 6 in
section 8, and with the fixes of section 7. Part B is implemented, with the recommended
default of decision 5. Part C is implemented, with the recommended default of decision 4;
section 3.3 says how its copies are placed.

It builds on `KB-ARCH-017`
([parallel-workflows.md](../knowledge/architecture/decisions/parallel-workflows.md)) and
its plan ([parallel-workflows-plan.md](parallel-workflows-plan.md)), merged in
[CodeManufactoryLLC/Code60#574](https://github.com/CodeManufactoryLLC/Code60/pull/574).
It changes none of their decisions and no `SEC-*`, `UX-*` or `TEST-*` stipulation.

## 1. Goal

Parallel workflows now run, but only a spec's Run plan can make one, and every agent in
a workflow comes from one provider. This proposal closes three gaps:

1. **A different agent for each role.** One provider implements, another verifies.
2. **Stages written by hand.** A person can place tasks in stages and lanes in the New
   workflow wizard, and the drafting assistant keeps them.
3. **Repeating template tasks at the same time.** The copies of a task that repeats for a
   list can run together.

## 2. What is missing today

Findings from the code on `main` at `e6333bc5`:

| # | Finding | Evidence |
| --- | --- | --- |
| 1 | The worker, the verifier and the coordinator of a workflow all use one provider, so a task is checked by the same provider that wrote it. | `ensureSession` resolves `r.plan.provider` for every role in `src/core/workflow-engine.ts` |
| 2 | The wizard cannot write a stage, a lane or a need. Stages reach a workflow only from a spec. | `src/renderer/workflow-task-editor.tsx` has no such field; `specPlanWorkflow` in `src/contracts/spec-workflow.ts` |
| 3 | The drafting assistant drops stages. Its request carries tasks without placement and its prompt asks for name, instructions, verification and checks only. | `draft` in `workflowRequestSchema`; `utility.workflow-draft`; the known limit in the Phase 6 notes of the plan |
| 4 | A template task cannot hold a stage or a lane, and its copies run in order. | `templateTaskSchema` and `repeat` in `src/contracts/workflow-templates.ts` |
| 5 | The number of tasks at once is fixed at 4 for every workflow. No person and no caller can change it. | `maxParallel` in `WorkflowEngineOptions`; `src/application/workflows.ts` does not pass it |
| 6 | Every workflow with stages gets a coordinator. A person cannot run one without it, though the engine can. | `coordinator: true` in `src/application/workflows.ts`; `KB-ARCH-017` section 2.6 |

## 3. Proposal

### 3.1 Part A: agents per role

- A workflow gains an optional `agents` field with a provider for the `verifier` and for
  the `coordinator`. Absent, each uses the workflow's `provider`, as today. The worker
  always uses `provider`.
- Start checks that every named provider is ready before any state is created, as it
  does for the one provider now. A provider that is not ready refuses the start.
- Each child run record already names its agent; it now names the provider of its role.
- The Advanced settings of the Start page gain "Verifier", "Coordinator" (a provider, or
  "Off" for a workflow with stages) and "Tasks at once" (1 to 4, default 4).
- Templates and scheduled workflow jobs carry the same three settings.
- No prompt text changes, so Part A needs no eval record.

### 3.2 Part B: stages written by hand

- The Tasks page gains a switch, "Run tasks in stages". Off, the page is today's ordered
  list. On, each task shows a stage, a lane (Lane A to Lane L, as in a spec) and the
  earlier tasks it needs. Task IDs are made for the person.
- The page shows the problems `workflowStageProblems` already finds, in plain words, next
  to the task that causes each one.
- Editing a copy of a past workflow keeps its stages.
- The `draft` request carries placement, so the assistant sees the stages. Its prompt is
  told to keep them and to place new tasks only when the person asks for parallel work.
- The Start page says what a workflow with stages does: how many tasks run at once, that
  each lane works in its own copy of the project, and whether a coordinator takes part.
- A design canvas comes before the first UI change, and every change follows
  `KB-GOV-003`: Carbon, one page scroll, plain words.

### 3.3 Part C: repeating template tasks at the same time

- A template task may hold a stage, a lane and needs, like a workflow task.
- A repeating task gains a choice: "one after another" (today, the default) or "at the
  same time". At the same time, its copies share one stage and each gets its own lane.
- A stage holds at most 12 copies. More copies fill the next stages, 12 at a time, and
  later stages move down (section 8, decision 4).
- Filling in a template runs `workflowStageProblems` on the result, so a template can
  never start a workflow the engine would refuse.
- A scheduled job keeps the filled-in tasks with their placement, as it keeps tasks today.

As built:

- A template without stages that has a task repeating at the same time is filled in as a
  workflow with stages: one stage for each other task, in list order.
- In a template with stages, copies that run one after another take one stage each, and
  later stages move down.
- A copy's ID is the task's ID and its number (`T2-1`, `T2-2`). A task that needs a
  repeating task needs every copy of it.
- A filled-in template is refused, with the list named, when it would hold more than 12
  stages or when a task would need more than 20 tasks.

## 4. What this proposal leaves out

- A different agent for one task, and a model chosen per role. Workflows cannot choose a
  model at all today.
- One limit shared by every workflow and chat. `KB-ARCH-017` section 2.5 kept them apart.
- Any change to what the coordinator may do.

## 5. Phases

Each part is its own pull request and must pass `npm run check:pr`.

| Part | Content | Depends on | Prompt change |
| --- | --- | --- | --- |
| A | `agents` and "Tasks at once" in contracts, engine and application; Advanced settings | none | No |
| B | Stage fields in the wizard; placement in the `draft` request; drafting prompt | none | `utility.workflow-draft` |
| C | Placement and the repeat choice in templates and the template form | B | No |

## 6. Verification

- Engine tests use fake agents and a fake clock (`TEST-1.5` to `TEST-1.7`): each role's
  session starts on its own provider; a verifier provider that is not ready refuses the
  start and leaves no record; a restart in mid-stage reopens each role on the right
  provider; a record saved without `agents` runs as before; "Tasks at once" of 1 runs a
  stage one task at a time.
- A test proves a workflow with stages and the coordinator off completes on the
  defaults of `KB-ARCH-017` section 2.6.
- Contract tests prove every filled-in template either passes `workflowStageProblems` or
  is refused with an issue that names the parameter to correct.
- Renderer tests cover the stage switch, each stage problem and a copied staged workflow.
- Part B changes a catalogued prompt, so it needs a new eval record (`CON-9.1.2`).
  Recording it is a billed live run and needs the owner's approval.
- Each part updates `src/contracts/knowledge.ts`, then runs
  `npm run generate:capabilities && npm run kb:check`.

## 7. Small fixes to fold in

These were left out of date by #571 and #574. Part A can carry them.

- `KB-ARCH-017` says `status: draft` and "proposed", though its six phases are merged.
- `parallel-workflows-plan.md` says Phases 1 to 6 are "not yet merged".
- The Workflows capability text still says "local SQLite state and private Git
  snapshots". Workflows are on run records and merge commits on their own branches.
- `KB-REF-016` still describes a workflow as sequential tasks only.
- `git-native-integration-plan.md` plans to use `KB-ARCH-017` for its own ADR. That
  number is taken.

## 8. Open decisions

| # | Decision | Recommended default |
| --- | --- | --- |
| 1 | Which provider verifies when nobody chooses? | The workflow's provider, as today; the Start page suggests a different one when two are ready |
| 2 | May a person turn the coordinator off? | Yes, in Advanced settings; it is on by default |
| 3 | May a person set "Tasks at once"? | Yes, 1 to 4 per workflow, default 4 |
| 4 | A repeat with more than 12 copies at the same time | Fill following stages, 12 at a time |
| 5 | May the drafting assistant place tasks in stages without being asked? | No; it keeps stages and adds them only on request |
| 6 | Should Part A also allow a different agent for one task? | Not now |
