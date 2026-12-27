---
id: KB-SUB-003
title: Turns Code60 Starts Itself
domain: subsystems
kind: subsystem
status: active
summary: How schedule runs, campaign updates and incident turns behave today (limits, merging, ordering, what an incident turn can reach); product behaviour, not security policy.
updated: 2026-12-22
code_refs:
  - src/automation/schedules.ts
  - src/automation/scheduler.ts
  - src/application/debugger.ts
  - src/application/host-chat-tools.ts
  - src/contracts/mail-routes.ts
related:
  - KB-SUB-004
  - KB-OPS-001
  - KB-ARCH-009
tags:
  - schedules
  - incidents
  - behaviour
---

# Turns Code60 Starts Itself

This page covers schedule runs, campaign updates and Debugger incidents. These behaviours can change by an ordinary pull request.

## 1. Schedules

- Every timed thing a conversation asks for is one schedule in the scheduler's saved state. A person sees all of them in one list and in the conversation.
- Only the built-in Relay and Custom Assistants set a schedule with a goal.
- A change a person made to a schedule is named to the conversation once, before its next message.
- A run is saved as waiting before its owner is told, and it is delivered through the conversation's mailbox (`KB-ARCH-009`). It starts no turn while the conversation runs one. A run that comes due again before it was sent is merged into the waiting one, not queued.
- A chat's waiting run message goes only while it carries exactly the runs the scheduler has waiting, with their merge counts; otherwise it is withdrawn and the runs still due are posted again as one message. A paused or ended schedule's run never goes, across a restart too. A message an earlier Code60 posted waits until the scheduler can answer, which it must do within 2 seconds per try.
- A schedule set to run only if something changed skips a run while one of the conversation's workers is still in a turn and none has ended a turn since the last run. A skipped run starts no model turn. For an assistant in a campaign Code60 looks at more than its workers (`KB-SUB-007`).
- A run can start a turn after a restart before the person has written. Relay and Custom Assistants run it under a task of its own.
- Repeating runs missed while the backend was stopped are not caught up. A missed single run is sent once.
- A run the person started with **Run now** says so; every other run says it came due.

## 2. Campaign updates

- A finished independent review is posted to the campaign's Work Owner, as data, at its next free turn (`KB-SUB-005`). So are new inbox files and events on its pull requests (`KB-SUB-006`).
- At a campaign's daily limit no automatic turn starts until local midnight or until the person raises the limit. The mail waits (`KB-SUB-004`).

## 3. Incident turns

- Automatic Debugger reports start off on new and upgraded installations. Unrepaired cases go to the person. **Ask Relay** sends one brief for that case without enabling follow-ups, and the brief says the person asked. **Automatically send Debugger reports to Relay** opts into automatic briefs for new problems.
- Only the built-in Relay receives incident briefs. Code60 drops a waiting batch if any case no longer qualifies. Incident tools run under the same Maintenance switches and hourly budget as the Supervisor's own repairs.
- Incident turns are limited per case (2 briefs) and per day (12), yield to human requests, and are never delivered twice. A brief is posted to Relay's mailbox only while Relay can take it, waits there only for Relay's current turn to end, then goes before any other automatic mail. One brief waits per set of cases.
- An incident turn has the incident tools and may read Relay's own context. Code60 refuses every other call, such as one that dispatches or controls a worker, sends a message, sets a timer, changes memory or acts on a project.

## 4. Verification

The scheduler tests under `src/automation/` and the Debugger and incident tests under `src/application/` cover this behaviour.
