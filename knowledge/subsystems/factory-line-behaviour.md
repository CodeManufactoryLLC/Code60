---
id: KB-SUB-001
title: Factory Line Behaviour
domain: subsystems
kind: subsystem
status: active
summary: How a spec moves along a project's Factory line today (approval, queue, gates, builds, questions, limits); product behaviour, not security policy.
updated: 2026-12-18
code_refs:
  - src/application/plugins/factory/host.ts
  - src/application/plugins/factory/builds.ts
  - src/application/plugins/factory/line-gates.ts
  - src/application/plugins/factory/tools.ts
  - src/contracts/plugins/factory.ts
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

- A spec has four steps. One approval covers all four, given by a person in the page or by the built-in Relay.
- A task enters Queued through Add To Factory Queue, pressed by a person, called by Relay, or made by the system where a gate is the system's (section 2).
- The Factory records the approved spec revision. When the spec changes, the task leaves Queued until it is approved and queued again.
- The Debugger's `requeue-spec` repair queues a spec in Needs attention again. It runs while Retry failed work is on, once per stop of that spec, at the revision that was approved, and takes the task from its case.

## 2. Gates and backpressure

- The line has ten stages and one gate for each, shared by every project. A gate says who moves a spec into its stage: a person or the system.
- Gates default to a person, except Building, In review and Done. The gate into Intent stays a person's. A person saves gates in the Factory page.
- A system gate moves one spec into its stage per period (five minutes by default, at most a day), oldest first, in open projects only, through the same host method as the page's button.
- A person's gate holds the spec until a person presses play. The hold does not stop, fail or time out the build.
- A stage can have backpressure: a limit of specs. While the stage holds that many, the system moves no more in, and the page warns a person before their own play or Pull now passes the limit.
- A spec that passed a gate is not held there again until a new build of it starts.

## 3. Builds and limits

- A Factory builds its first queued task as a workflow, in a worktree and on a branch of its own, started from the base branch as GitHub has it at that moment ([Factory GitHub Steps](factory-github-steps.md), `KB-SUB-002`).
- Builds at once is saved per project (1 by default, no fixed maximum). A build counts from its start until its review ends, including while it waits for an answer.
- A Factory build does not start in a repository where another kind of workflow is live. An existing build can resume for repairs alongside another workflow in a separate worktree, within the project’s build limit. Other kinds of workflow are kept to one live workflow per repository.
- A person saves the minutes one build or repair can take, the minutes to wait for checks before and after a merge, the builds of one approved spec, and the reviews of one build.
- Build minutes count running time, not waiting time. At the limit the build's workflow can allow as many minutes again (its coordinator's decision, or once by a fixed rule when no coordinator answers), recorded in the workflow's events. Otherwise the build pauses and asks. The same holds for a task's retries.
- Reaching any other limit moves the task to Needs attention.

## 4. Questions and the Work Owner

- A build never asks a person for a permission. A request no saved rule allows is denied (`SEC-2.1.7`).
- A build's coordinator is its spec's Work Owner: the one project chat that follows the spec from its writing to its merge. Merge conflicts are the exception; the engine's coordinator resolves them in the build's checkout.
- Each decision point is posted to the Work Owner's mailbox and reaches it at its next free turn, with any other mail waiting for it (`KB-ARCH-009`). Its reply comes through `code60_decide_workflow` in that turn. When it does not answer in its turn or within ten minutes, or its answer cannot be read, the workflow's fixed default applies.
- A build waits only at a question the backend asks: retries used up, a limit reached, a provider that cannot be used, a stage check that still fails, or a step after the build that stopped.
- Every spec, workflow and worker records one owner when it is created, taken from the session that creates it and never from a tool argument: `relay`, `assistant:<id>`, `chat:<runId>` or `spec:<specId>`. A record saved before owners existed gets one when it is loaded. A Factory build's owner is its spec's Work Owner.
- A waiting question, and a stop in Needs attention, goes to the owner first and to no one else, delivered once per holder in one run of the backend, framed as data. It moves to the owner's owner (Relay, for a Work Owner) and then to the person only when the one holding it cannot be reached or does not answer within its window: ten minutes for a Work Owner, a project chat or a Custom Assistant, twenty for Relay. One holder at a time, never two, and no Inbox alert before the person holds it.
- The Work Owner answers with `code60_answer_workflow` or asks the person in its chat and passes the answer on. A conversation may answer only when it is the recorded owner or holds the question now; never a permission request.
- While it waits, the build keeps its stage, shows that it waits, and still counts among the project's builds.
- A workflow that a project chat, Relay or a Custom Assistant started sends its questions to that conversation first, then to the person. A workflow with no owner, such as a scheduled one, keeps its questions in the Inbox.

## 5. Relay

- Relay answers for every project's Factory from an approved spec to Done. Its tools read a line, approve a written spec, and take the page's steps: Add To Factory Queue, Continue, Back to Ready and Pull now.
- Each step names the spec by id and the revision Relay read, and is refused when the spec changed since. The Factory records on the task what Relay did.
- Relay works through each spec's chat first (`code60_list_spec_chats` with each Work Owner's open requests, `code60_send` to `spec:<specId>`, messages of at most 8,000 characters; the Work Owner answers with `code60_reply`) and keeps its own steps as the fallback for a stuck Work Owner.
- Relay can answer a build's waiting question, and is woken for one by an incident turn (`KB-SUB-003`). It is the fallback after the Work Owner, never beside it: the Debugger case that briefs Relay about a question or a stop opens only once the Work Owner's step has ended.

## 6. Going on after a stop

- A stopped step can be taken again from where it stopped: by a person (Continue, or an answer to the workflow's question), by Relay, or by the build's own workflow, which decides so at most three times per step and then asks.
- After a retake the reviewer reads the pushed commit again. A task that stopped at its limit of reviews gets as many again.
- A repair runs as further tasks of the workflow that built the task, in the same worktree and branch.

## 7. Stop

- Turning the Factory off, closing the project, or moving a task out of Building, In review or Deploying stops its build or repair, withdraws a waiting question, and prevents later sends (`SEC-2.4.5`).
- The Factory sends one change outside Code60 per step, so a person can stop it between a push and a pull request, or between an approval and a merge.

## 8. Verification

`test/factory-rules.test.ts`, `src/application/plugins/factory/host.test.ts`, and the workflow engine tests cover this behaviour. A change here needs those tests updated, not a security amendment.
