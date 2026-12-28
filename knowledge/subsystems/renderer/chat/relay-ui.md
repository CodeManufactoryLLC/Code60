---
id: KB-SUB-023
title: Relay and Custom Assistants
domain: subsystems
kind: subsystem
status: active
summary: Application-owned chat lifetimes, explicit file targets, historical changes and revision-checked assistant management.
updated: 2026-12-28
code_refs:
  - src/renderer/relay-view.tsx
  - src/renderer/relay-files.ts
  - src/renderer/relay-changes.tsx
  - src/renderer/custom-agents.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - relay-ui
---

# Relay and Custom Assistants

## Relay lifetime

Relay is application-owned, database-independent and singleton. Its history, draft and selected
identity must not inherit a database/project view lifetime. Relay never offers New global chat,
rename or archive. Connection Retry does not resume tasks. Show the live conversation without a
separate historical transcript panel, history paging buttons or historical message Copy controls.
Its views must not silently follow any project. They show a project's files only after an explicit
Relay workspace/target view is selected.

When Relay cannot save history, show the nonblocking status warning “History isn’t being saved.
Recent messages may be unavailable after restart.” Keep it separate from connection errors and
activity state. An absent historySaving field needs no warning.

## Files and reviews

Relay file roots use the workspace/opaque-target choices supplied by main. Bind each visible file
context to its detail subscription and increasing sequence. Never synthesize a project FileContext
or send an absolute root. Keep Relay views and file state outside database/project lifetimes.

Retained inactive view panels keep their content and stay hidden. Only the shown chat's Sidecar
tabs are offered in its Sidecar, including Relay without a database.

Relay Changes groups bounded review pages by target and labels direct edits separately. Send only
opaque review/revision/file IDs with its captured Relay generation. Keep historical evidence
read-only, without historical execution or automatic integration. Preserve explicit
interrupted-journal recovery. Read review details only while requested and active. Revision hints
are not payloads.

## Custom Assistants

Follow the [Custom Assistants access and approval rules](../../../reference/capabilities/orchestration.md#custom-assistants).
Reuse the Relay runtime for custom application-owned conversations. Route all requests by
explicit conversation and generation ownership, including file previews, worker controls,
review reads, memory and cleanup. Keep built-in Relay unchanged.

Custom definitions are private, revision-checked and database-independent. Put Edit/Archive in
each active card’s upper-right More actions menu. Archived cards offer Restore. Use the shared
anchored menu and a sibling trigger outside the Open button. Remove the bottom duplicate
names/actions. Preserve keyboard navigation, focus restoration, dismissal and native archive
consent. Close menus on page hide/view changes and reject stale catalog revisions.
