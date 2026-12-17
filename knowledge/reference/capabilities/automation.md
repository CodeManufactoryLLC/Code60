---
id: KB-REF-004
title: "Capabilities: Scheduled Jobs, Heartbeat, Debugger, Agent Timers and Working State"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Scheduled Jobs (page removed), Core Heartbeat, the Debugger's Problems cases, Agent Timers that wake a chat later, and Working State. Workflows are in KB-REF-023.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - automation
  - heartbeat
  - debugger
  - timers
  - working-state
  - reference
---

# Capabilities: Scheduled Jobs, Heartbeat, Debugger, Agent Timers and Working State

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Scheduled Jobs

- ID: `automations`
- Status: shipped
- Purpose: Scheduled Jobs ran recurring single-prompt and workflow jobs. Its page is gone: a person can no longer create, edit, run, pause or delete a scheduled job, and workflows start only from the Factory or an agent's Workflow tools.
- Access: None: the Scheduled Jobs page was removed, and its old link and command open the Factory.
- Prerequisite: none
- Agent access: human-only
- Confirmation: None.
- Limits: Jobs saved before the page was removed keep their schedule and run in the backend, with the same lanes (1 single-prompt job and 2 workflow jobs at a time), per-repository exclusivity and deny-by-default prompt tools; their workflows show on the Workflow tab of a spec only when they build one. Closing the browser leaves scheduled work running; stopping the backend stops it.
- Pages: `automations`
- Settings sections: none
- Tools: none

## Heartbeat

- ID: `heartbeat`
- Status: shipped
- Purpose: Inspect recurring and manual Core Heartbeat sweeps, view all eight maintenance actions with initiation, termination and duration timestamps, initiate manual or dry-run sweeps, browse recent sweep history, and configure autonomous hygiene policies.
- Access: System → Maintenance and local terminal → code60 heartbeat
- Prerequisite: none
- Agent access: read
- Confirmation: Manual Run heartbeat, Dry run, Cancel, and Policy changes are human-only in System → Maintenance or local code60 heartbeat CLI.
- Limits: No database is required. Stores bounded policy and the last 50 sweeps in $XDG_STATE_HOME/code60/heartbeat/state.json (up to 512 KiB) without consuming the 5,000-entry Scheduled Jobs execution budget. Autonomously runs passive health sweeps, reconciles dead-owner runs, stops verified orphan processes, clears verified leftover-agent blocks, restarts capped stateless sidecars, applies 2 GiB/4 GiB low-disk pause/resume hysteresis, prunes stale temp/Git metadata, and removes terminal zero-diff or already-discarded code60/* worktrees past the configured age limit while preserving worktrees with edits, locks, and history. Never replays uncertain work, commits, merges, or pushes. Agents can read redacted aggregate status via code60_get_heartbeat_status without paths, hostnames, IPs, raw logs, or policy/trigger authority.
- Pages: `heartbeat`
- Settings sections: none
- Tools: `code60_get_heartbeat_status`

## Debugger

- ID: `debugger`
- Status: shipped
- Purpose: One Problems table lists every case, open and resolved, with five answers each: what was detected and by which check, who it was escalated to (Code60, then Relay, then you), whether it was handled, what is scheduled next, and the repairs and Relay briefs used and left. Filter by status; expand a case for its fix, runbook and timeline. Code60 repairs what its catalog covers; what it cannot repair goes to Relay; only what neither can fix reaches you. Cases come from Health Check, Maintenance, failed jobs, workflows, agent runs and Factory specs: one case per spec in Needs attention (failed builds included) or whose build waits on a question the Factory put to its workflow. A waiting spec's case says only that its build waits, since other builds can go on beside it; it has no repair, so Relay is briefed and may answer the question; it settles when the question is answered, the spec moves Back to Ready, leaves the Factory's columns or is deleted, the Factory is turned off, or its project is closed or forgotten; and when the waiting build is stopped it keeps its case, now as Needs attention with that title, fix and repair. Diagnose everything runs the passive Health Check probes; each open case's menu offers Check again, Ask Relay and Repair now.
- Access: System → Debugger
- Prerequisite: none
- Agent access: existing-tools
- Confirmation: Repairs never lose work or replay uncertain work; closing a case only records that a person resolved it.
- Limits: Needs no database. Stores at most 100 open and 100 resolved cases in $XDG_STATE_HOME/code60/debugger/state.json (up to 512 KiB). Each repair runs one Maintenance action (run reconciliation, stuck run recovery, Relay and sidecar recovery, low disk guard, stale temp cleanup or clean worktree removal) under the Maintenance policy, at most 3 times per case per hour with a 2 then 10 minute backoff, one at a time. With Retry failed work on (off by default), Relay may rerun a failed scheduled job, queue a stopped Factory spec again, or install a connected provider whose executable is missing (only the release pinned in Code60, never a sign-in), once per failure. Relay gets 2 briefs per case (20 minutes each) and 12 a day, then a person gets it; a brief starts a turn only when Relay is idle, connected and not stopped; a case waits 20 minutes on an unreachable Relay, 2 hours on a busy one; the Hand unrepaired problems to Relay switch turns this off. Sign-ins go to a person. A brief about a spec also carries its stored spec and project ids. A turn a brief starts gets no worker, plan, timer or project authority, refused by Code60 itself; the one exception is a factory_waiting case, where it may read that project's Factory, the spec and its build's workflow, and answer the question that build waits on with code60_answer_workflow while it still waits, and no other workflow. Only the built-in Relay has the six code60_incident tools (list, get, probe, repair, ask, close), which run only the catalog repair for a case under the same switches and budget. Diagnose everything never calls a provider.
- Pages: `debugger`
- Settings sections: none
- Tools: `code60_incident_list`, `code60_incident_get`, `code60_incident_probe`, `code60_incident_repair`, `code60_incident_ask`, `code60_incident_close`

## Agent Timers

- ID: `agent-timers`
- Status: shipped
- Purpose: A project chat can set its own timers to come back to something later without being prompted: once after a delay, at an exact time, or on a repeating interval, such as to watch a build, a deploy or a pull request's checks. When a timer comes due Code60 sends the chat an automatic message, shown as activity in the chat, with the note the chat wrote for itself.
- Access: Project chat agents → code60_set_timer, code60_list_timers and code60_cancel_timer; project chat composer → a timer's Cancel
- Prerequisite: project
- Agent access: existing-tools
- Confirmation: No confirmation: a timer only sends the chat a message, and each turn it starts runs under the chat's usual permissions.
- Limits: Every orchestrator (Relay, Custom Assistants and project chats), never workers, workflows or scheduled jobs. At most 10 timers per chat; the first wake-up is 10 seconds to 7 days away, an interval is 1 minute to 7 days, and a repeating timer stops after at most 1,000 wake-ups or runs until the chat cancels it. A wake-up waits for the chat's next free turn, after queued messages and worker updates; while the person has stopped the chat it waits for their next message. A repeating timer that comes due again before its wake-up is delivered, or while the computer sleeps, is merged into one message, never queued. Timers live in backend memory: a chat restart keeps them, a rewind removes those set after the point it rewinds to, and they end when the backend stops. The chat's composer lists its timers, soonest first, with each one's note, next time and repeats, and a Cancel for each.
- Pages: none
- Settings sections: none
- Tools: `code60_set_timer`, `code60_list_timers`, `code60_cancel_timer`

## Working State

- ID: `working-state`
- Status: shipped
- Purpose: Relay, a Custom Assistant or a project chat records where its work stands: the goal, the phase and why it changed, the next step, approaches it tried and rejected, and what it produced, such as a pull request, branch or plan. Code60 saves the record and shows it to the chat at the start of every turn, so the chat keeps its place when it gets long, restarts or continues in a fresh session.
- Access: Relay, Custom Assistant and project chat agents → code60_record_state
- Prerequisite: project
- Agent access: existing-tools
- Confirmation: No confirmation: the record only changes what the chat is shown at the start of its own turns.
- Limits: Every orchestrator (Relay, Custom Assistants and project chats), never workers, workflows or scheduled jobs; a chat reaches only its own record. A call gives only what changed: goal (600 characters), phase (80) with a reason (400), next step (400), one tried approach with why it was rejected (300 each), or one artifact as a label (120) and where to find it (400). A phase change needs a reason, and done, with a reason, closes the goal and clears the record. The record keeps the newest 20 tried approaches and 20 artifacts, one per label. Each turn starts with a snapshot of at most 2,400 characters that keeps the newest entries; with nothing recorded it says how to start one. The record is saved in the chat's folder beside its plans as an append-only log of at most 4 MiB, kept across restarts; Undo of a request removes what was recorded since it. A record Code60 cannot read is never changed, and the chat is told it is unavailable.
- Pages: none
- Settings sections: none
- Tools: `code60_record_state`
