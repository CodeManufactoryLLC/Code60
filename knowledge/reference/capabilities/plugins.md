---
id: KB-REF-020
title: "Capabilities: Plugins"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Settings → Plugins, which switches first-party plugins on and off (KB-ARCH-015).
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
- Limits: Lists every plugin that ships with this version of Code60 (Project Tasks); Code60 does not install plugins from anywhere else. Choices are saved in the desktop preferences, not the database, so they apply to every database. A switched-off plugin's page leaves the sidebar, Home and Commands, and its requests are refused; its saved data stays in the database and returns when it is switched on again. No agent or MCP access.
- Pages: none
- Settings sections: `plugins`
- Tools: none
