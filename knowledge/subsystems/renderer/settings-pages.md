---
id: KB-SUB-015
title: Settings, Services and Remote Access
domain: subsystems
kind: subsystem
status: active
summary: Settings forms, preferences, polling, backend service status, pairing, updates, About and Mission Control.
updated: 2026-12-28
code_refs:
  - src/renderer/settings-page.tsx
  - src/renderer/system-manager.tsx
  - src/renderer/web-server.tsx
  - src/renderer/updates.tsx
  - src/renderer/mission-control-workbench.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - settings-pages
---

# Settings, Services and Remote Access

## Settings pages

Keep the database notice in one compact status row with its connect action. Use the [Settings
list](navigation.md#primary-sidebar) for Appearance, Table defaults, Text, Polling, Auto-Refresh,
Updates, About and other destinations. Preserve non-native preferences and navigation artwork.
Keep Settings last without a bottom spacer. Remember disclosures, reveal external destinations and
support arrow-key navigation without changing the active page on collapse. The retired Advanced,
Experiments and Contributor Tools IDs lead to Settings, Episodic Memory to Memories.

Anchor settings to the page heading. Use `SettingsHeader` with the specific page name as sole
title at the shared upper-left inset, optional tip and page-wide actions. Keep rows and fields
inside bordered `SettingsCard` rows or `settings-group` cards. Use `segmented` for short exclusive
choices. Validate Carbon fields after interaction, with one primary action per form. Use
[accessible descriptions](controls.md#toolbars-and-tooltips) for consequences without paragraphs
or restating controls.

All Settings pages use 10px card corners through `--settings-card-radius`, including shared cards
and fieldset groups. Table defaults uses a 5px High/Medium/Low selector, with 4px inner end
corners to follow its 1px border. Keep other segmented groups unchanged and preserve focus
outlines.

Polling settings retain the normal 640px centered reading column even inside the
database-dependent fieldset. Preserve that fieldset's disabled semantics.

## Services

Label the backend “Backend Service” and read typed installation and live scheduler status. Native
lifecycle management stays in the local CLI. Keep live job pause, recovery and cancel controls.
Refresh after actions, defer hidden reads, coalesce requests and reject stale responses.

## Remote Access

Remote Access (Beta) is a database- and provider-independent Settings destination, also reachable
from the unconfigured splash. Use `PageTitle` and one group for switch, status, URL and pairing
controls without a Help section. Only the controlling localhost page may manage access. LAN pages
show read-only status. Keep codes in visible-page memory and clear them on owner, URL or
visibility changes. Use shared cryptographic ID and clipboard helpers on HTTP origins. Never
expose Vite or authentication in links.

## Updates and About

Follow the [browser's update
boundary](../../../src/renderer/AGENTS.md#browser-and-data-boundaries). Show manual npm
installation and backend repair instructions.

About shows the configured embedding identity, revision, dimensions and precision from the backend.
Include the installed ONNX Runtime package name and version, CPU execution details and Copy version
info. Do not initialize inference to show About.

## Mission Control

Mission Control is a workbench of tabbed panel groups. Keep the layout tree, presets, geometry,
resize, dock and menu rules pure (`mission-control-layout.ts`, `mission-control-geometry.ts`,
`mission-control-workbench-actions.ts`). Render every panel once in a flat keyed list placed by
computed rectangles, so moving, splitting or maximizing never remounts a panel (the relay terminal
keeps its session). Keep Terminal and Heartbeat single-instance. Load Monaco's internal Sash only
on demand through `monaco-sash.ts`. Keep sash bookkeeping in `mission-control-sashes.ts`. Give
each sash the window-splitter role and keys, and keep a keyboard path for every drag. Fetch each
time window in use once through `MissionControlData`.
