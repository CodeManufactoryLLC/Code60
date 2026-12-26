---
id: KB-ARCH-004
title: "C4 Level 3: Browser SPA Components"
domain: architecture
kind: subsystem
status: active
summary: Internal React 19 and IBM Carbon UI components and typed HTTP/SSE client inside src/renderer/.
updated: 2026-12-22
code_refs:
  - architecture/structurizr/model/components-renderer.dsl
  - src/renderer/browser-client.ts
  - src/renderer/page-tabs.tsx
related:
  - KB-ARCH-002
  - KB-ARCH-003
tags:
  - c4
  - architecture
  - renderer
  - carbon
---

# C4 Level 3: Browser SPA Components

Structurizr view: `code60-renderer-components` ([components-renderer.dsl](../../../architecture/structurizr/model/components-renderer.dsl)).

## 1. Component Breakdown (`src/renderer/`)

| Component | Key modules | Responsibilities |
| --- | --- | --- |
| **Carbon App Shell & Navigation** | `app.tsx`, `browser-app.tsx`, `page-tabs.tsx` | Product header (product navigation docked in a desktop-sized window with Hide sidebar beside Back/Forward, or opened as an overlay from the menu button in a narrow one, Search, Commands, centered backend status glyph, Workspace modal, Settings, Alerts with View all to the `Inbox`), top-level `Projects`, `Chats` (with `Assistants` beneath) and `System` rows (`System` and `Settings` open lists of their pages), and Chat History panel. |
| **Chat & Orchestration Surface** | `chat-timeline.ts` (ordered row model), `chat-transcript.tsx`, `chat-composer.tsx`, `chat-status-row.tsx` | Relay, Custom Assistants, project chats, and workers; inline activity progress, `/` and `$` command picker, approval cards, and message Undo. |
| **Work Area Tabs & Documents** | `chat-tab-strip.tsx`, `work-area-tabs.ts`, `chat-tabs.ts`, `page-tab-strip.tsx`, `main-default-page.tsx`, `panel-shell.tsx`, `file-panel.tsx`, `monaco-runtime.ts`, `monaco-diff.tsx`, `terminal-panel.tsx` | One tab strip over the Main Tab Area: the window's open chats and pages, then the shown chat's per-session documents; with no tab open, a default page. A document fills the work area in the chat's place and hosts the Carbon tree File Explorer, read-only Monaco file previews/diffs, Memory Recall, and xterm.js terminals. |
| **Campaign Views** | `campaigns/campaign-list.tsx`, `campaigns/campaign-card.tsx`, `campaigns/campaign-panel.tsx`, `campaigns/campaign-questions.tsx`, `campaigns/campaign-confirmations.tsx`, `campaigns/campaign-limits.tsx` | Campaigns in Chat History with their agents, tasks, pull requests and files, the Work Owner's questions, waiting deliveries, and limits. |
| **Management & Configuration Views** | `mcp-workspace.tsx`, `mcp-servers.tsx`, `mcp-json-editor.tsx`, `system-manager.tsx`, `usage-page.tsx`, `web-server.tsx`, `logs.tsx`, `updates.tsx`, `debugger.tsx`, `schedules.tsx` | Schedules, MCP Servers (`User`/`Project` tabs + `Edit JSON` modal), Providers setup/login, Health Check, Debugger, Usage, Data Viewer/Logs, Settings, and Remote Access (Beta). |
| **Browser Gateway Client** | `browser-client.ts` | Attaches typed `window.code60` `ApplicationClient`; manages per-tab `sessionStorage` token, single-controller lease (`/api/control`; a page that loses control is frozen read-only by `read-only-window.ts` until it takes control again), SSE resync (`/api/events`), and server-driven interaction modals (`/api/interaction`, `/api/chooser`). |

## 2. UI Boundary Rules

- Standard UI controls, themes (`White` / `G100`), modals, tabs, and tables come from upstream `@carbon/react`, `@carbon/ai-chat-components` (chat history sidebar only), and `@carbon/icons-react`; pull request state icons come from `@primer/octicons-react`, so they match GitHub. Conversations render through Code60's own React transcript and composer.
- Specialist surfaces (Monaco, xterm.js, transcript scrolling) keep focused wrappers while relying on Gateway for all persistence, file reads, and execution authority.
- No Node.js APIs, filesystem paths, or secrets enter the browser bundle; all host mutations flow through allowlisted `POST /api/operation` RPCs.
