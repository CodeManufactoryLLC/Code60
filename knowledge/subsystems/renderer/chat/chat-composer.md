---
id: KB-SUB-022
title: Composer, Commands and Undo
domain: subsystems
kind: subsystem
status: active
summary: Drafts, command editing and insertion, review references, exact restoration and interrupted Undo.
updated: 2026-12-29
code_refs:
  - src/renderer/chat-composer.tsx
  - src/renderer/command-composer.tsx
  - src/renderer/commands-page.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - chat-composer
---

# Composer, Commands and Undo

## Composer

Use [`UX-2.2.1` and
`UX-2.2.2`](../../../governance/ui-ux-standards.md#22-composer-and-prompt-controls) for placement
and keyboard behavior. Keep the field editable mid-turn and show queued messages in its tray. In
the footer put harness approval mode on the left and context usage, model, provider logo and send
controls on the right. Show N/A for unavailable metadata. Use keyboard-accessible tooltips with
Code60 approval policy in the mode tooltip. Preserve advertised option groups and idle-only mode
changes.

Keep 16px bottom padding below the composer across widths and worker chats. Use a 1px outline at
rest, distinct system-aware focus, theme-surface fill and subtle focus fill without outer shadow
or geometry changes.

Project chats and Relay share one composer. Make corrections in chat without feedback forms, line
inputs, checklists or Apply controls. Retain permission approval. Show one quiet files-changed
link per request. Zero-edit requests have no empty card. Open pinned read-only diffs only on user
action. Keep metadata reads bounded and visible-only. Changes retains older snapshots. Partial
work and failures remain explicit and never imply success.

## Review references and Undo

Add to chat attaches an exact, removable reference to the selected review, revision, file, side
and line. Preserve the draft and focus and never send automatically. Undo appears beside Copy on
the latest user message on hover and keyboard focus. Route confirmation and restoration through
the backend. Restore its returned request unsent while preserving newer draft edits. Direct-folder
snapshots must warn that Undo also rewinds manual edits. Interrupted Undo blocks Send until
explicit recovery. Rewind revisions invalidate stale transcript caches.

## Commands and templates

Settings lists Commands and System Prompts. Both require a database. Group prompt templates under
a collapsible System disclosure. Keep saved edits there, retain drafts on collapse, omit
per-prompt Built-in labels and use borderless items with blue hover and neutral gray selection.

Reuse the prompt-editor layout for a command list and labelled Name, Title, Description and Prompt
fields. Keep inline validation, Save, Discard and browser-confirmed Delete. Scope drafts to the
database and retain them across page and command switches. Keep the `h1.table-title` and New
command action in a table-controls header outside the scrolling list and editor at all widths.

## Command picker

In project orchestrator chats, use `$` for Code60 command suggestions. Filter the ARIA combobox by name
or title. Up/Down selects, Enter/Tab inserts `$name` with editable arguments and Escape dismisses
without sending. Include bundled commands through `availableCommands` for suggestions and
recognition. Saved commands win. Built-ins are neither editable database rows nor counted against
the saved limit.

Send only the recognized leading dollar command name with the original text. The backend expands
it. Mark recognized commands without altering Copy. Explain unknown dollar words as plain text.
When a live ACP session advertises commands, a leading / suggests them in project, Relay and
worker chats. The same keys insert the command followed by the person's arguments. A hint describes
the input when the agent supplies one. Suggestions disappear on provider replacement or session
exit. Send a person's advertised slash command on its own, with its arguments, so the provider
can recognize it. Other messages, including attachments and automatic updates, keep their normal
context. Never expand saved commands in worker chats.
