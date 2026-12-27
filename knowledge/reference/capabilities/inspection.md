---
id: KB-REF-008
title: "Capabilities: Data, Search, Self-Knowledge, and Experiments"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Data Viewer, Search, Vector Codebase Search, Diagnostic Logs, Self-Knowledge, Mission Control and agent images.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - inspection
  - experiments
  - reference
---

# Capabilities: Data, Search, Self-Knowledge, and Experiments

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Data Viewer

- ID: `data`
- Status: shipped
- Purpose: Inspect saved application data.
- Access: Settings → Data Viewer
- Prerequisite: database
- Agent access: read
- Confirmation: Existing permissions apply.
- Limits: Carbon tables retain saved filters, column filters and backend paging scopes. Search filters the loaded rows; retained-log searches submit to the backend. Sortable headers, single-row selection and loaded-row pagination use Carbon controls. Retained logs use backend cursor paging without a second loaded-row pager. Table settings preview density, lines, visible columns and charts; named Earlier/Later and width controls replace canvas dragging. New session actions are visible toolbar buttons. The header counts distinct Git worktrees across open projects, including main checkouts and worktrees created outside Code60. Worktrees lists the worktrees of every loaded project, with a Project column and filter; sizes are measured only while it shows. Events and Messages list every loaded project's history the same way, and Polling every loaded project's own sources. Diagnostic logs and memory records are not agent-readable.
- Pages: `tables`, `sessions`, `configurations`, `messages`, `events`, `worktrees`, `polling`
- Settings sections: none
- Tools: `code60_read_sessions`, `code60_search_sessions`, `code60_read_messages`, `code60_search_messages`, `code60_read_events`, `code60_search_events`, `code60_read_worktrees`, `code60_search_worktrees`, `code60_read_polling`, `code60_search_polling`

## Search

- ID: `search`
- Status: shipped
- Purpose: Search conversations, memories, files, help and projects in the connected database, open or closed, from the Primary Sidebar: results list there under an optional cited overview, and each opens as a tab.
- Access: Activity bar → Search
- Prerequisite: database
- Agent access: human-only
- Confirmation: Opening a closed project source asks for Open project or Cancel in the controlling browser. Archived chats and their workers are not searched; Settings, Archive restores them.
- Limits: Questions match on their meaningful words, ignoring words such as how, what and the. Result-type tabs (All, Conversations, Memories, Files, Help, Projects, Thinking) show counts; type and sort reread the submitted search without rescanning. All leaves out Thinking. Each saved conversation is one result listing its matches with who said each; Show more expands any result's full text in place. A title, match or overview citation opens it as a tab (click: preview; double-click: keep; Ctrl, Command or middle click: new tab) and the results stay in the sidebar; help opens its page or Settings section and memories open Memories. Links to the old Search page show the view. Search needs no selected project. Includes project identity, saved project sessions/transcripts, bounded documentation/source evidence (found anywhere in a project through its Codebase Index when one is already built; Search never builds, fetches or refreshes an index), active memories and the shipped capability catalog; excludes other databases, Relay and Custom Assistant histories. More results loads pages of 50. Submitted results stay stable across project/page selection; new projects enter the next search. Missing/corrupt sources show partial results. Overview helpers use captured evidence, denied permissions and no gateway; failures preserve literal results. Agents cannot request Search.
- Pages: `rag`, `search`
- Settings sections: none
- Tools: none

## Codebase Index

- ID: `codebase-search`
- Status: shipped
- Purpose: Automatically index the committed files of each Git project folder (its checked-out commit, the same files workers start from) with Code60's bundled offline ONNX embedding engine, report how far the folder is behind its remote default branch and how many uncommitted files it has, inspect indexed repositories and storage sizes under Settings → Codebase Index, and run hybrid semantic and lexical code search.
- Access: Settings → Codebase Index; Relay, Custom Assistants, project chats, subagents, and Scheduled Agents → code60_search_codebase and code60_codebase_index_status
- Prerequisite: git
- Agent access: read
- Confirmation: Read-only for agents; Index repository opens the host folder tree, which accepts only Git repository roots. Removing a repository index from Settings → Codebase Index requires browser confirmation and deletes only derived index rows while preserving source files and Git history.
- Limits: No database is required for the Codebase Index page. Indexes tracked text files at the folder's checked-out commit without modifying the working tree, Git index or branches. Never searches the remote: a non-mutating origin fetch only measures how many commits the folder is behind. Uncommitted files are counted, not searched. Linked worktrees share one index via git-common-dir, which follows the folder searched most recently. Private SQLite + FTS5 index under application state; runs ONNX inference in a dedicated lazy Node sidecar. Relay and Custom Assistants require an explicit cwd; project chats, subagents, and Scheduled Agents are strictly bound to their target repository. Retrieved code is untrusted data.
- Pages: `vector-search`
- Settings sections: none
- Tools: `code60_search_codebase`, `code60_codebase_index_status`

## Diagnostic logs

- ID: `logs`
- Status: shipped
- Purpose: Inspect private, typed application diagnostics.
- Access: Settings → Data Viewer → Logs; title actions → Pause/Resume viewing, Refresh logs or Clear logs
- Prerequisite: none
- Agent access: human-only
- Confirmation: Choose Clear logs to remove retained diagnostics. Cancel keeps them.
- Limits: Shows every project's records, or one known project's chosen in the Project filter. Never exposed to agents, MCP or awareness.
- Pages: `logs`
- Settings sections: none
- Tools: none

## Self-knowledge

- ID: `knowledge`
- Status: shipped
- Purpose: Discover capabilities, open-state metadata and effective customizations.
- Access: Relay/project chat → read-only Code60 tools
- Prerequisite: none
- Agent access: read
- Confirmation: Existing permissions apply.
- Limits: No new action authority, workers, drafts, transcripts, diagnostic logs or credentials.
- Pages: `home`
- Settings sections: none
- Tools: `code60_get_capabilities`, `code60_get_app_state`, `code60_list_customizations`, `code60_read_customization`, `code60_read_view`

## Mission Control

- ID: `mission-control`
- Status: shipped
- Purpose: Inspect live telemetry (estimated token spend, CPU, disk, running and working agents, open Debugger cases, ACP/turn event counts) in a VS Code-style workbench of tabbed panel groups: Trends, Events, Terminal, Heartbeat, Snapshot JSON and Event log, which can be resized, split, re-docked by dragging tabs, added, closed and maximized, with a Chat History sidebar opening chats in a docked drawer.
- Access: Settings → Mission Control
- Prerequisite: none
- Agent access: read
- Confirmation: Read-only telemetry view; chat interactions in the sidebar drawer follow standard conversation confirmation rules.
- Limits: Database- and provider-independent. Samples host CPU utilization, disk space used, running/working agent counts, open Debugger cases, and per-interval ACP/turn event spikes (tool calls, thoughts, ACP payloads, turns started, turns ended) every second into a bounded 24-hour in-memory backend ring buffer plus a 200-record newest-first live event stream; cumulative estimated token spend is hydrated from local UsageStore history across selectable 30s, 1m, 2m, 5m, 15m, 1h, and 24h windows with honest pre-startup gaps; each Trends panel has its own window, metrics and curve/smoothing settings, and each window in use is fetched once. The layout persists in browser storage with Default, Monitoring and Terminal focus presets and Reset; every drag action has a keyboard path (group menu, Alt+Left/Right, Delete, focusable sashes). Terminal and Heartbeat are single-instance. Includes a collapsible left Chat History sidebar opening chats in a narrow drawer. Telemetry RPC is read-only; no agent or MCP access.
- Pages: `mission-control`
- Settings sections: none
- Tools: none

## Images in agent replies

- ID: `shown-images`
- Status: shipped
- Purpose: An agent shows an image, such as a screenshot, inline in its chat turn. Click it to enlarge.
- Access: Any chat or worker agent → ACP image block, or code60_show_image (path, caption)
- Prerequisite: runtime
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: Only files in the agent's working folder, symlinks resolved; no '..', URLs or data URLs. PNG, JPEG, GIF or WebP by signature, up to 5 MiB; shown at most 2560 px, 1 MiB. 8 per turn. Kept privately by hash across restarts; never in titles, memory, briefs, reviews, telemetry or exports. Caption is plain text.
- Pages: none
- Settings sections: none
- Tools: none

## What was sent to an agent

- ID: `message-envelopes`
- Status: shipped
- Purpose: See who sent each prompt, the parts Code60 built it from, and the exact text the agent received.
- Access: A chat, Relay or a worker's conversation → Sent by, under a prompt
- Prerequisite: none
- Agent access: read
- Confirmation: Existing permissions apply.
- Limits: Only for prompts recorded since this was added. The text is kept with the run's records. Helper turns record the same envelope. Code60 tool calls are recorded by name, input digest and outcome.
- Pages: none
- Settings sections: none
- Tools: none
