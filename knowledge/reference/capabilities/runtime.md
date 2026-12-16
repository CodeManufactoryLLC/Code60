---
id: KB-REF-007
title: "Capabilities: Runtime Lifecycle and Monitoring"
domain: reference
kind: reference
status: active
summary: Generated capability specs for browser/backend lifecycle, Updates, Services, Health Check, Debugger, Usage, and Alerts.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - runtime
  - operations
  - alerts
  - reference
---

# Capabilities: Runtime Lifecycle and Monitoring

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Browser access and backend

- ID: `browser-runtime`
- Status: shipped
- Purpose: Connect a browser to the local Code60 backend and manage its lifetime.
- Access: Terminal → code60 status or open; Workspace → Stop Code60 Backend
- Prerequisite: none
- Agent access: human-only
- Confirmation: Take control explicitly replaces another browser's control; stale page confirmations are rejected. Stopping the backend confirms cancellation of all interactive and scheduled work. Restart never replays uncertain tasks.
- Limits: Distributed as a Linux x64 Docker image (mjholliday/code60) on port 6060, with unsigned Electron desktop previews for macOS arm64, Windows and Linux attached to GitHub pre-releases. Running from source needs Node >=24.22.0 <25, npm and Git on macOS Apple Silicon, Linux x64 or Windows 10 or 11 x64. The CLI has no installer, update or uninstall command, and there is no system service: the backend runs while its process, container or desktop app runs. Read-only code60 status reports the runtime and whether a backend is running; code60 open prints the address of a running backend and opens it, and never starts one. Gateway startup initializes the default database under XDG_DATA_HOME/code60/databases/default.sqlite (default ~/.local/share; on Windows %LOCALAPPDATA%\code60) when no selection exists yet. No provider authority or agent work is seeded. Browsers connect without a code by default, with per-tab sessions and one controlling browser. Local code60 pairing on/off/status makes the code requirement optional; setting changes require consent (a trailing --yes without a TTY) and revoke browser sessions without cancelling approved work. When enabled, the code is single-use and expires after sixty seconds. Closing or refreshing a browser preserves approved work. Workspace chooser roots default to the user's home and are managed locally via code60 roots list|add <abs-path>|remove <abs-path> [--yes], writing private 0600 gateway settings and hot-reloading a running gateway without interrupting active work; missing or unmounted roots are marked unavailable without blocking healthy roots. No public hosting or general agent execution CLI.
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
- Access: System → Services (Services and Terminals tabs)
- Prerequisite: none
- Agent access: human-only
- Confirmation: Scheduled jobs and terminal sessions retain their own explicit controls.
- Limits: Services automatically checks scheduler health every two seconds (respecting global Pause polling and backing off to sixty seconds on failure), with manual refresh. The backend owns the scheduler; there is no separate service to install, start or stop. Terminals lists all live interactive shells with their project/Relay association, working directory, shell, PID, start time, and Close terminal control. No database is required; awareness never probes or controls services or terminals.
- Pages: `system-manager`
- Settings sections: none
- Tools: none

## Health Check

- ID: `health-check`
- Status: shipped
- Purpose: Inspect read-only system health across the Code60 backend, scheduler, providers, workspace stores, memory, MCP connectors, disk space and local machine context with granular per-check, category or full rechecks.
- Access: System → Health Check
- Prerequisite: none
- Agent access: human-only
- Confirmation: Read-only diagnostics; active probes run only on the user's request.
- Limits: No database is required. Header dots show Scheduler, Memory and Heartbeat. Passive checks run on page open; active provider authentication probes, embedding checksum verification and optional registry release checks run only on human request with per-check cancellation and never repair services or mutate state. Copy health report omits hostname, IP addresses, proxy hosts and filesystem paths by default unless opted in. Relay and awareness cannot run health probes or read host-identifying details.
- Pages: `health-check`
- Settings sections: none
- Tools: none

## Debugger

- ID: `debugger`
- Status: shipped
- Purpose: One Problems table lists every case, open and resolved, with five answers each: what was detected and by which check, who it was escalated to (Code60, then Relay, then you), whether it was handled, what is scheduled next, and the repairs and Relay briefs used and left. Filter by status; expand a case for its fix, runbook and timeline. Code60 repairs what its catalog covers; what it cannot repair goes to Relay; only what neither can fix reaches you. Cases come from Health Check, Maintenance, failed jobs, workflows, agent runs and Factory specs in Needs attention (one per spec, failed builds included). Diagnose everything runs the passive Health Check probes; each open case's menu offers Check again, Ask Relay and Repair now.
- Access: System → Debugger
- Prerequisite: none
- Agent access: existing-tools
- Confirmation: Repairs never lose work or replay uncertain work; closing a case only records that a person resolved it.
- Limits: Needs no database. Stores at most 100 open and 100 resolved cases in $XDG_STATE_HOME/code60/debugger/state.json (up to 512 KiB). Each repair runs one Maintenance action (run reconciliation, stuck run recovery, Relay and sidecar recovery, low disk guard, stale temp cleanup or clean worktree removal) under the Maintenance policy, at most 3 times per case per hour with a 2 then 10 minute backoff, one at a time. With Retry failed work on (off by default), Relay may rerun a failed scheduled job, or queue a stopped Factory spec again, once per failure. Relay gets at most 2 briefs per case, 20 minutes each, and 12 automatic briefs a day, after which a waiting case goes to a person; a brief starts a Relay turn only when Relay is idle, connected and not stopped by a person; the Hand unrepaired problems to Relay switch turns this off. Sign-ins and installs go to a person. Only the built-in Relay has the six code60_incident tools (list, get, probe, repair, ask, close), which run only the catalog repair for a case under the same switches and budget. Diagnose everything never calls a provider.
- Pages: `debugger`
- Settings sections: none
- Tools: `code60_incident_list`, `code60_incident_get`, `code60_incident_probe`, `code60_incident_repair`, `code60_incident_ask`, `code60_incident_close`

## Usage

- ID: `usage`
- Status: shipped
- Purpose: Monitor estimated token burn rates by provider, model and surface, inspect heavy chats and workflows, audit individual turns, and export JSON, CSV or Markdown reports.
- Access: System → Usage and local terminal → code60 usage
- Prerequisite: none
- Agent access: human-only
- Confirmation: Choose Clear usage history to remove retained usage rows while keeping transcripts, databases and worktrees. Cancel keeps history.
- Limits: No database is required. Captures quantitative per-turn telemetry across Relay, Custom Assistants, project chats, workers, Scheduled Jobs, Workflows and background helpers using a three-tier ladder (exact ACP PromptResponse.usage, derived usage_update/tool-wave estimates, and wire-text lower bounds). Local storage under $XDG_STATE_HOME/code60/usage/usage.sqlite retains up to 90 days or 500,000 turns of counts and opaque IDs only, never prompts, replies, file paths or credentials. Read-only monitoring without spend limits or guessed dollar rate tables; never exposed to agents, MCP or awareness.
- Pages: `usage`
- Settings sections: none
- Tools: none

## Alerts

- ID: `alerts`
- Status: shipped
- Purpose: Surface items needing human attention in the header bell with unread count, links and read/unread management, and triage them in the Inbox; the desktop app also shows them as system notifications while its window is in the background, plus a Dock badge and tray entry.
- Access: Header → Alerts bell; Sidebar → Inbox; Settings → Notifications
- Prerequisite: none
- Agent access: human-only
- Confirmation: Allow once and Deny answer once; Done dismisses.
- Limits: Database-independent, persisted privately in backend state; links target only internal destinations; never stores prompts, transcripts, credentials or paths, and never exposed to agents, MCP or awareness. Notifications are desktop-only; the backend reduces them to the chosen detail (full, kind, count) before the shell reads them (SEC-1.6.11). Inbox splits Needs you from For your info by project and reads approvals live; keys J/K/Enter/A/D/E/U.
- Pages: `inbox`
- Settings sections: `notifications`
- Tools: none
