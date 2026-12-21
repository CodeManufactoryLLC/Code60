---
id: KB-SUB-003
title: Turns Code60 Starts Itself
domain: subsystems
kind: subsystem
status: active
summary: How schedule runs and incident turns behave today (limits, merging, ordering, what an incident turn can reach); product behaviour, not security policy.
updated: 2026-12-19
code_refs:
  - src/automation/schedules.ts
  - src/automation/scheduler.ts
  - src/application/debugger.ts
  - src/application/host-chat-tools.ts
  - src/contracts/mail-routes.ts
related:
  - KB-SUB-001
  - KB-OPS-001
  - KB-ARCH-009
tags:
  - schedules
  - incidents
  - behaviour
---

# Turns Code60 Starts Itself

This page covers schedule runs and Debugger incidents. These behaviours can change by an ordinary pull request.

The security rules that bound these turns are in [SECURITY.md](../../SECURITY.md): which tools reach which conversations and what a scheduled run is allowed to do (`SEC-1.3.11`), incident tools (`SEC-1.3.8`), and the authority of an incident turn (`SEC-1.3.9`). Until 2026-12-18 the behaviour below was part of those three rules.

## 1. Schedules

- Every timed thing a conversation asks for is one schedule in the scheduler's saved state. A person sees all of them in one list and in the conversation.
- Only the built-in Relay and Custom Assistants set a schedule with a goal. Only Relay names projects whose Factory a schedule watches.
- A change a person made to a schedule is named to the conversation once, before its next message.
- A run is saved as waiting before its owner is told (amended 2026-12-19: delivered through the conversation's mailbox, `KB-ARCH-009`). It starts no turn while the conversation runs one. A run that comes due again before it was sent is merged into the waiting one, not queued.
- A schedule that runs only when something changed is compared in code and sends nothing when nothing changed.
- A run can start a turn after a restart before the person has written. Relay and Custom Assistants run it under a task of its own.
- Runs missed while the backend was stopped are not caught up.

## 2. Incident turns

- Automatic Debugger reports start off on new and upgraded installations. Unrepaired cases go to the person. **Ask Relay** sends one brief for that case without enabling follow-ups. **Automatically send Debugger reports to Relay** opts into automatic briefs for new problems.
- Workflow questions to Relay and Custom Assistants keep their own switch and share the daily turn budget with briefs. Older installations keep the previous shared setting for workflow questions.
- Only the built-in Relay receives incident briefs. Code60 drops a waiting batch if any case no longer qualifies. Incident tools run under the same Maintenance switches and hourly budget as the Supervisor's own repairs.
- Incident turns are limited per incident and per day, yield to human requests, and are never delivered twice. A brief is posted to Relay's mailbox only while Relay can take it, waits there only for Relay's current turn to end, then goes before any other automatic mail; one brief waits per set of cases (amended 2026-12-19: delivered through the conversation's mailbox, `KB-ARCH-009`; it was described as never queued and as yielding to worker updates).
- Code60 refuses an incident turn's tool calls that dispatch or control a worker, change a plan, set a timer, or act on a project or workflow.
- The exception is a `factory_waiting` case: the turn can read that spec's project Factory, the spec and its build's workflow, and answer the question that build waits on with `code60_answer_workflow`, only while the Factory records that the build waits. A brief about a spec carries the spec's stored id and its project's stored id for this.

## 3. Verification

The scheduler tests under `src/automation/` and the Debugger and incident tests under `src/application/` cover this behaviour.
