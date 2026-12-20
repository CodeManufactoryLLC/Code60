---
id: KB-SUB-001
title: Factory Line Behaviour
domain: subsystems
kind: subsystem
status: active
summary: How a spec moves along a project's Factory line today (approval, queue, gates, builds, questions, limits); product behaviour, not security policy.
updated: 2026-12-19
code_refs:
  - src/application/plugins/factory/host.ts
  - src/application/plugins/factory/builds.ts
  - src/application/plugins/factory/line-gates.ts
  - src/application/plugins/factory/tools.ts
  - src/contracts/plugins/factory.ts
  - src/application/plugins/specs/documents.ts
  - src/application/plugins/specs/files.ts
  - src/contracts/spec-workflow.ts
related:
  - KB-SUB-002
  - KB-SUB-003
  - KB-GOV-001
tags:
  - factory
  - specs
  - behaviour
---

# Factory Line Behaviour

This page describes what the Factory line does today. None of it is a security rule. Change it with an ordinary pull request that updates the code, its tests and this page. The security rules that bound the Factory whatever the line does are the seven invariants `SEC-2.4.1` to `SEC-2.4.7` in [SECURITY.md](../../SECURITY.md).

Until 2026-12-18 this behaviour was written into SECURITY.md as `SEC-2.3.2`, `SEC-2.3.3` and `SEC-2.3.10`, and parts of `SEC-2.3.4`, `SEC-2.3.6`, `SEC-2.3.7` and `SEC-2.3.9`. Those identifiers are retired. Every change to the line then needed a security amendment, and work was designed around the rules instead of changing them.

## 1. Approval and the queue

- Each capability has a folder under `.code60_workspace/Capabilities` beside the database, outside the checkout. Open it from **Specs → Files** in Finder, File Explorer or the system file manager. Its files survive worktree cleanup.
- Edit `intent.md` and `requirements.md` in any editor. Code60 reads them when opening the spec and before approval. Approving captures the reviewed text. Design and plan are optional working notes. No Markdown template is required.
- Project chats and active Factory agents can search and edit files across capabilities in their project with `code60_capability_files`. Saving a file sends no message. **Notify Work Owner** sends a separate message. A conflicting edit leaves your draft available to compare with disk.
- With manual queueing, **Approve and queue** approves the intent and requirements and queues that exact change. **Approve only** leaves it Ready. The built-in Relay or a system gate can also act under their existing authority.
- Editing the documents after queueing creates a draft. The queued build, review, repairs and optional Git export use the approved copy. The Work Owner stays available after merge. Activity retains the latest 50 merges with their check results. Merge alone establishes no production outcome.
- Before merge submission, ask the Work Owner to change the active build. It saves the wording and calls `code60_propose_amendment`. Work and delivery wait across restarts. Only a person decides in the capability chat. **Approve and resume** applies the displayed intent and requirements to the same build, worker conversation, worktree and remaining budget. Verification, saved checks and review run again even for unchanged code. **Decline and resume** keeps the original outcome and returns that answer to the waiting worker. If the draft changes, ask for a fresh proposal. Once submission starts, edits are for a later delivery.
- The Debugger's `requeue-spec` repair queues a spec in Needs attention again. It runs while Retry failed work is on, once per stop of that spec, at the revision that was approved, and takes the task from its case.

## 2. Gates and backpressure

- The shared line has seven stages. Draft → Ready → Queued → Active → Review → Merging → Done.
- Active, Review and Done default to system control. The other stages default to human control. Draft always belongs to the person.
- A system gate moves one spec into its stage per period (five minutes by default, at most a day), oldest first, in open projects only, through the same host method as the page's button.
- A person's gate holds the spec until a person presses play. The hold does not stop, fail or time out the build.
- A stage can have backpressure: a limit of specs. While the stage holds that many, the system moves no more in, and the page warns a person before their own play or Pull now passes the limit.
- A spec that passed a gate is not held there again until a new build of it starts.

## 3. Builds and limits

- The Factory starts from the current GitHub base in an isolated worktree. It gives the worker the approved outcome directly. It splits large inputs for the provider without a required staged plan.
- A worker can call `submit_result` and an independent verifier can call `submit_verdict`. Providers can also return structured replies. Changed files can go to verification even if a worker returns prose. Acceptance still requires an independent verdict on the same tree and success of the saved checks run by Code60. See [Factory GitHub Steps](factory-github-steps.md) for the separate merge checks.
- Builds at once is saved per project (1 by default, no fixed maximum). A build counts from its start until its review ends, including while it waits for an answer.
- A Factory build does not start in a repository where another kind of workflow is live. An existing build can resume for repairs alongside another workflow in a separate worktree, within the project’s build limit. Other kinds of workflow are kept to one live workflow per repository.
- Set Agent-minutes per build in Factory settings. Each active worker, verifier, Work Owner, delegated worker and reviewer draws from the same allowance. Two agents working for ten minutes use twenty agent-minutes. Pauses, downtime, human waits and checks outside agent turns cost no agent time. Existing project build and review caps still apply. Leave either count blank to remove that cap.
- Delivery shows time by role and the balance. At zero, work pauses with its worktree intact. Only a person can add one more allowance or stop. Resume, silence, Relay and restart grant nothing.
- A rejected candidate returns to its worker with the finding. Another independent verifier checks each submission. A pause or restart restores the provider session when supported. A missing session or deliberate reassignment keeps the work and budget. A transient restore error waits for recovery.

## 4. Questions and the Work Owner

- A build never asks a person for a permission. A request no saved rule allows is denied (`SEC-2.1.7`).
- The Work Owner follows a capability across deliveries. The ordinary outcome build runs without stage briefings or a stage coordinator.
- A worker or verifier can use `code60_collaborate` to consult the Work Owner or ask a named adviser for independent analysis. It can continue working, read replies later or wait. Different conversations can run in parallel. Each adviser's active time comes from the same build allowance.
- Advisers receive the supplied context and no build tools. Advice neither changes approved intent nor replaces verification. The worker and verifier have separate conversations. Delivery activity records exchanges. Reading a saved request after restart never resends it.
- For optional advice the requesting agent chooses its next step. When a worker or verifier is blocked, its Work Owner receives the question, approved task and build context in the capability chat. It can investigate and send an answer back to the same agent without interrupting the person.
- Only the Work Owner asks the person for a decision. It sends a focused question with a recommendation. Reply in the capability chat and the Work Owner passes the answer to the waiting agent. Delivery shows the recommendation or offers Retry Work Owner if the chat was unavailable. There is no timeout or automatic Relay incident.
- While it waits, the build keeps its stage, shows that it waits, and still counts among the project's builds.
- A workflow that a project chat, Relay or a Custom Assistant started sends its questions to that conversation first, then to the person. A workflow with no owner, such as a scheduled one, keeps its questions in the Inbox.

## 5. Relay

- Relay answers for every project's Factory from an approved spec to Done. Its tools read a line, approve a written spec, and take the page's steps: Add To Factory Queue, Continue, Back to Ready and Pull now.
- Each step names the spec by id and the revision Relay read, and is refused when the spec changed since. The Factory records on the task what Relay did.
- Relay works through each spec's chat first (`code60_list_spec_chats` with each Work Owner's open requests, `code60_send` to `spec:<specId>`, messages of at most 8,000 characters; the Work Owner answers with `code60_reply`) and keeps its own steps as the fallback for a stuck Work Owner.
- Relay can inspect a build and help with operational incidents (`KB-SUB-003`). Worker and verifier questions remain with the Work Owner.

## 6. Going on after a stop

- A stopped step can be taken again from where it stopped: by a person (Continue, or an answer to the workflow's question), by Relay, or by the build's own workflow, which decides so at most three times per step and then asks.
- After a retake the reviewer reads the pushed commit again. The engine asks before extending an exhausted review allowance.
- A repair runs as further tasks of the workflow that built the task, in the same worktree and branch.

## 7. Stop

- Turning the Factory off, closing the project, or moving a task out of Building, In review or Deploying stops its build or repair, withdraws a waiting question, and prevents later sends (`SEC-2.4.5`).
- The Factory sends one change outside Code60 per step, so a person can stop it between a push and a pull request, or between an approval and a merge.

## 8. Verification

`test/factory-rules.test.ts`, `src/application/plugins/factory/host.test.ts`, and the workflow engine tests cover this behaviour. A change here needs those tests updated, not a security amendment.
