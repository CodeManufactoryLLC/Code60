---
id: KB-SUB-014
title: Tables and Data Viewer
domain: subsystems
kind: subsystem
status: active
summary: Selection, paging, saved filters, table appearance drafts, Data Viewer destinations and retained log reads.
updated: 2026-12-28
code_refs:
  - src/renderer/data-table.tsx
  - src/renderer/table-settings.tsx
  - src/renderer/table-view.ts
  - src/renderer/saved-filters.ts
  - src/renderer/logs.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - tables
---

# Tables and Data Viewer

## Selection and filters

Use `DataTable` from `data-table.tsx` for shared search, header filters, add row and per-table
settings. Never inject styles or weaken the Content Security Policy for a table or its preview.
Preserve session ID selection across sorting and updates. Click a row or press Enter in
a cell to open the chat. The Actions cell opens its keyboard-reachable session menu instead.

Save preferences by stable column ID through `useTableView`. Keep ad hoc column filters in memory.
Persist named definitions and one active selection per table and database/project through
`saved-filters.ts`. Keep incompatible definitions visible and unapplied. Declare filter types
explicitly so empty tables retain their meaning. See [toolbar
controls](controls.md#toolbars-and-tooltips).

## Table settings

Use a Carbon modal with draft controls and a four-row fictional preview with shared width
calculations. Apply commits once. Cancel, Escape, close and workspace replacement discard drafts.
Reset changes only the draft and removes the saved override on Apply without further edits. Keep
at least one data column visible even when chart columns are off.

Restore trigger focus, keep header and footer visible and use two-column display toggles without
row dividers. Keep the column visibility dropdown closed initially above the dotted preview frame.
Escape dismisses the dropdown before the modal.

Default to Low density (44px rows) with row, column and heading lines off. Preserve saved global
and per-table settings, white headers and rows in Light, muted blue `#253347` headers over
charcoal `#252525` rows in Dark and explicit labels across color changes and forced colors.

## Data Viewer

Group Events, Logs, Memories, Messages, Polling, Sessions and Worktrees alphabetically under
Settings → Data Viewer. Use the database icon for Data Viewer and grid-nine for its children. Keep
Data Viewer available without a database and respect each table's own gates. See
[Memories](memory-ui.md#memory-browser).

## Logs

Logs is app-wide and available without a database. Reuse DataTable settings and saved filters,
applying search and conditions across retained history through validated requests. Use bounded
cursors and stale-response rejection. Notices, never a fetch timer, drive updates. Preserve
paused, selected, scrolled and older-page readers. Capture continues while viewing is paused. Show
pending records, retry, partial history and cursor expiry clearly. Details are text-only,
Enter-accessible, with awaited icon-only Copy. Explain that diagnostic retention and Clear logs
never affect transcripts or databases.
