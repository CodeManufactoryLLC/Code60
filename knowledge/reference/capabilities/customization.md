---
id: KB-REF-003
title: "Capabilities: Customization, Memory, and Settings"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Commands, System Prompts, Configurations, model defaults, Memory, handoff, and Settings.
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
- Purpose: Use bundled or saved reusable prompts with a leading $name. Bundled commands: $create-command: Create a reusable $ command from your instructions. $plan: Propose a plan for your request and wait for Code60 acceptance. $business-evaluation: Plan an evidence-based business evaluation, then wait for Code60 acceptance. $catch-me-up: Explain the broader context and anything I may have missed. $big-picture: Step back from the details and reassess the value and approach. $pushback: Challenge your conclusion and re-evaluate the evidence. $simplify: Explain the current topic in simple, plain language.
- Access: Prompts → Commands (also Apps → Commands); project composer / or $ command picker
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: Choose a slash suggestion to insert its $name token, then add arguments. An unselected /name is plain text. Saved names override bundled names. Commands expand only in project orchestrator chats, not Relay or worker chats. Conversation commands do not grant new execution authority. Relay has no command creation tool; reading never executes.
- Pages: `commands`
- Settings sections: none
- Tools: `code60_create_command`

## System Prompts

- ID: `prompts`
- Status: shipped
- Purpose: Inspect all 41 internal prompts by canonical dotted ID and customize the 10 editable project, handoff, and utility templates.
- Access: Prompts → System Prompts (also Apps → System Prompts) → filter by ID/name and Save, Discard changes, or Reset to default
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
- Limits: One application-wide text of at most 8,000 characters. Sent at the start of each turn to Relay, Custom Assistants, project chats and their workers, Scheduled Jobs, and Workflow workers and verifiers. A change applies from the next turn of live and future sessions. The rules do not show in transcripts. The headless CLI and one-turn helpers such as chat titles do not receive the rules.
- Pages: none
- Settings sections: `rules`
- Tools: none

## Saved configurations

- ID: `configurations`
- Status: shipped
- Purpose: Reuse saved run settings.
- Access: System → Data Viewer → Configurations
- Prerequisite: database
- Agent access: read
- Confirmation: Existing permissions apply.
- Limits: Saved settings are not live provider health.
- Pages: `configurations`
- Settings sections: none
- Tools: `code60_read_configurations`, `code60_search_configurations`

## Model and reasoning

- ID: `model-settings`
- Status: shipped
- Purpose: Switch connector-advertised model and reasoning settings between turns and save confirmed role defaults for new sessions.
- Access: Chat or worker composer → Model; Integrations → Providers → Clear beside a saved model default
- Prerequisite: provider
- Agent access: human-only
- Confirmation: Human selection only; no model-switching MCP tool. Main derives saved values from the owned session.
- Limits: Idle connected sessions only; choices depend on the connector. Busy: Available after this turn; ended: Last reported; timeout: Model unconfirmed. Defaults apply only to new sessions, model first; unavailable values produce notes, never substitutes. Orchestrator covers Relay, project chats and Custom Assistants. Workers do not follow parent changes. No changes to helpers, automation or resumed sessions.
- Pages: none
- Settings sections: none
- Tools: none

## Memory

- ID: `memory`
- Status: shipped
- Purpose: Learn and recall scoped evidence when enabled, automatically and through explicit agent tools.
- Access: Knowledge → Memory (also Apps → Memory); System → Data Viewer → Memories
- Prerequisite: none
- Agent access: existing-tools
- Confirmation: Promotion to global and forgetting ask the person through the confirmation port; a pinned record is refused before anyone is asked. Recording and correcting need no confirmation and stay visible as agent-reported in Knowledge → Memory.
- Limits: Memory Off disables learning/recall and every memory write tool, not session-local continuity. No memory records exposed through awareness. Relay, Custom Assistants and project chats may search, list, read, record, correct, promote and forget memories; workers receive no memory tools. Scope is derived from the calling conversation, never from tool arguments: an agent reaches its own conversation, its project and global records only. An agent cannot forget a pinned record, cannot pin or unpin one, and cannot change Memory On/Off, retention, reindexing or whole-scope forgetting. Agent writes are recorded as agent-reported and credential-scrubbed, and an explicit memory is excluded from automatic extraction.
- Pages: `memories`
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
- Purpose: Choose Light, Dark or System, interface text size, signal colors, table defaults and keyboard shortcuts. Table defaults start at Low density (Carbon 64px rows), with row, column and heading lines off. Saved table settings retain their column order, visibility and density. Apply saves the draft, including a Reset to defaults. Cancel or Escape discards it. Browser-native window management is outside Code60.
- Access: Settings → About, Appearance, Auto-Approve, Auto-Refresh, Keyboard Shortcuts, Table Defaults or Text, Workspace → Color theme; Mod+/ or ? lists every shortcut
- Prerequisite: none
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: Navigation groups expand or collapse independently. Project and conversation disclosures retain their own state. System follows the operating system. In Appearance, use the Accent color picker to change the default verdigris or reset it. This browser remembers the accent across light and dark themes. Legacy decorative preferences remain stored. Keyboard Shortcuts rebinds, removes or resets any app shortcut (Change, then press keys; a clash offers Replace) and imports or exports them as JSON; the keymap is saved in desktop preferences and shared by the browser and desktop app. Mod is Cmd on macOS and Ctrl elsewhere; pages open with G then a letter within one second; plain letters never act while typing in a field, editor or terminal; keys a browser keeps, such as Mod+N, work only in the desktop app; Enter, arrows and Escape cannot be rebound.
- Pages: `apps`, `advanced`, `experiments`, `settings`
- Settings sections: `appearance`, `keyboard-shortcuts`, `table-defaults`, `text`, `polling-settings`, `about`
- Tools: none

## TokenVision

- ID: `token-vision`
- Status: shipped
- Purpose: Show AI-generated text (assistant messages, thoughts, plans, workflow text and memories) in the Oxanium font, in a color you choose for light and dark mode.
- Access: Experiments → TokenVision
- Prerequisite: none
- Agent access: human-only
- Confirmation: Turn on the switch, then pick a color for light mode and one for dark mode. Reset returns a mode to the theme-color shade.
- Limits: Off by default. Local to this browser or app window and saved there; nothing is sent to the backend. Oxanium is bundled with the app. With no color chosen for a color scheme, the text uses a shade of the current theme color. Changes only how text is displayed; agents cannot read or change it.
- Pages: `token-vision`
- Settings sections: none
- Tools: none
