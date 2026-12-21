---
id: KB-SUB-001
title: Factory Line Behaviour
domain: subsystems
kind: subsystem
status: active
summary: How a spec moves along a project's Factory line today (approval, queue, gates, builds, questions, limits); product behaviour, not security policy.
updated: 2026-12-21
code_refs:
  - src/application/plugins/factory/host.ts
  - src/application/plugins/factory/builds.ts
  - src/application/plugins/factory/line-gates.ts
  - src/application/plugins/factory/tools.ts
  - src/contracts/plugins/factory.ts
  - src/core/workflow-engine.ts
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

The Factory follows [SECURITY.md](../../SECURITY.md) rules `SEC-2.4.1` to `SEC-2.4.7`. Update line behaviour, tests and this page together in an ordinary pull request.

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

- The worker gets the approved outcome in an isolated worktree at the current GitHub base. Large inputs are split to fit the provider without a staged plan.
- Workers use `submit_result`, independent verifiers use `submit_verdict`, and both can return structured replies. Changed files alone can trigger verification. Acceptance requires a verdict on the same tree and passing saved checks. [Merge checks](factory-github-steps.md) remain separate.
- Builds at once is saved per project (1 by default, no fixed maximum). A build counts from its start until its review ends, including while it waits for an answer.
- One non-Factory workflow may run per repository. It prevents new Factory builds but allows repairs in separate worktrees within the project limit.
- All roles share the Factory agent-minute allowance. Two agents working ten minutes use twenty agent-minutes. Pauses, downtime, human waits and checks outside agent turns cost no agent time. Existing project build and review caps still apply. Leave either count blank to remove that cap.
- Delivery shows time by role and the balance. At zero, work pauses with its worktree intact. Only a person can add one more allowance or stop. Resume, silence, Relay and restart grant nothing.
- Projects → Settings → Factory → Review applies to new builds. Turn off **New verifier per round** to reuse a verifier within each task.
- **Enforce max rounds** pauses before further repairs after the chosen number of rounds per task (initially 3). The Work Owner panel and Delivery list unresolved issues by priority. Choose another batch or stop. This grants no agent time or pull request reviews.
- **Until resolved** requires repairs at or above Critical, High (initial selection), Medium or Low. The Work Owner cannot waive these findings. Checks and the round cap still apply.
- **Monotonic Scope** limits blocking findings to defects introduced since task start or the previous submission. The verifier compares both snapshots directly with Git. Older and uncertain findings stay in the report. Required checks still apply.
- The round cap, severity threshold and Monotonic Scope default off. Normally medium and low pass. For high, critical or unrated rejections, the Work Owner requests repair or accepts risk with a recorded reason. No answer means repair.
- The worker gets the Owner's reason separately from review evidence and chooses how to investigate. The verifier can check earlier failures. Pause and restart restore supported sessions. Missing sessions keep work and budget. Transient errors wait for recovery.

## 4. Questions and the Work Owner

- A build never asks a person for a permission. A request no saved rule allows is denied (`SEC-2.1.7`).
- The Work Owner follows a capability across deliveries. The ordinary outcome build runs without stage briefings or a stage coordinator.
- Through `code60_collaborate`, workers and verifiers can exchange notes, consult their Work Owner and ask private advisers. Advisers share the budget and receive only the supplied context. Activity records messages. Restoring a conversation never resends a request.
- Work Owners can post advice to their own build with `code60_steer_workflow` and contact Relay or another project Work Owner with `code60_send`. Agents can read advice during a turn. It also appears at submission and on subsequent turns. Advice grants no authority and forces no repair.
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
