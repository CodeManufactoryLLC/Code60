---
id: KB-REF-003
title: "Capabilities: Customization, Memory, and Settings"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Commands, System Prompts, model defaults, Memory, handoff, and Settings.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - customization
  - settings
  - reference
---

# Capabilities: Customization, Memory, and Settings

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Commands

- ID: `commands`
- Status: shipped
- Purpose: Use bundled or saved reusable prompts with a leading $name. Bundled commands: $create-command: Create a reusable $ command from your instructions. $plan: Propose a plan for your request and wait for your agreement. $catch-me-up: Explain the broader context and anything I may have missed. $big-picture: Step back from the details and reassess the value and approach. $pushback: Challenge your conclusion and re-evaluate the evidence. $simplify: Explain the current topic in simple, plain language.
- Access: Settings → Commands; project composer $ command picker; chat composer / agent suggestions
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: Saved names override bundled names. $ commands expand only in project orchestrator chats, not Relay or worker chats. They do not grant new execution authority. Relay cannot create commands. Reading never executes. /name is plain text. All chats suggest live agent commands on /.
- Pages: `commands`
- Settings sections: none
- Tools: `code60_create_command`

## System Prompts

- ID: `prompts`
- Status: shipped
- Purpose: Inspect all 41 internal prompts by canonical dotted ID and customize the 10 editable project, handoff, and utility templates.
- Access: Settings → System Prompts → filter by ID/name and Save, Discard changes, or Reset to default
- Prerequisite: database
- Agent access: read
- Confirmation: Existing permissions apply.
- Limits: Database overrides precede config and built-ins for the 10 editable templates. Safety wrappers, strict JSON schemas, built-in commands, and Relay/Custom Assistant prompts are read-only; Relay stays independent of project databases.
- Pages: `prompts`
- Settings sections: none
- Tools: none

## Global rules

- ID: `global-rules`
- Status: shipped
- Purpose: Write natural-language rules that Code60 sends to every agent, in every project.
- Access: Settings → Rules
- Prerequisite: none
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: One application-wide text of at most 8,000 characters. Sent at the start of each turn to Relay, Custom Assistants, project chats and their workers, and Scheduled Jobs. A change applies from the next turn of live and future sessions. The rules do not show in transcripts. The headless CLI and one-turn helpers such as chat titles do not receive the rules.
- Pages: none
- Settings sections: `rules`
- Tools: none

## Archive

- ID: `archive`
- Status: shipped
- Purpose: Restore or delete archived chats, campaigns and Custom Assistants.
- Access: Settings → Archive
- Prerequisite: none
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: Newest first, all projects; filter by project and search by name. Items of an archived campaign restore only with it; a missing project folder blocks restore. Delete is confirmed, cannot be undone, removes local records, files, worktrees and code60/ branches, and never touches GitHub. The only place that restores or deletes.
- Pages: none
- Settings sections: `archive`
- Tools: none

## Model and reasoning

- ID: `model-settings`
- Status: shipped
- Purpose: Switch model and reasoning between turns in a chat, and save confirmed role defaults for new sessions.
- Access: Chat or worker composer → Model. Settings → Providers → Clear beside a saved model default
- Prerequisite: provider
- Agent access: human-only
- Confirmation: Human selection only; no model-switching MCP tool. Main derives saved values from the owned session.
- Limits: Only settings advertised by the provider are available. Each build keeps its settings through repairs. If a choice is unavailable, the build waits. Chat changes require an idle connected session. Busy: Available after this turn; ended: Last reported; timeout: Model unconfirmed. Defaults apply only to new sessions, model first; unavailable values produce notes, never substitutes. Orchestrator covers Relay, project chats and Custom Assistants. Workers do not follow parent changes. No changes to helpers, automation or resumed sessions.
- Pages: none
- Settings sections: none
- Tools: none

## Memory

- ID: `memory`
- Status: shipped
- Purpose: Learn and recall scoped evidence when enabled, automatically and through explicit agent tools.
- Access: Settings → Memory; Settings → Data Viewer → Memories
- Prerequisite: none
- Agent access: existing-tools
- Confirmation: Promotion to global and forgetting ask the person through the confirmation port; a pinned record is refused before anyone is asked. Recording and correcting need no confirmation and stay visible as agent-reported in Settings → Memory.
- Limits: Memory Off disables learning, recall and writes. Session continuity stays on. Checkpoints try verified providers in order after startup, sign-in or quota failures. Each page gets 2 minutes without output and 5 minutes total. Stalled handoffs retry with smaller pages when possible. Awareness omits records. Relay, Custom Assistants and project chats can search, list, read, record, correct, promote and forget memories. Workers have no memory tools. Scope is fixed by conversation, project and global access. Agents cannot forget pinned records, pin, unpin, toggle Memory, change retention, reindex or forget a whole scope. Agent writes are credential-scrubbed, marked agent-reported and excluded from automatic extraction.
- Pages: `episodic-memory`, `memories`
- Settings sections: `memory`
- Tools: `code60_search_memories`, `code60_list_memories`, `code60_read_memory`, `code60_memory_status`, `code60_remember`, `code60_update_memory`, `code60_promote_memory`, `code60_forget_memory`

## Context handoff

- ID: `continuity`
- Status: shipped
- Purpose: Maintain bounded session continuity between turns and switch connected providers mid-chat from the composer provider logo in Relay, Custom Assistants, and project chats.
- Access: Chat composer → provider logo dropdown; automatic between-turn application lifecycle
- Prerequisite: provider
- Agent access: read
- Confirmation: Existing permissions apply.
- Limits: Mid-chat provider switching requires at least two connected providers and an idle, restored, or ended turn (disabled during an active turn); worker chats stay single-provider. Code60 starts and verifies the target provider before retiring the prior session, applies saved orchestrator model defaults, transfers running worker ownership, records an inline persisted handoff notice in the transcript, and injects a bounded deterministic summary on the next turn without changing the global primary provider. Automatic handoffs never restore permissions or replay dispatched work; independent of Memory On/Off.
- Pages: none
- Settings sections: none
- Tools: none

## Settings

- ID: `settings`
- Status: shipped
- Purpose: Choose Light, Dark or System, interface text size, signal colors, table defaults and keyboard shortcuts. Table defaults start at Low density (Carbon 64px rows), with row, column and heading lines off. Ids, paths, revisions and secondary times start hidden in the Sessions, Memories, Logs, Events and Worktrees tables until shown in a table's settings. Saved table settings retain their column order, visibility and density. Apply saves the draft, including a Reset to defaults. Cancel or Escape discards it. Browser-native window management is outside Code60.
- Access: Settings → About, Appearance, Auto-Approve, Auto-Refresh, Keyboard Shortcuts, Table Defaults or Text, Workspace → Color theme; Mod+/ or ? lists every shortcut
- Prerequisite: none
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: Project and conversation disclosures retain their own state. System follows the operating system. Appearance saves Code60, Dune, Fjord, Green Copper, Kiro, Sunday Times (light) or Midnight (dark) per mode in this browser. The Accent color picker overrides both until reset. Legacy decorative preferences remain stored. Keyboard Shortcuts rebinds, removes or resets any shortcut (Change, then press keys; a clash offers Replace) and imports or exports JSON; the keymap is saved in desktop preferences for browser and desktop app. Mod is Cmd on macOS and Ctrl elsewhere; Mod+K shows Relay in the left sidebar and Mod+Shift+P Commands, custom keys kept; pages open with G then a letter within a second; plain letters never act while typing in a field, editor or terminal; keys a browser keeps, such as Mod+N, need the desktop app; Enter, arrows and Escape cannot be rebound.
- Pages: `apps`, `openspec`, `advanced`, `decision-model`, `experiments`, `contributor-tools`, `clone-code60`, `settings`, `system`
- Settings sections: `appearance`, `keyboard-shortcuts`, `table-defaults`, `text`, `polling-settings`, `about`
- Tools: none

## TokenVision

- ID: `token-vision`
- Status: shipped
- Purpose: Show AI-generated text (assistant messages, thoughts and memories) in the Oxanium font, in a color you choose for light and dark mode.
- Access: Settings → TokenVision
- Prerequisite: none
- Agent access: human-only
- Confirmation: Turn on the switch, then pick a color for light mode and one for dark mode. Reset returns a mode to the theme-color shade.
- Limits: Off by default. Local to this browser or app window and saved there; nothing is sent to the backend. Oxanium is bundled with the app. With no color chosen for a color scheme, the text uses a shade of the current theme color. Changes only how text is displayed; agents cannot read or change it.
- Pages: `token-vision`
- Settings sections: none
- Tools: none
