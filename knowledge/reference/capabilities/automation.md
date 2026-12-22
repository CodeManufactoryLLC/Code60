---
id: KB-REF-004
title: "Capabilities: Schedules, Background Jobs, Debugger and Working State"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Schedules, Background Jobs, the Debugger's Problems cases and Working State. Heartbeat is in KB-REF-007; Workflows in KB-REF-023.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - automation
  - schedules
  - debugger
  - working-state
  - goals
  - reference
---

# Capabilities: Schedules, Background Jobs, Debugger and Working State

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Schedules

- ID: `schedules`
- Status: shipped
- Purpose: One system for everything timed a conversation asks for: Relay, a Custom Assistant or a project chat can set a one-time reminder, a recurring duty whose every run has its own done-when, or a goal it sees through over days or weeks. When a run comes due Code60 sends the conversation one message with the schedule's name and brief through the conversation's mailbox, at its next free turn.
- Access: Relay, Custom Assistant and project chat agents → code60_set_schedule, code60_list_schedules, code60_report_run and code60_end_schedule; chat header → Timers → a timer’s options → Pause, Resume or End; System → Schedules
- Prerequisite: runtime
- Agent access: existing-tools
- Confirmation: No confirmation in the chat: a run only sends the conversation a message, and its turn runs under the conversation's usual permissions (SEC-1.3.11). End on System → Schedules asks first.
- Limits: Every orchestrator (Relay, Custom Assistants and project chats), never workers, workflows or background jobs; a turn an incident brief started may only list them. At most 10 schedules per conversation, 3 of them with a goal, and 1,000 in all. A single run is 10 seconds to 7 days away; a repeating one runs every 1 minute to 7 days (15 minutes or more with a goal), or daily or weekly at a local time, and stops after its number of runs (at most 1,000) or when it is ended. Only Relay and Custom Assistants set goals, and only Relay watches a project's Factory. With only if changed, Code60 compares in code, before each run, the Factory lines of the named projects and the conversation's ended worker turns; when nothing changed Relay's run is skipped with no model turn, however long that lasts. A Custom Assistant's or project chat's run is skipped only while one of its workers is in a turn; otherwise it is sent, because Code60 could not see a change. A run that comes due again before it was sent is merged into it, never queued. A conversation can record the outcome during its scheduled turn. A project chat stops retrying an escalated update until a new run comes due. Schedules are saved with the scheduler's state and resume after a restart; a run missed while Code60 was stopped is not caught up (a missed single run is sent once), and a run that waited is sent after the restart. A Custom Assistant that is not open is opened in the background for its run. Stop or Cancel holds runs, across restarts too, until the person writes again. Undo of a request ends the schedules it set; archiving an assistant ends its schedules. The chat header shows a timer count. Timers shows the countdown, recurrence and name for each schedule. System → Schedules lists the next run, last outcome and skipped quiet runs; one the person pauses, resumes or ends is named in a notice before the conversation's next message.
- Pages: `schedules`
- Settings sections: none
- Tools: `code60_set_schedule`, `code60_list_schedules`, `code60_report_run`, `code60_end_schedule`

## Background Jobs

- ID: `automations`
- Status: shipped
- Purpose: Background jobs run recurring single-prompt and workflow jobs on their own, outside any conversation. A person can no longer create or edit one; jobs saved earlier keep running, and System → Schedules lists them with Run Now, Pause, Resume and End.
- Access: System → Schedules → Background Jobs; the old Scheduled Jobs link and command open Schedules.
- Prerequisite: none
- Agent access: human-only
- Confirmation: End asks for confirmation: Cancel active work first. Saved run evidence and worktrees are kept.
- Limits: Jobs keep their schedule and run in the backend, with the same lanes (1 single-prompt job and 2 workflow jobs at a time), per-repository exclusivity and deny-by-default prompt tools; their workflows show on the Workflow tab of a spec only when they build one. Closing the browser leaves scheduled work running; stopping the backend stops it.
- Pages: `automations`
- Settings sections: none
- Tools: none

## Debugger

- ID: `debugger`
- Status: shipped
- Purpose: The Problems table shows what each check detected, who has the case, its outcome, the next step and the repair and Relay history. Filter by status or expand a case for its fix, runbook and timeline. Diagnose everything runs passive Health Check probes. Code60 tries enabled local repairs and leaves unrepaired cases with you by default. Choose Ask Relay on an eligible case to send one report, Check again to repeat a probe, or Repair now for an available repair. Cases come from Health Check, Maintenance, failed jobs, workflows, agent runs and Factory specs. A spec in Needs attention or waiting on a build question gets one case after its Work Owner's step ends. A waiting case has no repair. It settles when answered, moved Back to Ready, removed from the line or deleted, or when the Factory is turned off or the project closed or forgotten. A stopped build keeps the case as Needs attention with the new fix and repair.
- Access: System → Debugger
- Prerequisite: none
- Agent access: existing-tools
- Confirmation: Repairs never lose work or replay uncertain work; closing a case only records that a person resolved it.
- Limits: Needs no database. Stores at most 100 open and 100 resolved cases in $XDG_STATE_HOME/code60/debugger/state.json (up to 512 KiB). Each repair runs one Maintenance action (run reconciliation, stuck run recovery, Relay and sidecar recovery, low disk guard, stale temp cleanup or clean worktree removal) under the Maintenance policy, at most 3 times per case per hour with a 2 then 10 minute backoff, one at a time. With Retry failed work on (off by default), Relay may rerun a failed scheduled job, queue a stopped Factory spec again, or install a connected provider whose executable is missing (only the release pinned in Code60, never a sign-in), once per failure. Automatically send Debugger reports to Relay starts off, including on upgrade. Turning it on allows up to 2 briefs per case (20 minutes each). Send workflow questions to Relay and Custom Assistants is separate and keeps its previous setting. Both share a limit of 12 turns a day. A brief starts a turn only when Relay is idle, connected and not stopped. A case waits 20 minutes for an unreachable Relay or 2 hours for a busy one. Sign-ins go to a person. A brief about a spec also carries its stored spec and project ids. A turn a brief starts gets no worker, plan, schedule or project authority, refused by Code60 itself; the one exception is a factory_waiting case, where it may read that project's Factory, the spec and its build's workflow, and answer the question that build waits on with code60_answer_workflow while it still waits, and no other workflow. Only the built-in Relay has the six code60_incident tools (list, get, probe, repair, ask, close), which run only the catalog repair for a case under the same switches and budget. Diagnose everything never calls a provider.
- Pages: `debugger`
- Settings sections: none
- Tools: `code60_incident_list`, `code60_incident_get`, `code60_incident_probe`, `code60_incident_repair`, `code60_incident_ask`, `code60_incident_close`

## Working State

- ID: `working-state`
- Status: shipped
- Purpose: Relay, a Custom Assistant or a project chat records where its work stands: the goal, the phase and why it changed, the next step, approaches it tried and rejected, and what it produced, such as a pull request, branch or plan. Code60 saves the record and shows it to the chat at the start of every turn, so the chat keeps its place when it gets long, restarts or continues in a fresh session.
- Access: Relay, Custom Assistant and project chat agents → code60_record_state
- Prerequisite: project
- Agent access: existing-tools
- Confirmation: No confirmation: the record only changes what the chat is shown at the start of its own turns.
- Limits: Every orchestrator (Relay, Custom Assistants and project chats), never workers, workflows or scheduled jobs; a chat reaches only its own record. A call gives only what changed: goal (600 characters), phase (80) and why (400), next step (400), one rejected approach and why (300 each), or one artifact as a label (120) and where it is (400). Done, with a reason, clears the record. The record keeps the newest 20 tried approaches and 20 artifacts, one per label. Each turn starts with a snapshot of at most 2,400 characters that keeps the newest entries; with nothing recorded it says how to start one. The record is saved in the chat's folder beside its plans as an append-only log of at most 4 MiB, kept across restarts; Undo of a request removes what was recorded since it. A record Code60 cannot read is never changed, and the chat is told it is unavailable. At 200,000 tokens of context, or half the model's window if smaller, Relay starts a fresh session on the same provider and model after its turn: the record carries over, its next request carries the recent conversation, and a note says the conversation was compacted.
- Pages: none
- Settings sections: none
- Tools: `code60_record_state`
