---
id: KB-REF-007
title: "Capabilities: Runtime Lifecycle and Monitoring"
domain: reference
kind: reference
status: active
summary: Generated capability specs for browser/backend lifecycle, Updates, Services, Health Check, Usage, Alerts, Heartbeat and Worker slots. The Debugger is in KB-REF-004.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - runtime
  - operations
  - alerts
  - heartbeat
  - reference
---

# Capabilities: Runtime Lifecycle and Monitoring

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Browser access and backend

- ID: `browser-runtime`
- Status: shipped
- Purpose: Connect locally or through Server. AWS uses CloudFormation in us-east-1 and Cognito MFA. Cloud operators isolate owners and export to self-hosting.
- Access: Terminal → code60 status or open, Server → Workspace → Server access, Local → Workspace → Stop Code60 Backend
- Prerequisite: none
- Agent access: human-only
- Confirmation: Take control moves waiting confirmations to the new window; the old one stays read-only. Stopping the backend confirms cancellation of all interactive and scheduled work. Restart never replays uncertain tasks.
- Limits: Linux x64 Docker (mjholliday/code60, port 6060) and unsigned desktop previews for macOS arm64, Windows and Linux. Source needs Node >=24.22.0 <25, npm and Git on macOS arm64, Linux x64 or Windows 10/11 x64. CLI has no installer, update or uninstall command. No service. Read-only code60 status shows runtime and backend state. code60 open opens a running backend and never starts one. First start creates XDG_DATA_HOME/code60/databases/default.sqlite (~/.local/share by default, Windows %LOCALAPPDATA%\code60) without provider access or agent work. Browsers connect without a code by default on loopback. Local code60 pairing on/off/status changes require consent (--yes without a TTY) and revoke sessions. Server requires HTTPS, optional proxy client certificates and a 16-character code (single-use, 60 seconds). Remember a browser for 30 days of inactivity or pair per session. Workspace shows device activity, sign-out and revocation. Operators inspect, pair, list and revoke, initialize three volumes, drain work and transfer encrypted backups. Restore requires new credentials and explicit handover. Reconnection waits for fresh state. One browser controls the instance, including its terminal. Closing or refreshing a browser preserves approved work. Chooser roots default to home. Local code60 roots list|add <abs-path>|remove <abs-path> [--yes] writes private 0600 settings and reloads live. Missing roots stay unavailable without blocking others. No public hosting or general agent execution CLI.
- Pages: none
- Settings sections: none
- Tools: none

## Updates

- ID: `updates`
- Status: shipped
- Purpose: Inspect the installed version and how to update it.
- Access: Settings → Updates
- Prerequisite: none
- Agent access: human-only
- Confirmation: Recreating the container stops interactive and scheduled work. Histories, databases, worktrees and settings in the volume are preserved. The browser shows the installed version and instructions only.
- Limits: The backend does not update itself: no automatic checks or downloads, and no update command. Update the Docker image by pulling a newer mjholliday/code60 tag and recreating the container while keeping the code60-home volume. Desktop apps check GitHub Releases when asked, or daily if Check for updates automatically is on (off by default; downloads stay confirmed). Unsigned previews never check: install a newer package.
- Pages: none
- Settings sections: `updates`
- Tools: none

## Services

- ID: `system-manager`
- Status: shipped
- Purpose: Inspect Backend Service scheduling health on the Services tab and active right-sidebar terminal sessions with their associated project on the Terminals tab.
- Access: Settings → Services (Services and Terminals tabs)
- Prerequisite: none
- Agent access: human-only
- Confirmation: Scheduled jobs and terminal sessions retain their own explicit controls.
- Limits: Services automatically checks scheduler health every two seconds (respecting global Pause polling and backing off to sixty seconds on failure), with manual refresh. The backend owns the scheduler; there is no separate service to install, start or stop. Terminals lists all live interactive shells with their project/Relay association, working directory, shell, PID, start time, and a Close control. No database is required; awareness never probes or controls services or terminals.
- Pages: `system-manager`
- Settings sections: none
- Tools: none

## Health Check

- ID: `health-check`
- Status: shipped
- Purpose: Inspect read-only system health across the Code60 backend, scheduler, providers, workspace stores, memory, MCP connectors, disk space and local machine context with granular per-check, category or full rechecks.
- Access: Settings → Health Check
- Prerequisite: none
- Agent access: human-only
- Confirmation: Read-only diagnostics; active probes run only on the user's request.
- Limits: No database is required. Header dots show Scheduler, Memory and Heartbeat. Passive checks run on page open; active provider authentication probes, embedding checksum verification and optional registry release checks run only on human request with per-check cancellation and never repair services or mutate state. Copy health report omits hostname, IP addresses, proxy hosts and filesystem paths by default unless opted in. Relay and awareness cannot run health probes or read host-identifying details.
- Pages: `health-check`
- Settings sections: none
- Tools: none

## Usage

- ID: `usage`
- Status: shipped
- Purpose: Monitor estimated token burn rates by provider, model and surface, inspect heavy chats, audit individual turns, and export JSON, CSV or Markdown reports.
- Access: Settings → Usage and local terminal → code60 usage
- Prerequisite: none
- Agent access: human-only
- Confirmation: Choose Clear usage history to remove retained usage rows while keeping transcripts, databases and worktrees. Cancel keeps history.
- Limits: No database is required. Captures quantitative per-turn telemetry across Relay, Custom Assistants, project chats, workers, Scheduled Jobs and background helpers using a three-tier ladder (exact ACP PromptResponse.usage, derived usage_update/tool-wave estimates, and wire-text lower bounds). Local storage under $XDG_STATE_HOME/code60/usage/usage.sqlite retains up to 90 days or 500,000 turns of counts and opaque IDs only, never prompts, replies, file paths or credentials. Read-only monitoring without spend limits or guessed dollar rate tables; never exposed to agents, MCP or awareness.
- Pages: `usage`
- Settings sections: none
- Tools: none

## Alerts

- ID: `alerts`
- Status: shipped
- Purpose: Surface items needing human attention in the header bell with unread count, links and read/unread management, and triage them in the Inbox; the desktop app also shows them as system notifications while its window is in the background, plus a Dock badge and tray entry.
- Access: Header → Alerts bell → View all (Inbox); Settings → Notifications
- Prerequisite: none
- Agent access: human-only
- Confirmation: Allow once, per session or Deny; Done dismisses.
- Limits: Database-independent, persisted privately in backend state; links target only internal destinations; never stores prompts, transcripts, credentials or paths, and never exposed to agents, MCP or awareness. Notifications are desktop-only; the backend reduces them to the chosen detail (full, kind, count) before the shell reads them. Inbox splits Needs you from For your info by project and reads approvals live; cards that wait for an answer (questions, assistant changes, campaign questions, confirmations and rule proposals) are under Needs you until answered; keys J/K/Enter/A/D/E/U.
- Pages: `inbox`
- Settings sections: `notifications`
- Tools: none

## Heartbeat

- ID: `heartbeat`
- Status: shipped
- Purpose: Inspect recurring and manual Core Heartbeat sweeps, view all eight maintenance actions with initiation, termination and duration timestamps, initiate manual or dry-run sweeps, browse recent sweep history, and configure autonomous hygiene policies.
- Access: Settings → Maintenance and local terminal → code60 heartbeat
- Prerequisite: none
- Agent access: read
- Confirmation: Manual Run heartbeat, Dry run, Cancel, and Policy changes are human-only in Settings → Maintenance or local code60 heartbeat CLI.
- Limits: No database is required. Stores bounded policy and the last 50 sweeps in $XDG_STATE_HOME/code60/heartbeat/state.json (up to 512 KiB) without consuming the 5,000-entry Scheduled Jobs execution budget. Autonomously runs passive health sweeps, reconciles dead-owner runs, stops verified orphan processes, clears verified leftover-agent blocks, restarts capped stateless sidecars, applies 2 GiB/4 GiB low-disk pause/resume hysteresis, prunes stale temp/Git metadata, and removes terminal zero-diff or already-discarded code60/* worktrees past the configured age limit (one minute by default, checked every five minutes) while preserving worktrees with edits, locks, and history. Never replays uncertain work, commits, merges, or pushes. Agents can read redacted aggregate status via code60_get_heartbeat_status without paths, hostnames, IPs, raw logs, or policy/trigger authority.
- Pages: `heartbeat`
- Settings sections: none
- Tools: `code60_get_heartbeat_status`

## Worker slots

- ID: `worker-slots`
- Status: shipped
- Purpose: Each owner's worker slots, holders and wait reasons.
- Access: code60_get_worker_slots
- Prerequisite: none
- Agent access: read
- Confirmation: None; read-only.
- Limits: Per owner, no machine-wide pool. Idle workers hold slots. Only direct batches keep slots on pause. Excess chat dispatches are refused, not queued. Latest owner_slots_full or host_stopping per owner for up to 10 minutes. One reason per waiting worker. No paths or prompts.
- Pages: none
- Settings sections: none
- Tools: `code60_get_worker_slots`
