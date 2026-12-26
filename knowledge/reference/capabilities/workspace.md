---
id: KB-REF-002
title: "Capabilities: Workspace Navigation and Panels"
domain: reference
kind: reference
status: active
summary: Generated capability specs for navigation, history, Files, Terminal, Memory Recall, Reviews, and Undo.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - workspace
  - panels
  - reference
---

# Capabilities: Workspace Navigation and Panels

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Page navigation

- ID: `page-navigation`
- Status: shipped
- Purpose: Open pages and switch between the Chats and Campaigns histories through the activity bar icons, the left sidebar, the Settings list or Back and Forward.
- Access: Activity bar → Relay (Ask, Mod+K), Chats, Campaigns, Projects, Search, Workspace and Settings icons; left sidebar (Chats or Campaigns history, Hide sidebar / Show sidebar beside Back / Forward); Settings list (Home before a database is connected); workspace header → Back / Forward
- Prerequisite: none
- Agent access: human-only
- Confirmation: No confirmation; navigation only.
- Limits: There is no navigation column. Chats is the start page once a database is connected. The chat history (switched between normal Chats with search, New chat, Relay, Custom Assistants and projects, and Campaigns with search, Create Campaign, active campaign cards and Quiet campaigns) is the left sidebar beside every page except Mission Control, which has its own; it is open by default, including after an upgrade, and only Hide sidebar beside Back and Forward (or its shortcut) closes it. The browser remembers the choice. Below 42rem it lies over the page. Chats and Campaigns open from their chat-bubble and flag icons in the activity bar; Projects and Search (a sidebar view) open from their icons beneath them. Settings lists its sections and the pages the retired System page listed (Codebase Index, Data Viewer, Debugger, Health Check, Maintenance, Memory, Schedules, Services, Usage); the old System link opens Settings. Skip to main content moves focus past the header. Conversations keep their own actions in Chat History. Ask (Mod+K, Relay in the sidebar), Chats, Campaigns, Projects, Search, Workspace and Settings are in the activity bar, and Commands (Mod+Shift+P) and Alerts are in the header. Returning browsers restore a validated view of the active database, with Chats as the fallback. Restoring a view never sends a request or grants approval.
- Pages: none
- Settings sections: none
- Tools: none

## Back and Forward

- ID: `navigation-history`
- Status: shipped
- Purpose: Return to visited pages, Settings sections, provider home, and specific chats.
- Access: Workspace header → Back / Forward
- Prerequisite: none
- Agent access: human-only
- Confirmation: No confirmation; navigation only.
- Limits: Renderer-memory history holds up to 100 destinations and resets on reload or relaunch. Unavailable destinations are skipped. Buttons are disabled without an available destination or while a selection is pending. Restoring a chat preserves drafts and running work; it never sends a request to an agent.
- Pages: none
- Settings sections: none
- Tools: none

## Files

- ID: `files`
- Status: shipped
- Purpose: Browse files and bounded read-only previews in the resizable Chat Sidecar beside the active chat or worker session. A tab strip over the Main Tab Area lists the chats and pages open in the window, while the Chat Sidecar on the right has its own tab strip for chat-associated tabs: File Explorer (at most one), associated opened files (multiple), Terminal (multiple), Changes (at most one) and Memory Recall (at most one). The Chat Sidecar is toggled open by default via the panel icon in the upper-right app header and hides when no chat is active. Before any Sidecar tab is opened, the Sidecar shows a New Tab page offering File Explorer, Terminal, Changes or Memory Recall; once at least one tab is open, the Sidecar's + button opens a dropdown menu, focusing an already-open single-instance tab without side effects, and closing the last open Sidecar tab closes the Sidecar panel. A plain choice of a chat or page reuses the one preview tab; a double-click keeps the tab, and a Ctrl, Command or middle click opens it in a new tab. Select a tree row with one click. Press Enter to open a file's preview tab. In a project chat a double-click opens the file in its default app (see Open with); in Relay and Custom Assistant chats it opens the preview tab. Enter or a double-click toggles a folder, and so does the chevron.
- Access: Chat → Chat Sidecar → New Tab or + menu → File Explorer, Terminal, Changes or Memory Recall (toggle via upper-right header panel icon)
- Prerequisite: runtime
- Agent access: read
- Confirmation: Existing permissions apply.
- Limits: Sidecar tabs, order and selection are independent per session, retained during navigation until project close or renderer reload. Chat and page tabs belong to the window and are not kept across a reload. Chat and its Sidecar sit side by side across a resizable dividing line. Tabs that are not on show release file subscriptions and terminal reads. Archived reviews remain read-only in a reachable file tab. Arrow keys move between tabs; Enter/Space chooses a tab. Delete closes the focused tab and Alt+Left/Right reorders it. Tabs cannot be dragged. Every tab can be closed. Closing the last Sidecar tab closes the Sidecar; closing the last chat or page tab shows a Code60 default page. Awareness can read only authorized open cached previews from the exact active file subscription, not arbitrary paths.
- Pages: `files`
- Settings sections: none
- Tools: none

## Terminal

- ID: `terminal`
- Status: shipped
- Purpose: Open one or more interactive shells as tabs in the chat's Sidecar, rooted in the selected agent's worktree or workspace directory.
- Access: Relay, project or worker chat → Chat Sidecar → New Tab or + menu → Terminal (or Command Palette → Open terminal)
- Prerequisite: none
- Agent access: human-only
- Confirmation: Human-only; agents cannot open, read, or write interactive terminals.
- Limits: Up to 16 concurrent PTY sessions; multiple terminal tabs may be opened per chat. Each is pinned to the opaque target it was opened for (worker worktree, open project root, or Relay/custom assistant workspace) and keeps its shell and scrollback alive across tab, chat and page switches until its tab closes. Closing its project, discarding its worktree, or shutting down the backend terminates owned sessions. Awareness exposes view metadata only, never terminal I/O.
- Pages: none
- Settings sections: none
- Tools: none

## Memory Recall

- ID: `memory-recall`
- Status: shipped
- Purpose: Inspect memories recorded as used by the displayed chat in a collapsed list of dispatched turns, each showing its memory count; select a memory to open its full details.
- Access: Relay, project or worker chat → Chat Sidecar → New Tab or + menu → Memory Recall
- Prerequisite: none
- Agent access: human-only
- Confirmation: Read-only; no retrieval or provider dispatch.
- Limits: Database-independent in Relay and its workers. At most one Memory Recall tab per chat. Reads only recorded IDs while visible; current saved records, not historical snapshots. Unavailable records and malformed recall notes are labelled. Editing and forgetting remain in Memories. Awareness exposes view metadata only, never memory contents.
- Pages: none
- Settings sections: none
- Tools: none

## Reviews

- ID: `reviews`
- Status: shipped
- Purpose: Inspect pinned revisions and captured worker changes through quiet change links; add exact saved code references to the existing composer.
- Access: Chat → files changed → read-only diff → select code → Add to chat; Changes → older snapshots
- Prerequisite: runtime
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: At most eight removable references per message. Corrections use normal chat. Historical evidence does not restore worker ownership; partial changes do not imply success.
- Pages: none
- Settings sections: none
- Tools: `code60_read_review`, `code60_address_feedback`

## Checkpoints and message Undo

- ID: `apply-undo`
- Status: shipped
- Purpose: Automatically checkpoint requests and merge each settled worker turn straight into the project folder; Undo restores covered files and rewinds conversation context without resending. Merges from concurrent chats take turns and are three-way, so none overwrites another; a conflict writes nothing and goes back to the orchestrator. A changes tag above the composer opens the Changes tab.
- Access: Chat → latest user message → Undo; project chat → changes tag above the composer → Chat Sidecar Changes tab
- Prerequisite: runtime
- Agent access: human-only
- Confirmation: Browser confirmation names request and targets, warns about replacing an unsent draft and direct-folder manual edits. Isolated conflicts block rather than overwrite newer edits.
- Limits: Zero-edit requests can rewind. The request, saved-code references and attached files return unsent. Direct-folder snapshots also rewind manual edits since their checkpoint; Git metadata and Code60 state are excluded. Direct preimages and current Undo reads allow 32 MiB total regular-file contents, 10,000 entries per folder and 64 directory levels; links are unsupported. Nested children share parent coverage; adding a parent after child execution needs a new request. Checkpoints have bounded 256 MiB storage; Undo keeps the newest 100 prior requests. Interrupted Undo requires explicit recovery, even without a live provider. No automatic commit or reversal of external effects. A merge is all or nothing per worker turn. A JSON file whose line merge fails merges by key, and array entries by id or path, when both sides are written as JSON.stringify writes them. A chat working tree saved by an earlier build lands in the project once when the chat loads; a conflict keeps its branch. Relay integrates into its target automatically.
- Pages: none
- Settings sections: none
- Tools: none
