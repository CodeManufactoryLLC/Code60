---
id: KB-REF-001
title: "Capabilities: Orchestration and Chat"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Relay, Custom Assistants, Projects, Workers, auto-approval, activity display, and file attachments. The Projects page of specs is under Plugins (KB-REF-020).
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - orchestration
  - chat
  - reference
---

# Capabilities: Orchestration and Chat

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Relay

- ID: `relay`
- Status: shipped
- Purpose: Application-wide orchestration across explicit targets. The embedded Carbon prompt line opens the selected Code60 thread. Enter sends and Shift+Enter adds a line; during a turn Enter queues and Cmd/Ctrl+Enter sends now. Stop targets the current turn and holds the queue. The conversation is preserved across restarts: scrolling up loads earlier saved messages above the live ones. Relay is the one assistant: it has every Code60 tool a project chat has, naming a known project's folder for spec, Workflow, GitHub and table tools. Relay alone answers for each Factory's result: it approves written specs, queues, continues, moves back to Ready, pulls now and answers waiting builds, with the page's checks. In the Ask drawer on a spec or workflow page, each message carries that page as a tag above the message field that you can remove; what only you may do (a Factory's switch and settings, a permission request's choices) stays on the page.
- Access: Sidebar → Chats, or header → Ask (Mod+K)
- Prerequisite: provider
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: Requires explicit target and direct/worktree mode; selection and history grant no authority. Scroll-back reads 50 saved messages per page and shows at most the latest 500; older messages stay on disk.
- Pages: none
- Settings sections: none
- Tools: none

## Custom Assistants

- ID: `custom-agents`
- Status: shipped
- Purpose: Create personas: application-wide assistants with special instructions, Relay's tools and one persistent conversation each.
- Access: Sidebar → Chats → Custom Assistants → New Assistant; assistant row → Actions → Edit or Archive; Archived Assistants → row → Restore
- Prerequisite: none
- Agent access: human-only
- Confirmation: Archiving requires browser confirmation, stops only the assistant and preserves history.
- Limits: Up to 64 assistants, 120-character names and 32,000-character instructions. Shared verified provider required for chat. Independent histories, workspaces, workers and memory scope; no automatic task resumption. Stop the assistant and its workers before editing. Edits refresh provider context on next human Send, preserving history. No management MCP tools.
- Pages: `custom-agents`, `assistants`
- Settings sections: none
- Tools: none

## Projects

- ID: `projects`
- Status: shipped
- Purpose: Retain independent project workspaces and conversations. New Session starts a project-bound chat.
- Access: Chat History → Projects → Add Project, Chat History → New chat (Open Project Folder, New Session, Stop project work, Forget), Commands → Open project, or Commands → Open project: a stored project
- Prerequisite: database
- Agent access: read
- Confirmation: Open database… and New database… open the host chooser directly, at the default Code60 databases directory when contained in configured roots. The authenticated host folder chooser is a standard Carbon tree view. It opens at the remembered parent folder of the last opened project (or the sole healthy workspace root) with that location expanded; workspace roots are its top-level entries, folders load when opened, and a long folder offers Show more. Select a folder and choose it (or select a database file to open it), and use New folder to create a folder inside the selected one; dotfolders are hidden for folder selection. Repository choosers (Workflows, Scheduled Jobs and Codebase Index) use the same tree but choose only Git repository roots; any other folder shows Not a Git repository. Directory symlinks within configured roots traverse safely with TOCTOU checks; out-of-root symlinks and unavailable roots appear disabled with the reason as a tooltip. Code60 internal state/data directories and .git folders are hard-blocked; choosing $HOME, /, or sensitive credential/system folders asks for explicit confirmation before opening. OS EPERM/EACCES errors surface the actionable macOS Privacy & Security or POSIX guidance. Opening a closed project from Search shows a confirmation with the exact path, Git worktree readiness, non-sandbox execution notice, .mcp.json presence, and an option to turn off auto-approve before opening. Stop project work requires the Stop project work confirmation; cancelling leaves work running. Forget asks for its own Forget project confirmation naming the folder; cancelling keeps the project open and listed.
- Limits: Opening a project is a human action; opening never initializes Git. Manually opening a project with no existing chats starts its first project session (startup restore does not auto-start chats). Archiving the last displayed project chat returns to Relay without creating a replacement. New Session explicitly creates an additional chat. Project chat auto-names are limited to 19 characters. Manual names and existing titles are unchanged. Stop project work stops project work and Relay workers in that folder, pauses replacement for that task/target and keeps the project open. Other folders continue. Forget stops the project's project-owned work, closes its terminals and removes the project from Code60; its folder, saved chats and runs are kept, and Add Project brings it back. Every Open or Add Project control opens the host folder tree directly, including during active runs. Stored projects appear in Commands, most recently opened first, as Open project and Forget project, with Forget all projects behind a confirmation. Relay, Custom Assistant chats, project chats, and workers are listed in Carbon's Chat History panel beside the navigation sidebar, alongside a Projects header with Add Project.
- Pages: `chat`
- Settings sections: none
- Tools: none

## Workers

- ID: `workers`
- Status: shipped
- Purpose: Delegate and follow up with owned coding agents; replies typed during a turn queue or send now.
- Access: Chat, existing worker tools, and System → Data Viewer → Sessions
- Prerequisite: capacity
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: Sessions lists every loaded project's workers and Relay's, with a project filter; New agent session asks for its project. Project workers require Git isolation with an initial commit; project chats set up Git with code60_setup_git. Idle workers use capacity. Project chats, Relay and Custom Assistants may dispatch a worktree worker with exploratory: its changes go to its own review and are never integrated automatically, and it never holds back other workers. Exploratory is refused in direct mode, and a project chat cannot mix exploratory and merged workers in one review. A worker silent for 10 minutes mid-turn, or with a permission request unanswered for 5, is reported once per turn to its owner.
- Pages: none
- Settings sections: none
- Tools: `code60_get_context`, `code60_setup_git`, `code60_dispatch_agent`, `code60_list_agents`, `code60_read_agent`, `code60_send_agent`, `code60_cancel_agent`, `code60_finish_agent`, `code60_stop_agent`, `code60_resume_agent`

## Code60 auto-approval

- ID: `orchestration-permissions`
- Status: shipped
- Purpose: Choose whether to review each permission request from Relay, Custom Assistants, project chats and their workers, and separately agents' GitHub changes.
- Access: Settings → Auto-Approve
- Prerequisite: none
- Agent access: human-only
- Confirmation: When off, choose Allow once, Allow for this session (exact repeats only) or Deny in the requesting conversation. The Workspace approval count opens a waiting conversation, including archived project chats with a pending request.
- Limits: Defaults on. Changes apply to new ACP requests in live and future sessions. Pending requests still need an answer. Manual runs and scheduled automations have separate policies. A GitHub switch defaults off; the trust prompt's opt-out sets both off.
- Pages: none
- Settings sections: `auto-approve`
- Tools: none

## Activity display

- ID: `activity`
- Status: shipped
- Purpose: Show the orchestrator's current step beside the transcript and spotlight working conversation and worker names, including custom assistants and Relay.
- Access: Chat transcript activity line and left navigation names
- Prerequisite: runtime
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: Presentation only; reports never change work or permissions. Sidebar names follow live connection, work and worker-monitoring states; approval, stopping, idle and saved entries stay static. Hidden views, reduced motion and forced colors disable the spotlight.
- Pages: none
- Settings sections: none
- Tools: `code60_get_activity_context`, `code60_report_activity`

## Chat file attachments

- ID: `chat-attachments`
- Status: shipped
- Purpose: Attach local text or code files to a project chat or Relay message; their text is delivered as labeled untrusted file content.
- Access: Chat composer → bottom left → Attach files (paperclip)
- Prerequisite: runtime
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: UTF-8 text only (no images or binary). At most eight attachments per message, files and saved code references combined, and 8,000 characters per file; larger, empty or non-text files are refused by name, never truncated. Text is read once when chosen and kept with the draft until Send, Remove or app restart. Only the file name and text are sent; local paths never leave the picker. History shows attached file names. Undo returns attached files unsent.
- Pages: none
- Settings sections: none
- Tools: none
