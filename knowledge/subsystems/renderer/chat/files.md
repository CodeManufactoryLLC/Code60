---
id: KB-SUB-025
title: File Explorer and Previews
domain: subsystems
kind: subsystem
status: active
summary: Carbon tree behavior, chat roots, file routing, local Monaco previews, polling visibility and hidden-file preferences.
updated: 2026-12-28
code_refs:
  - src/renderer/files.tsx
  - src/renderer/carbon/tree.tsx
  - src/renderer/file-tabs.ts
  - src/renderer/file-panel.tsx
  - src/renderer/monaco-runtime.ts
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - files
---

# File Explorer and Previews

## Trees and previews

Use the shared `CarbonTree` in `carbon/tree.tsx` and read-only Monaco inspector. Wrap Carbon
`TreeView` in controllable mode for File Explorer (`xs`, double-click or Enter opens a file) and
the host folder picker (`sm`). Keep chevron or double-click toggles, Alt-click recursion,
type-ahead and `*` in pure `TreeController`. Share project selector tokens through
`carbon/tree.scss`.

Follow the [Monaco CSP boundary](../../../../src/renderer/AGENTS.md#browser-and-data-boundaries).
Resolve preview colors from theme tokens including System. Keep filenames and code
case-preserving. Use borderless surfaces with `--chat-neutral` fill, neutral selection and blue
hover.

## Context and routing

Scope reads through `setFileContext` and the backend Files poll source. Always open the chat's own
project root or [explicit Relay target](relay-ui.md#files-and-reviews). Never select a worktree or
private orchestration root. Offer Open project when absent. No standalone Files page.

Route legacy Files, palette and Browse project files through Chat to the Sidecar Explorer
(`{ type: "browse" }`). Search sources and review revisions select or open their own file tabs. The
changes tag and Open terminal show Changes and Terminal. Never route these to the main strip.

## Tab state and reads

Follow [Sidecar tab behavior](tabs-and-sidecar.md#chat-sidecar). Keep one Explorer and deduplicate
files by relative path and source, with separate revisions and proposals. Give file tabs Close
buttons. Support Arrow/Home/End focus and explicit Enter/Space selection.

Retain renderer-only view, entries, active tab, terminal, order, drafts, editor scroll and
selection in each chat outside page navigation. Hide inactive panels. Clear stale selections and
retire state on owning project or database replacement and reload. Request filesystem context and
polling visibility only for the visible Explorer or project file. Read terminals only when shown.
Read Changes and Memory Recall only for visible consumers. Discard stale reads.

## Hidden files

The Show hidden files option belongs only in the modal opened by the settings icon beside the
Explorer title. Apply immediately. Escape or Done closes and restores trigger focus. Dismiss on
workspace, page or tab change and panel hide. Omit Reveal in Files from previews.
