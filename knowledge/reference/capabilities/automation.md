---
id: KB-REF-004
title: "Capabilities: Scheduled Jobs, Heartbeat and Agent Timers"
domain: reference
kind: reference
status: active
summary: Generated capability specs for recurring Scheduled Jobs, Core Heartbeat maintenance, and Agent Timers that wake a project chat later. Workflows are in KB-REF-023.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - automation
  - heartbeat
  - timers
  - reference
---

# Capabilities: Scheduled Jobs, Heartbeat and Agent Timers

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Scheduled Jobs

- ID: `automations`
- Status: shipped
- Purpose: Scheduled Jobs opens on Schedules in a Carbon product shell and supports both Single prompt and Workflow jobs. Scan job name, type, schedule status, next run, live run status and agent. Run/Stop applies to one job and works independently of Enabled/Paused. Expand for the saved prompt or workflow task list, cadence, repository, branch and policy. The row actions menu offers Edit job, Enable/Pause schedule, View history and Delete. New scheduled job and Refresh are in the schedules toolbar. Create and edit use a dedicated form with a Job type selector and optional workflow task copy helper. The Execution history tab supports current-page search, sorting, single execution selection and Older/Latest paging. View history opens an explicit schedule filter. Show all schedules clears it. Select a prompt run to open Transcript or Changes beside its row, including live, assembled execution transcripts, or select a workflow run to open it directly in Workflows or inspect Changes. Legacy saved grid preferences stay stored.
- Access: Factory → Schedules tab (also Commands → Scheduled Jobs, which opens it)
- Prerequisite: none
- Agent access: human-only
- Confirmation: Human installation and schedule consent. The repository is chosen in the host folder tree, which accepts only Git repository roots.
- Limits: Concurrency uses per-type lanes (1 single-prompt job and 2 workflow jobs globally) plus per-repository exclusivity, holding slots until terminal state. Prompt jobs use a deny-by-default tool allowlist; workflow jobs branch from the saved local base branch, expose autoApprove, may name another provider as verifier (and, for tasks with stages, as coordinator, or turn the coordinator off and set Tasks at once), can place their tasks in stages with Run tasks in stages, and run natively inside Workflows; a job is refused when the command of any provider it names changed since it was saved. A workflow job can fill its tasks from a workflow template; the job keeps the filled-in tasks, so later template edits never change it, and its details say when a newer template revision exists. Transcripts subscribe before reading, refresh from saved-chunk notices, retain partial content on errors and show bounded evidence with execution status. Closing the browser and interactive Stop all leave scheduled work running. Stopping the backend stops both. Delete requires browser confirmation and refuses active jobs; evidence is preserved. Run state is independent of schedule enablement and history paging. Older services without live job state require a service restart for run/stop controls. Run/Stop controls use text labels; Carbon content follows Light/Dark/System while retaining its own productive typography and standard controls. Awareness never installs or probes the service.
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
- Limits: Project chats only, never Relay, Custom Assistants, workers, workflows or scheduled jobs. At most 10 timers per chat; the first wake-up is 10 seconds to 7 days away, an interval is 1 minute to 7 days, and a repeating timer stops after at most 1,000 wake-ups or runs until the chat cancels it. A wake-up waits for the chat's next free turn, after queued messages and worker updates; while the person has stopped the chat it waits for their next message. A repeating timer that comes due again before its wake-up is delivered, or while the computer sleeps, is merged into one message, never queued. Timers live in backend memory: a chat restart keeps them, a rewind removes those set after the point it rewinds to, and they end when the backend stops. The chat's composer lists its timers, soonest first, with each one's note, next time and repeats, and a Cancel for each.
- Pages: none
- Settings sections: none
- Tools: `code60_set_timer`, `code60_list_timers`, `code60_cancel_timer`
