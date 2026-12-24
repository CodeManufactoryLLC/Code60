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
- Purpose: Open pages through the header icons, the chat history sidebar, the Settings list or Back and Forward.
- Access: Header → Projects, Search and Settings icons; chat history sidebar (Hide sidebar / Show sidebar beside Back / Forward); Settings list (Home before a database is connected); workspace header → Back / Forward
- Prerequisite: none
- Agent access: human-only
- Confirmation: No confirmation; navigation only.
- Limits: There is no navigation column. Chats is the start page once a database is connected. The chat history (search, New chat, campaigns, Relay, Custom Assistants and projects) is the left sidebar beside every page except Mission Control, which has its own; it is open by default, including after an upgrade, and only Hide sidebar beside Back and Forward (or its shortcut) closes it. The browser remembers the choice. Below 42rem it lies over the page. Projects opens from its header icon. Settings lists its sections and the pages the retired System page listed (Codebase Index, Data Viewer, Debugger, Health Check, Maintenance, Memory, Schedules, Services, Usage); the old System link opens Settings. Skip to main content moves focus past the header. Conversations keep their own actions in Chat History. Projects, Search, Ask (Mod+K, Relay on any page), Commands (Mod+Shift+P), Workspace and Settings are in the header. Returning browsers restore a validated view of the active database, with Chats as the fallback. Restoring a view never sends a request or grants approval.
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
- Purpose: Browse files and bounded read-only previews in tabs owned by the individual chat or worker session. A tab strip over the conversation lists the chats open in the window, then the shown chat's documents. A document tab fills the work area in the chat's place; the chat's tab, or choosing a chat in the history, brings the chat back. A plain choice in the history reuses the one preview chat tab; a double-click keeps the tab, and a Ctrl, Command or middle click opens the chat in a new tab. Select a tree row with one click. Double-click or press Enter to open a file or toggle a folder; the chevron also toggles it. New tab offers File Explorer, Changes and Memory Recall, and a terminal where the chat has one.
- Access: Chat → tab strip over the conversation → a document tab, or New tab
- Prerequisite: runtime
- Agent access: read
- Confirmation: Existing permissions apply.
- Limits: Tab sets, order and selection are independent per session for documents, retained during navigation until project close or renderer reload. Chat tabs belong to the window and are not kept across a reload. One thing fills the work area at a time: a chat and a document are not shown side by side. Documents that are not on show release file subscriptions. Archived reviews remain read-only in a reachable tab. Arrow keys/Home/End move between tabs; Enter/Space chooses. Delete closes the focused tab and Alt+Left/Right reorders it among its own kind. Tabs cannot be dragged. Every document tab can be closed; the last chat tab cannot. Closing the final document brings the chat back. A new tab loads nothing until a choice is made in it. Awareness can read only authorized open cached previews from the exact active file subscription, not arbitrary paths.
- Pages: `files`
- Settings sections: none
- Tools: none

## Terminal

- ID: `terminal`
- Status: shipped
- Purpose: Open an interactive shell as a document tab of the chat, rooted in the selected agent's worktree or workspace directory.
- Access: Relay, project or worker chat → tab strip over the conversation → New tab → Open Terminal (or Command Palette → Open terminal)
- Prerequisite: none
- Agent access: human-only
- Confirmation: Human-only; agents cannot open, read, or write interactive terminals.
- Limits: Up to 16 concurrent PTY sessions. Each tab is pinned to the opaque target it was opened for (worker worktree, open project root, or Relay/custom assistant workspace) and keeps its shell and scrollback alive across tab, panel, and page switches. Closing a tab, closing its project, discarding its worktree, or shutting down the backend terminates owned sessions. Awareness exposes tab metadata only, never terminal I/O.
- Pages: none
- Settings sections: none
- Tools: none

## Memory Recall

- ID: `memory-recall`
- Status: shipped
- Purpose: Inspect memories recorded as used by the displayed chat in a collapsed list of dispatched turns, each showing its memory count; select a memory to open its full details.
- Access: Relay, project or worker chat → tab strip over the conversation → New tab → Open Memory Recall
- Prerequisite: none
- Agent access: human-only
- Confirmation: Read-only; no retrieval or provider dispatch.
- Limits: Database-independent in Relay and its workers. Reads only recorded IDs while visible; current saved records, not historical snapshots. Unavailable records and malformed recall notes are labelled. Editing and forgetting remain in Memories. Awareness exposes tab metadata only, never memory contents.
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
- Access: Chat → latest user message → Undo; project chat → changes tag above the composer → Changes tab
- Prerequisite: runtime
- Agent access: human-only
- Confirmation: Browser confirmation names request and targets, warns about replacing an unsent draft and direct-folder manual edits. Isolated conflicts block rather than overwrite newer edits.
- Limits: Zero-edit requests can rewind. The request, saved-code references and attached files return unsent. Direct-folder snapshots also rewind manual edits since their checkpoint; Git metadata and Code60 state are excluded. Direct preimages and current Undo reads allow 32 MiB total regular-file contents, 10,000 entries per folder and 64 directory levels; links are unsupported. Nested children share parent coverage; adding a parent after child execution needs a new request. Checkpoints have bounded 256 MiB storage; Undo keeps the newest 100 prior requests. Interrupted Undo requires explicit recovery, even without a live provider. No automatic commit or reversal of external effects. A merge is all or nothing per worker turn. A JSON file whose line merge fails merges by key, and array entries by id or path, when both sides are written as JSON.stringify writes them. A chat working tree saved by an earlier build lands in the project once when the chat loads; a conflict keeps its branch. Relay integrates into its target automatically.
- Pages: none
- Settings sections: none
- Tools: none
