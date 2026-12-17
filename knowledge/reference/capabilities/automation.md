---
id: KB-REF-004
title: "Capabilities: Scheduled Jobs, Heartbeat, Agent Timers and Working State"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Scheduled Jobs (page removed), Core Heartbeat maintenance, Agent Timers that wake a chat later, and a chat's Working State. Workflows are in KB-REF-023.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - automation
  - heartbeat
  - timers
  - working-state
  - reference
---

# Capabilities: Scheduled Jobs, Heartbeat, Agent Timers and Working State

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
