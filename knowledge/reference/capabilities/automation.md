---
id: KB-REF-004
title: "Capabilities: Scheduled Jobs and Heartbeat"
domain: reference
kind: reference
status: active
summary: Generated capability specs for recurring Scheduled Jobs and Core Heartbeat maintenance inside Code60 Gateway. Workflows are in KB-REF-023.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - automation
  - heartbeat
  - reference
---

# Capabilities: Scheduled Jobs and Heartbeat

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Scheduled Jobs

- ID: `automations`
- Status: shipped
- Purpose: Scheduled Jobs opens on Schedules in a Carbon product shell and supports both Single prompt and Workflow jobs. Scan job name, type, schedule status, next run, live run status and agent. Run/Stop applies to one job and works independently of Enabled/Paused. Expand for the saved prompt or workflow task list, cadence, repository, branch and policy. The row actions menu offers Edit job, Enable/Pause schedule, View history and Delete. New scheduled job and Refresh are in the schedules toolbar. Create and edit use a dedicated form with a Job type selector and optional workflow task copy helper. The Execution history tab supports current-page search, sorting, single execution selection and Older/Latest paging. View history opens an explicit schedule filter. Show all schedules clears it. Select a prompt run to open Transcript or Changes beside its row, including live, assembled execution transcripts, or select a workflow run to open it directly in Workflows or inspect Changes. Legacy saved grid preferences stay stored.
- Access: Factory → Schedules tab (also Automations → Scheduled Jobs and Apps → Scheduled Jobs, which open it)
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
- Access: System → Maintenance (also Apps → Maintenance) and local terminal → code60 heartbeat
- Prerequisite: none
- Agent access: read
- Confirmation: Manual Run heartbeat, Dry run, Cancel, and Policy changes are human-only in System → Maintenance or local code60 heartbeat CLI.
- Limits: No database is required. Stores bounded policy and the last 50 sweeps in $XDG_STATE_HOME/code60/heartbeat/state.json (up to 512 KiB) without consuming the 5,000-entry Scheduled Jobs execution budget. Autonomously runs passive health sweeps, reconciles dead-owner runs, stops verified orphan processes, clears verified leftover-agent blocks, restarts capped stateless sidecars, applies 2 GiB/4 GiB low-disk pause/resume hysteresis, prunes stale temp/Git metadata, and removes terminal zero-diff or already-discarded code60/* worktrees past the configured age limit while preserving worktrees with edits, locks, and history. Never replays uncertain work, commits, merges, or pushes. Agents can read redacted aggregate status via code60_get_heartbeat_status without paths, hostnames, IPs, raw logs, or policy/trigger authority.
- Pages: `heartbeat`
- Settings sections: none
- Tools: `code60_get_heartbeat_status`
