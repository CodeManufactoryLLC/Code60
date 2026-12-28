---
id: KB-ARCH-004
title: "C4 Level 3: Browser SPA Components"
domain: architecture
kind: subsystem
status: active
summary: Internal React 19 and IBM Carbon UI components and typed HTTP/SSE client inside src/renderer/.
updated: 2026-12-28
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
| **Carbon App Shell & Navigation** | `app.tsx`, `browser-app.tsx`, `page-tabs.tsx` | Product header, Search, Commands, backend status, Workspace modal, Settings and Alerts. The Activity Bar selects the [Primary Sidebar view](../../subsystems/renderer/navigation.md). |
| **Chat & Orchestration Surface** | `chat-timeline.ts` (ordered row model), `chat-transcript.tsx`, `chat-composer.tsx`, `chat-status-row.tsx` | Relay, Custom Assistants, project chats, and workers; inline activity progress, `/` and `$` command picker, approval cards, and message Undo. |
| **Work Area Tabs & Documents** | `chat-tab-strip.tsx`, `work-area-tabs.ts`, `chat-tabs.ts`, `page-tab-strip.tsx`, `main-default-page.tsx`, `chat-sidecar.tsx`, `panel-shell.tsx`, `file-panel.tsx`, `monaco-runtime.ts`, `monaco-diff.tsx`, `terminal-panel.tsx` | The [Main Tab Area and Chat Sidecar](../../subsystems/renderer/chat/tabs-and-sidecar.md) separate window navigation and campaign documents from per-chat files, diffs, Memory Recall and terminals. |
| **Campaign Views** | `campaigns/campaign-list.tsx`, `campaigns/campaign-card.tsx`, `campaigns/campaign-panel.tsx`, `campaigns/campaign-questions.tsx`, `campaigns/campaign-confirmations.tsx`, `campaigns/campaign-limits.tsx` | Campaigns in Chat History with their agents, tasks, pull requests and files, the Work Owner's questions, waiting deliveries, and limits. |
| **Management & Configuration Views** | `mcp-workspace.tsx`, `mcp-servers.tsx`, `mcp-json-editor.tsx`, `system-manager.tsx`, `usage-page.tsx`, `web-server.tsx`, `logs.tsx`, `updates.tsx`, `debugger.tsx`, `schedules.tsx` | Schedules, MCP Servers (`User`/`Project` tabs + `Edit JSON` modal), Providers setup/login, Health Check, Debugger, Usage, Data Viewer/Logs, Settings, and Remote Access (Beta). |
| **Browser Gateway Client** | `browser-client.ts` | Attaches typed `window.code60` `ApplicationClient`; manages per-tab `sessionStorage` token, single-controller lease (`/api/control`; a page that loses control is frozen read-only by `read-only-window.ts` until it takes control again), SSE resync (`/api/events`), and server-driven interaction modals (`/api/interaction`, `/api/chooser`). |

## 2. UI Boundary Rules

- Standard UI controls, themes (`White` / `G100`), modals, tabs, and tables come from upstream `@carbon/react`, `@carbon/ai-chat-components` (chat history sidebar only), and `@carbon/icons-react`; pull request state icons come from `@primer/octicons-react`, so they match GitHub. Conversations render through Code60's own React transcript and composer.
- Specialist surfaces (Monaco, xterm.js, transcript scrolling) keep focused wrappers while relying on Gateway for all persistence, file reads, and execution authority.
- No Node.js APIs, filesystem paths, or secrets enter the browser bundle; all host mutations flow through allowlisted `POST /api/operation` RPCs.

## 3. Composition and lifetimes

Keep `main.tsx` as bootstrap and `App` as composition. Inject the browser client and separate
snapshot, preference, window, visibility and splash lifecycles. Follow the [renderer
boundaries](../../../src/renderer/AGENTS.md) for activation, generation captures and disposal.
Preserve the DOM identity of retained panels, landmarks, refs and native controls.

Application services outlive projects. Database conversations/events and Command Builder/Prompt
Builder drafts survive same-database project replacement. Project-instance state owns worker
views, retained session panels, transcript caches, table selections, menus and project dialogs.
Each chat or worker session owns its document tabs, selection and file reads. The window owns the
open chat and page tabs. Keep form/draft/scroll state local.

Use `loadedProjects(snapshot)` to read `knownProjects` entries marked `loaded`. Retain each loaded
project's views across navigation. Dispose that scope only on unload or database instance
replacement. Match captured instances even if the path repeats. Do not add a project cache or
assume backend authority over multiple projects.

Project accordions contain project-bound chats and workers. Selecting a project never retargets
Relay. There is no Close Project action. The New chat dialog lists each loaded project with **Stop
project work** (`stop-folder`, confirm Stop project work and keep the project and its saved
history) and **Forget** (`remove`, confirm Forget project and leave the folder, saved
chats and runs on disk). Both carry a name-qualified accessible name. Other folders continue.
Conversation context menus stay independent.

Hidden worker chats are kept up to 8 by recency (`worker-chat-retention.ts`). Ended, missing and
closed-project chats are released unless shown, selected or sending.
