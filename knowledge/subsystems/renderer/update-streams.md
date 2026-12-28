---
id: KB-SUB-018
title: Snapshot and Detail Recovery
domain: subsystems
kind: subsystem
status: active
summary: Subscription order, bounded resynchronization and independent revision fences for retained views.
updated: 2026-12-28
code_refs:
  - src/renderer/browser-client.ts
  - src/renderer/polling.tsx
  - src/renderer/transcripts.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - update-streams
---

# Snapshot and Detail Recovery

## Startup and overflow

Subscribe before the initial snapshot. Bound the pending frame buffer. Overflow or a gap in
previous-broadcast revisions requires a single-flight full read. Bound recovery attempts and
discard all late work after disposal. Use `appSummary` for startup and recovery when supplied,
with scoped details for selected views.

## Owner revisions

Detail streams use the same bounded recovery protocol with independent owner revisions. Retain
caches across navigation, prune closed/replaced addresses, and never use a newer unrelated app
revision to drop conversation events.

Compact conversation reply counters use count-based session read markers. Legacy event-only
snapshots retain their turn-based markers.

App detail-revision hints request bounded resynchronization only for the addressed subscription.
Check hints received during a read before installing that response. Never use a global app
revision as a detail-data fence. Summary revisions never advance detail-data fences. Selected
Relay workers subscribe to their own target, never to a project's view.
