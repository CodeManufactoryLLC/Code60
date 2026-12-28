---
id: KB-SUB-020
title: Memory Settings and Recall
domain: subsystems
kind: subsystem
status: active
summary: Application-wide controls, paged browsing, revision-checked human edits, evidence and read-only recall for the displayed chat.
updated: 2026-12-28
code_refs:
  - src/renderer/memory.tsx
  - src/renderer/memory-recall.tsx
  - src/renderer/memory-recall-source.ts
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - memory-ui
---

# Memory Settings and Recall

## Memory settings

Settings → Memory is application-wide and database-independent. Persist controls through the
backend. Never use local storage. Expose only the application-wide Memory On/Off switch,
immediate-save retention selector and Manage memories navigation to the shared Data Viewer. No
daily learning allowance, pipeline, role/type/conversation switches or context tuning controls.
Explain provider usage, independent conversation continuity and privacy limits in the Memory
switch’s accessible description. Retain scope and retention descriptions for assistive technology.
Show search repair only on an actual indexing failure.

## Memory browser

In Settings → Data Viewer → Memories, page through backend records in a shared,
database-independent table. Filter by project, type and state. Bound cursor pages. Keep store-wide
selectors beside the title, apart from page-local table controls. Preserve filters and paging
across navigation, defer hidden reads and reuse the existing evidence inspector and
revision-checked actions.

Memory details use one reading column and clearly labelled attribute fields under
[`UX-4.1.4`](../../governance/ui-ux-standards.md#41-interaction-keyboard-focus-and-themes). Show
editable memory text, named project and conversation facts, formatted dates and recall status,
attributed evidence quotes, expandable source messages with cited text marked and newest-first
revisions. Hide raw IDs and extraction offsets. Use a compact modal with a sticky action row.
Disable Save changes until the text or pin choice changes.

Render evidence/revisions as text. Use pushed notices and stale-response guards, never polling.
Human edits, pinning, conflict resolution, promotion and forgetting must use revision-checked
bridge actions. Global sharing and forgetting remain confirmed in the browser. Memory used notes
belong to their turn.

## Recall

Memory Recall is a read-only view of the displayed Relay, project or worker chat, including Relay
workers without a database. Validate IDs from turn-associated Memory used notes only. Never
retrieve or browse. Page all available recall turns, retain current/zero-hit turn indicators, and
label edited/unavailable records and malformed notes. Omit introductory and source-history gap
copy from the view. Show turns as collapsed Carbon accordion rows with their memory count. Inside,
quote each memory in an italic bubble followed by its plain (type), and open full details in a
Modal. Read only while selected and visible, with bounded caches/concurrency, pushed notices and
full owner/generation stale-result rejection. No automatic opening or focus changes. Awareness
receives only view metadata, never recalled memory or evidence text.
