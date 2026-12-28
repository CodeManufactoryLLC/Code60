---
id: KB-SUB-019
title: Search Results and Evidence
domain: subsystems
kind: subsystem
status: active
summary: Search scope, filters, ranked cursor pages, citations, AI overviews and stale request handling.
updated: 2026-12-28
code_refs:
  - src/renderer/search-page.tsx
  - src/renderer/carbon/multi-select.tsx
  - src/renderer/transcripts.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - search
---

# Search Results and Evidence

## Request scope

Messages, Events and worker views use the project-scoped `useTranscripts` cache. Search instead
owns a connected-database request. Include all registered projects without opening them, preserve
query/results/overview through page and project selection, and load immutable globally ranked
pages of 50 through opaque cursors. Show project-qualified results/citations and concise partial
warnings. Main resolves source identity and confirms closed-project opening before navigation.
Archived results stay read-only. Overview requests reference captured evidence, never renderer
excerpts. Database replacement/clear/unmount retire requests. Provider changes cancel only
overview generation.

## Query and filters

Use a single query field in the [Search sidebar](navigation.md#primary-sidebar). Submit with Enter
or the search button. Below it place one Result type dropdown through `carbon/multi-select.tsx`
with `autoAlign` off. A hidden retained view must neither measure nor re-render itself. In short
windows end the menu above the bottom and let it scroll.

Offer Conversations, Memories, Files, Help (the capability catalog), Projects and Thinking with
counts and multiple selection. Start with all except Thinking, without an All entry. The closed
control shows only the selected count, including zero, so arriving counts never resize it.

Changing type or sort rereads the submitted search without rescanning and collapses results. On
failure restore the shown rows' types and sort, keeping the error. With zero types, request a
selection and read nothing.

## Results and overview

Keep query and dropdown fixed above one scrolling 48rem column without nested scrolling. Show
result count with Sort, then AI overview and results. Clamp long overview text behind Show more.
Each result has a type › project › label trail, link-styled title and snippet with bold matches.
Group matches within one conversation result as links to each match. Expand full text in place
with Show more.

Help opens its page or Settings section. Memories opens Memories. Explain read-only archived
conversations. Inline overview citations expand and scroll to their result or open evidence
outside the list. Keep overview errors separate from usable results. Never render generated markup
or links. Start an overview even without literal matches and use relevant saved context for
natural-language questions. Cancel stale requests and preserve state across navigation.
