---
id: KB-REF-004
title: "Capabilities: Scheduled Jobs, Workflows, and Heartbeat"
domain: reference
kind: reference
status: active
summary: Generated capability specs for recurring Scheduled Jobs, native multi-step Workflows, and Core Heartbeat maintenance inside Code60 Gateway.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - automation
  - workflows
  - heartbeat
  - reference
---

# Capabilities: Scheduled Jobs, Workflows, and Heartbeat

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Scheduled Jobs

- ID: `automations`
- Status: shipped
- Purpose: Scheduled Jobs opens on Schedules in a Carbon product shell and supports both Single prompt and Workflow jobs. Scan job name, type, schedule status, next run, live run status and agent. Run/Stop applies to one job and works independently of Enabled/Paused. Expand for the saved prompt or workflow task list, cadence, repository, branch and policy. The row actions menu offers Edit job, Enable/Pause schedule, View history and Delete. New scheduled job and Refresh are in the schedules toolbar. Create and edit use a dedicated form with a Job type selector and optional workflow task copy helper. The Execution history tab supports current-page search, sorting, single execution selection and Older/Latest paging. View history opens an explicit schedule filter. Show all schedules clears it. Select a prompt run to open Transcript or Changes beside its row, including live, assembled execution transcripts, or select a workflow run to open it directly in Workflows or inspect Changes. Legacy saved grid preferences stay stored.
- Access: Automations → Scheduled Jobs (also Apps → Scheduled Jobs)
- Prerequisite: none
- Agent access: human-only
- Confirmation: Human installation and schedule consent. The repository is chosen in the host folder tree, which accepts only Git repository roots.
- Limits: Concurrency uses per-type lanes (1 single-prompt job and 2 workflow jobs globally) plus per-repository exclusivity, holding slots until terminal state. Prompt jobs use a deny-by-default tool allowlist; workflow jobs branch from the saved local base branch, expose autoApprove, may name another provider as verifier (and, for tasks with stages, as coordinator, or turn the coordinator off and set Tasks at once), can place their tasks in stages with Run tasks in stages, and run natively inside Workflows; a job is refused when the command of any provider it names changed since it was saved. A workflow job can fill its tasks from a workflow template; the job keeps the filled-in tasks, so later template edits never change it, and its details say when a newer template revision exists. Transcripts subscribe before reading, refresh from saved-chunk notices, retain partial content on errors and show bounded evidence with execution status. Closing the browser and interactive Stop all leave scheduled work running. Stopping the backend stops both. Delete requires browser confirmation and refuses active jobs; evidence is preserved. Run state is independent of schedule enablement and history paging. Older services without live job state require a service restart for run/stop controls. Run/Stop controls use text labels; Carbon content follows Light/Dark/System while retaining its own productive typography and standard controls. Awareness never installs or probes the service.
- Pages: `automations`
- Settings sections: none
- Tools: none

## Workflows

- ID: `workflows`
- Status: shipped
- Purpose: Save a workflow you run often as a template with up to 20 parameters, written in task text as {{name}}; a task can repeat once for each item of a list parameter (one item per line), so one template can produce a different number of tasks each run, up to 100; copies run one after another or at the same time (one stage, a lane each, 12 to a stage), and template tasks can hold stages; Use fills them in on a Parameters page (in place of Describe), remembers the repository the template last ran in, and shows the values and every filled-in task, including check commands, before Start. Templates are kept on this machine only. From Execution history, open the player for one run (runs started from Scheduled Jobs are marked Scheduled), edit a copy for fresh review, or save a run as a template. Create ordered coding workflows with the New workflow wizard (Setup: repository, provider and optional title; Describe: draft tasks from a prompt or write them yourself; Tasks: edit the ordered list, or turn on Run tasks in stages to give each task a stage, a lane (Lane A to Lane L) and the earlier tasks it needs, so tasks in one stage run at the same time, with any stage problem said on the task that causes it; Start: review, optional Advanced settings, then Start workflow), choosing any verified Code60 provider and explicitly starting them in dedicated saved-file worktrees, or schedule recurring workflows from Scheduled Jobs off a local base branch. A copy of a past workflow keeps its stages, and the drafting assistant keeps them and adds stages only when asked for tasks at the same time. Track independent verification, repairs, decisions and accepted diffs.
- Access: Automations → Workflows (also Apps → Workflows)
- Prerequisite: runtime
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: The player shows run activity with tool calls collapsed until expanded, recorded execution time, accepted-task progress, scheduled provenance when triggered by a schedule and ordered task configuration/results. Pause and resume are available for all active workflows. Choose Stop workflow to stop permanently. Cancel has initial focus. Execution runs directly inside Code60 Gateway using your verified Code60 providers over ACP, with each workflow saved as run records and its accepted work as commits on its own code60 branches—no separate engine daemon, bundled runtime or separate workflow login is required. Automatic permission approvals default on. Work continues after closing the browser while the Code60 backend stays running; stopping the backend pauses or ends active workflows. The Describe step uses the Carbon prompt line with Send and Stop and a 16,000-character input limit. Prompt drafting uses the verified primary provider, bounded root README/package scripts and no tools; generated fields never start work. Source files, HEAD and index stay unchanged; worktrees/evidence remain. No automatic apply or Undo integration. Read-only views never start execution. One active or uncertain workflow per source checkout across manual and scheduled runs. A workflow whose tasks carry stages and lanes (the wizard does not write these yet) works on the tasks of one stage at the same time, up to four (Advanced settings: Tasks at once, 1 to 4), each lane in its own worktree, merges each accepted task into the workflow's branch, and lists every open question with its task. A coordinating agent takes part in such a workflow: it briefs the workers of each stage, answers a worker's question when the plan settles it, may resolve a merge conflict (a verifier then checks the result), checks each merged stage before the next one starts and may send one task back for repair, and proposes a plan change when a task fails. It never accepts a task, changes the plan or answers a permission request, and when it fails or is late the workflow goes on without it: the question goes to you, the conflict goes back to its task as a repair, and an unchecked stage waits for your answer. Advanced settings can give the verifier another verified provider than the one that does the work, give the coordinator another provider, or turn the coordinator off; every provider a workflow names must be ready before it starts, and the Start page and the player's details show who verifies and coordinates; at most 100 ordered tasks with 30 checks each, repair/retry allowances 0–30 (default two), optional Advanced settings time limits (an agent turn timeout of up to 1,440 minutes that cancels the turn and retries in a fresh session, and a workflow time limit of up to 10,080 minutes of active running time that fails the run; 0 means no limit, and time paused or waiting for input never counts), and 1,000 retained workflows within 16 MiB. Activity is paginated with labelled excerpts above 32,768 characters per detail and a display window of 1,000 events within one million characters. Drafting is bounded to 20 messages, 120 seconds, and 160,000 characters each for composed context and output.
- Pages: `workflows`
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
