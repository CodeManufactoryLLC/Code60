---
id: KB-OPS-001
title: Backend and Scheduled Jobs Recovery
domain: operations
kind: runbook
status: active
summary: Diagnose and recover the Code60 backend's in-process scheduler, paused schedules, and unfinished-work blocks.
updated: 2026-12-01
code_refs:
  - src/gateway/server.ts
  - src/management/cli.ts
  - src/renderer/system-manager.tsx
  - src/automation/scheduler.ts
related:
  - KB-OPS-002
  - KB-ARCH-006
tags:
  - runbook
  - scheduler
  - backend
---

# Backend and Scheduled Jobs Recovery

The scheduler runs inside the Code60 backend. There is no separate service: Code60 registers nothing with `launchd` or `systemd` (`SEC-1.2.7`), so scheduled jobs run only while the backend process or container is running.

## 1. Symptoms

**System → Schedules** reports the scheduler unavailable, future schedules are paused, or unfinished work blocks new launches. Closing the browser keeps both interactive agents and scheduled jobs running; **Stop all** stops interactive work only, whereas **Stop Code60 Backend** stops interactive agents, scheduled jobs, and active workflows together (`SEC-1.2.9`).

## 2. Read-only diagnosis

1. Open **System → Services** (Services tab) or **System → Maintenance** (or run `code60 heartbeat status --json`) to inspect the latest maintenance sweep, drift warnings, and any autonomous reconciliation actions. Health checks poll every two seconds while visible and back off to sixty seconds when unavailable. Global **Pause polling** pauses these checks.
2. Inspect connectivity, pause state, active runs, and blocks independently. Open **System → Schedules** to review each schedule and background job, with its next run and status. An unreachable backend does not prove execution stopped; preserve that failure.
3. Run `code60 status` under the affected user account and normal `HOME`/`XDG` environment. It reports the runtime and whether a backend is running, and never starts or repairs anything. Never launch a second backend against the same state.

## 3. Supported recovery (only after explicit consent)

1. **Restart the backend:** Stop it with **Stop Code60 Backend** (or stop its process or container), after explaining that this cancels active interactive, scheduled, and workflow work. Start it again the way it was started: `docker start` or recreate the container, or `npm start` from a source checkout. Never bypass ownership or cleanup refusals.
2. **Stop a single job:** In **System → Schedules**, choose **Pause** on the job to stop its future runs, or **End** to delete it. Neither cancels a run in progress; restarting the backend (step 1) does.
3. **Clear an unfinished-agent block:** Verify that recorded owned processes have exited, then click **Recheck** in **System → Services**. Live or unverifiable ownership must remain blocked.
4. **Clear a persistence-failure latch:** Fix underlying storage (see [low-disk.md](low-disk.md)) before restarting the backend.
5. **Resume schedules:** Inspect repository and provider identities, then click **Resume jobs** in **System → Services**. Resuming enables future occurrences only; never choose **Run Now** to replay uncertain work.

## 4. Verify

Observe healthy status in **System → Services** and refresh **System → Schedules**. Confirm connectivity, expected pause state, cleared blocks, future run times, and zero duplicate executions. Keep worktrees and history intact.

## 5. Stop and escalate

Stop on malformed or unsafe storage, changed repository/provider identity, unverifiable ownership, or failed cleanup. Preserve state and evidence; never delete locks, edit claims, erase records, or replay interrupted work.
