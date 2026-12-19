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
- Access: Relay, Custom Assistant and project chat agents → code60_set_schedule, code60_list_schedules, code60_report_run and code60_end_schedule; the conversation's composer → a schedule's Pause, Resume or End; System → Schedules
- Prerequisite: runtime
- Agent access: existing-tools
- Confirmation: No confirmation in the chat: a run only sends the conversation a message, and its turn runs under the conversation's usual permissions (SEC-1.3.11). End on System → Schedules asks first.
- Limits: Every orchestrator (Relay, Custom Assistants and project chats), never workers, workflows or background jobs; a turn an incident brief started may only list them. At most 10 schedules per conversation, 3 of them with a goal, and 1,000 in all. A single run is 10 seconds to 7 days away; a repeating one runs every 1 minute to 7 days (15 minutes or more with a goal), or daily or weekly at a local time, and stops after its number of runs (at most 1,000) or when it is ended. Only Relay and Custom Assistants set goals, and only Relay watches a project's Factory. With only if changed, Code60 compares in code, before each run, the Factory lines of the named projects and the conversation's ended worker turns; when nothing changed the run is skipped with no model turn, however long that lasts. A run that comes due again before it was sent is merged into it, never queued. Schedules are saved with the scheduler's state and resume after a restart; a run missed while Code60 was stopped is not caught up (a missed single run is sent once), and a run that waited is sent after the restart. A Custom Assistant that is not open is opened in the background for its run. Stop or Cancel holds runs, across restarts too, until the person writes again. Undo of a request ends the schedules it set; archiving an assistant ends its schedules. The composer and System → Schedules list each schedule with its next run, last outcome and skipped quiet runs; one the person pauses, resumes or ends is named in a notice before the conversation's next message.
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
- Purpose: One Problems table lists every case, open and resolved, with five answers each: what was detected and by which check, who it was escalated to (Code60, then Relay, then you), whether it was handled, what is scheduled next, and the repairs and Relay briefs used and left. Filter by status; expand a case for its fix, runbook and timeline. Code60 repairs what its catalog covers; what it cannot repair goes to Relay; only what neither can fix reaches you. Cases come from Health Check, Maintenance, failed jobs, workflows, agent runs and Factory specs: one case per spec in Needs attention (failed builds included) or whose build waits on a question the Factory put to its workflow. The spec's Work Owner hears of both first and alone: no case opens while it holds the stop or question, and one opens only when that passes to Relay (the Work Owner could not be reached or did not answer within 10 minutes), or to you after Relay, so Relay is briefed after the Work Owner, never beside it. A waiting spec's case says only that its build waits, since other builds can go on beside it; it has no repair, so Relay is briefed and may answer the question; it settles when the question is answered, the spec moves Back to Ready, leaves the Factory's columns or is deleted, the Factory is turned off, or its project is closed or forgotten; and when the waiting build is stopped it keeps its case, now as Needs attention with that title, fix and repair. Diagnose everything runs the passive Health Check probes; each open case's menu offers Check again, Ask Relay and Repair now.
- Access: System → Debugger
- Prerequisite: none
- Agent access: existing-tools
- Confirmation: Repairs never lose work or replay uncertain work; closing a case only records that a person resolved it.
- Limits: Needs no database. Stores at most 100 open and 100 resolved cases in $XDG_STATE_HOME/code60/debugger/state.json (up to 512 KiB). Each repair runs one Maintenance action (run reconciliation, stuck run recovery, Relay and sidecar recovery, low disk guard, stale temp cleanup or clean worktree removal) under the Maintenance policy, at most 3 times per case per hour with a 2 then 10 minute backoff, one at a time. With Retry failed work on (off by default), Relay may rerun a failed scheduled job, queue a stopped Factory spec again, or install a connected provider whose executable is missing (only the release pinned in Code60, never a sign-in), once per failure. Relay gets 2 briefs per case (20 minutes each) and 12 a day, then a person gets it; a brief goes through Relay's mailbox and starts a turn only when Relay is idle, connected and not stopped; a case waits 20 minutes on an unreachable Relay, 2 hours on a busy one; the Hand unrepaired problems to Relay switch turns this off. Sign-ins go to a person. A brief about a spec also carries its stored spec and project ids. A turn a brief starts gets no worker, plan, schedule or project authority, refused by Code60 itself; the one exception is a factory_waiting case, where it may read that project's Factory, the spec and its build's workflow, and answer the question that build waits on with code60_answer_workflow while it still waits, and no other workflow. Only the built-in Relay has the six code60_incident tools (list, get, probe, repair, ask, close), which run only the catalog repair for a case under the same switches and budget. Diagnose everything never calls a provider.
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
