---
id: KB-SUB-013
title: Controls, Tooltips and Typography
domain: subsystems
kind: subsystem
status: active
summary: Icon actions, tooltip cleanup, combobox scrolling, modal gutters, contrast and saved font choices.
updated: 2026-12-28
code_refs:
  - src/renderer/icons.tsx
  - src/renderer/styles/accessibility.css
  - src/renderer/typography.ts
  - src/renderer/appearance.ts
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - controls
---

# Controls, Tooltips and Typography

## Icon actions

Give independent icon actions the shared `icon-button` class. Keep them borderless, shadowless and
unfilled at rest, on hover, on press and when disabled. Highlight the glyph on hover or focus
while preserving the [keyboard focus
line](../../../src/renderer/AGENTS.md#interaction-and-accessibility), hit targets, accessible
labels and disabled semantics. Decorative icons in labelled buttons, rows and menus inherit their
parent's state. Close, add and drag remain separate controls inside tabs and rows.

Use 16px Carbon icons from `icons.tsx` (`Icon` in DOM and SVG controls) in place of text glyphs.
Preserve [provider marks](sidebar.md#provider-artwork). Use `statusSpec` labels for run states,
with icons outside the left sidebar. Nothing blinks. Dim disabled controls with solid borders,
without hatching or dashed outlines. Unavailable sidebar destinations use muted labels without
outlines. Keep radio markers and status dots circular. Retain On/Off labels for switches.

## Toolbars and tooltips

Page and table toolbars use borderless Carbon icon actions (`icon-button`) with accessible labels
that the shared tooltip displays. Keep a native select as the accessible control behind the
Columns glyph. Active saved/column filters appear as removable chips. Server-paged tables use the
shared `TablePager`. Preserve handlers, disabled states, feedback and accessible names for Memory
Refresh, About Copy version info and Reset text.

Follow [`UX-4.2.1` through `UX-4.2.5`](../../governance/ui-ux-standards.md#42-tooltips) and
[`UX-3.2.6`](../../governance/ui-ux-standards.md#32-modals-status-indicators-and-copy). Preserve
accessible non-interactive setting descriptions, `aria-describedby` IDs, action tooltips and
status icons. Snapshot ancestor scroll positions at hover or focus. Ignore queued notifications
for unchanged positions, dismiss on actual scrolling and clean up on Escape, press, leave or loss
of focus, including pending reveals.

## Comboboxes

Keep optional trigger refs and keyboard handlers, list labels and empty placeholders. Scroll only
the popup list to its highlight on opening or highlight changes, accounting for scale and
oversized rows. Preserve manual scrolling across unrelated streamed updates. Never scroll the page
or trigger anchor-movement dismissal.

## Scrollbars and modals

Apply [`UX-1.1.2`](../../governance/ui-ux-standards.md#11-workspace-chrome-and-spatial-density) in
both themes and forced colors. Keep stable vertical gutters beside native overflow declarations
and reset on clipped frames. Reserve horizontal scrollbar height for strips and code and table
blocks. Preserve keyboard scrolling and leave overlay scrollbars to Monaco. Keep bars subtle with
stronger hover contrast and system colors when forced.

Modal shells and body panes use auto gutters to avoid empty right strips while preserving stable
content width. Keep compact equal side padding and border-box sizing without adding outer padding
to zero-padding layouts. Preserve focus, Escape, busy guards, live themes and forced colors. The
full-screen splash is separate.

## Typography and contrast

Keep Light, Dark and System appearance, saved signal colors and migration markers. System is the
default and follows OS changes until explicitly overridden. The header theme selector is
human-only and shares the saved Settings choice. Changing it leaves navigation, history, worker
execution and drafts alone. Maintain 4.5:1 text contrast and 3:1 control and focus
edges, with distinct hover and selection. Use system surfaces, text and edges without decorative
shadows in forced colors. Respect reduced motion.

Keep the seven independent text roles and their CSS properties in `typography.ts`. The saved role
model defaults page and card titles to Space Grotesk Bold at 16px and 22px respectively. Use the
Carbon shell's bundled IBM Plex Sans for productive typography. Preserve Regular body and chat
text, Semibold controls and table headings, local Light (300) normal and italic faces, sentence
case by default and 8–64px saved sizes. Navigation defaults to 15px and other buttons to 13px. An
explicit Button Text size, even 13px, sets both. Reset restores the separate defaults. Preserve
role choices and migration markers without another reset. Never hard-code selected-state weight
changes. Preserve case and monospace for code and diffs. Bundle fonts and their licenses locally
with `font-src 'self'`.

Offer Scientifica as a locally bundled Text typeface (regular, bold and italic) with its upstream
license and asset hashes. OCR-A is removed. Stale saved OCR-A choices fall back through the
existing validated role-default behavior without resetting other saved typography settings or
migration markers.
