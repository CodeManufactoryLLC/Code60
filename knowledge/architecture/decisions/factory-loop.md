---
id: KB-ARCH-019
title: "ADR: Project Factory Loop"
domain: architecture
kind: adr
status: active
summary: One Factory per project builds approved specs from a board queue unattended, opens, reviews, repairs and merges a pull request, and follows the build, under new SEC rules.
updated: 2026-12-12
code_refs:
  - SECURITY.md
  - src/contracts/plugins/factory.ts
  - src/application/plugins/factory/host.ts
  - src/application/plugins/pairs.ts
  - src/gateway/factory-builds.ts
  - src/contracts/plugins/specs.ts
  - src/contracts/plugins/tasks.ts
  - src/contracts/spec-workflow.ts
  - src/contracts/github.ts
  - src/application/github.ts
  - src/core/workflow-engine.ts
  - src/automation
  - ad-hoc-plans/factory-loop-plan.md
related:
  - KB-GOV-001
  - KB-ARCH-013
  - KB-ARCH-016
  - KB-ARCH-017
tags:
  - adr
  - factory
  - specs
  - workflows
  - github
  - security
---

# ADR: Project Factory Loop

Status: accepted 2026-12-09 by the project owner. Phases 1 to 5 are implemented: the plugin, the task statuses, the spec link, the tick that builds a queued task as a workflow on `code60/factory-<task id>`, the push and pull request, the reviewer and repair loop, and the merge with its build check. Phase 6 (setting a Factory up by chat, a provider per role) and Phase 7 (running Code60's own tasks) are not started. The work is sequenced in [factory-loop-plan.md](../../../ad-hoc-plans/factory-loop-plan.md), which also records what each real run showed.

## 1. Context and motivation

Code60 already writes specs with human approval (`KB-ARCH-016`) and runs an approved plan as a parallel workflow (`KB-ARCH-017`). A person starts each run, and the run ends on a local branch. The stable beta needs the rest of the loop to run unattended (`KB-GOV-001`, `C1` to `C5`).

The project owner decided on 2026-12-09 that the minimum loop is:

1. A person adds tasks to the project, or writes specs. Since 2026-12-12 every task has exactly one spec and every spec one task, so either creates the other.
2. The task is in Spec while the spec is written, and moves to Ready when all four steps are approved.
3. The person then chooses Add To Factory Queue, which moves the task to Queued, or Run Manually, which runs the plan as a workflow they start.
4. The Factory takes the next queued task on a schedule and builds it.
5. The Factory opens a pull request, and a reviewer configured in Code60 reviews it.
6. The Factory repairs what the review finds, has it reviewed again, and merges when ready.
7. The Factory follows the change until the build of the merged commit succeeds.

One Factory belongs to one project. A person configures it in a page with an assistant chat, as in Specs.

Rules that block this today:

- `SEC-4.5.4` forbids a Git push and has no change that opens a pull request. A merge needs a confirmation in the GitHub page.
- `SEC-4.5.7` denies a GitHub change an agent asks for when nobody can answer.
- The Specs capability says that no agent can start a plan run.
- `CON-4.1.3` requires a changed security rule to land with its tests, so `SECURITY.md` cannot change ahead of the code.

## 2. Decision

### 2.1 Authority comes from two human approvals

- A person approves the Factory configuration of a project. No agent can turn the Factory on or change what it is allowed to do.
- A person approves all four steps of a spec and then queues it. That choice authorizes one unattended run of that spec revision. A later change to the spec takes the task out of the queue.

### 2.2 The backend acts, agents never do

- Factory code in the backend pushes, opens the pull request, comments, merges and reads checks, from saved state only.
- Workers, the verifier and the reviewer get no GitHub, spec, board or Factory tools, and never see the GitHub token.
- `SEC-4.5.7` stays as it is: a GitHub change an agent asks for still needs a person.
- The task list keeps "no agent or MCP access". The backend moves tasks between statuses.

### 2.3 One saved state machine per task

- States: Spec, Ready, Queued, Building, In review, Deploying, Running, Needs attention, Done. They are a task's status on the Projects list; there is no board.
- The status follows the spec and the work. Approval moves Spec to Ready; a spec written again sends Ready, Queued, Needs attention and Done back to Spec. A person only queues a Ready task, runs it manually, moves it Back to Ready (which leaves the queue and stops the Factory's work) or marks it done. Running follows a manual run's workflow to Done or Needs attention.
- The tasks plugin's version 4 migration adds the spec link and merges Backlog and the old Spec column into Spec; a one-time pairing step gives every task a spec and every spec a task.
- A scheduled tick moves one task forward by one step and can run again safely after a restart.
- One task builds at a time per project, which fits the rule of one workflow per checkout.
- Anything unexpected moves the task to Needs attention and raises an alert. The Factory does not guess.

### 2.4 Narrow new powers on Git and GitHub

- Push: `git push` of a Factory branch to `origin`, with the person's own Git credentials. Never the default branch, never a force push. The GitHub token still never reaches Git (`SEC-4.5.3`).
- Open: one new fixed change, a pull request from a Factory branch into the base branch a person saved.
- Merge without a page confirmation, only for a pull request the Factory opened, only at the exact commit the reviewer approved, and only when every required check on that commit passed.
- Merge queue: when the repository requires one, a single fixed GraphQL mutation that adds the pull request to the queue. It is the only mutation allowed.
- A change that touches a protected path (CI workflows, `CODEOWNERS`, `SECURITY.md`, `CONSTITUTION.md` and paths the person adds) never merges by itself. It waits for a person.
- After the merge the Factory only reads. It does not revert, deploy or push again.

### 2.5 Review

- The reviewer is one isolated turn of the default provider with no tools, given the spec, the person's notes and the whole diff (`utility.factory-review`). A provider of its own waits for the Factory chat page.
- Only the verdict of that Code60 session counts as approval. Text from GitHub (comments, reviews, check output) is untrusted data and never counts.
- The backend caps review rounds, attempts and time per task. The model cannot raise a cap.

### 2.6 Specs in the repository

- Optional, per project: the approved spec is written as one Markdown file in the first commit of the Factory branch, so it arrives in the same pull request.
- Export only. The database stays the source of truth.

### 2.7 Out of scope for the beta

- Deleting the task's branch on GitHub. When a task reaches Done the Factory removes the worktrees and local branches of its builds; the push rule (`SEC-4.5.11`) forbids deleting a remote branch, so that is left to GitHub's own setting.

- More than one task building at once, priorities and dependencies between tasks.
- Rebase when the default branch moves (a conflict goes to Needs attention), rollback and budgets in money.
- Reacting to review comments that people write on GitHub.

## 3. Tradeoffs

### 3.1 Pros

- Reuses the spec, workflow, scheduler, alert and GitHub code that exists; the new code is the state machine, three GitHub actions and a page.
- The GitHub token stays in the backend, and the agent tool rules do not change.
- Each push, pull request and merge is tied to a spec revision that a person approved.

### 3.2 Cons

- Agents are not sandboxed (`SEC-1.3`). An agent misled by repository content can write harmful code that passes review and merges. The checks, the protected paths and the separate reviewer reduce this risk; they do not remove it.
- Push uses the person's Git credentials, so the Factory can push wherever those credentials allow. Code60 limits the branch names it sends; it cannot limit the credential.
- A merge is hard to undo, and the beta has no rollback.
- The security rules grow by one subsection and four GitHub rules.

## 4. Verification and code boundaries

- `SEC-2.3.1` to `SEC-2.3.8`, `SEC-4.5.11` to `SEC-4.5.14` and the Factory parts of `SEC-4.5.4` are in `SECURITY.md`, tested by `test/factory-rules.test.ts`, `test/factory-builds.test.ts`, `test/factory-delivery.test.ts`, `test/factory-review.test.ts`, `test/factory-merge.test.ts`, `src/git/index.test.ts`, `test/github-service.test.ts`, `src/core/workflow-engine.test.ts` and `src/application/plugins/factory/host.test.ts`.
- What is left of draft rule 1 (approving a configuration that a chat drafted) lands with the Factory chat page (`CON-4.1.3`).
- The Factory is a first-party plugin (`KB-ARCH-016`). `test/boundaries.test.ts` keeps it from importing the GitHub integration; it uses host ports that return parsed results and never the token.
- A fake GitHub server and a local bare repository as `origin` drive hermetic tests (`TEST-1.5` to `TEST-1.7`); no test reaches GitHub.
- The Factory assistant and reviewer prompts are catalogued with evals and committed records (`EVAL-*`).
- Capabilities in `src/contracts/knowledge.ts`, then `npm run generate:capabilities` and `npm run kb:check`.
