---
id: KB-REF-020
title: "Capabilities: Plugins"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Settings → Plugins, which switches first-party plugins on and off (KB-ARCH-015), and the OpenSpec plugin.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - plugins
  - settings
  - reference
---

# Capabilities: Plugins

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Plugins

- ID: `plugins`
- Status: shipped
- Purpose: Turn first-party plugins on or off. Plugins are features built into Code60 that can be switched off as a unit.
- Access: Settings → Plugins → the switch beside each plugin
- Prerequisite: none
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: Lists every plugin that ships with this version of Code60 (Project Tasks, OpenSpec); Code60 does not install plugins from anywhere else. Choices are saved in the desktop preferences, not the database, so they apply to every database. A switched-off plugin's page leaves the sidebar, Home and Commands, and its requests are refused; its saved data stays in the database and returns when it is switched on again. No agent or MCP access.
- Pages: none
- Settings sections: `plugins`
- Tools: none

## OpenSpec

- ID: `openspec`
- Status: shipped
- Purpose: Browse a project's OpenSpec folder: active changes with task progress, each change's proposal, design, tasks and spec deltas, the main specs with their requirements and scenarios, and archived changes. Validate, archive and create changes with your own openspec command.
- Access: Sidebar → Apps → OpenSpec; choose Changes, Specs or Archive; select a change or spec for its details; New change; a change's Validate or Archive; More actions → Refresh or Validate all
- Prerequisite: database
- Agent access: human-only
- Confirmation: Archiving a change requires browser confirmation.
- Limits: Reads the openspec folder of an open or recent project, the same projects Projects lists; a worktree opened as a project shows that worktree's copy. Browsing never changes files. Symbolic links are not followed. Files over 256 KB are skipped and each list stops at 500 entries. Markdown is shown without raw HTML or remote images, and links open only after browser confirmation. The view does not watch files; use Refresh after editing them. Validate, Archive and New change run the openspec command found on PATH in the project folder (tested with 1.14.2; Code60 never installs it), one at a time, for up to 60 seconds each, with telemetry turned off; without it they stay disabled with install instructions. Archive moves the change to changes/archive and applies its spec changes to the main specs. No agent or MCP access.
- Pages: `openspec`
- Settings sections: none
- Tools: none
