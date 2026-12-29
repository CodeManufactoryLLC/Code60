---
id: KB-SUB-026
title: Changes and Git Setup
domain: subsystems
kind: subsystem
status: active
summary: Latest file diffs, pinned revisions, bounded review reads and explicit initial commit confirmation.
updated: 2026-12-28
code_refs:
  - src/renderer/changed-files.ts
  - src/renderer/changed-files-view.tsx
  - src/renderer/file-panel.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - changes
---

# Changes and Git Setup

## Changed files

Changes belongs to the orchestrator Chat. Preserve revision selection and view state on incoming
captures. Keep worker sources distinct even for the same path. Never change files, review
decisions or feedback from this tab.

List changed files with one collapsed Carbon accordion row per path from each review's latest
revision. Show path and green +added and red −removed counts. Mount each worker version's complete
read-only inline diff only while expanded. `ChangedFilesStore` reads revisions with counts at most
four at a time, only for a visible Changes view or project chat showing its changes tag. Retain
expansion across switches.

## Pinned revisions

Deduplicate revision tabs by review and revision identity. `ReviewPanel` and `useReviewFile` own
pinned diffs and cancellable saved-file reads with local loading, errors and Retry. Source-aware
review tabs show saved content, never silently opening project files.

Show only the file list and read-only inline diff. Omit selectors, titles, counts, diff toolbar,
review, worker and compare controls, capture, apply, undo and feedback actions. Include reviewed
files among all captured files. An empty pinned revision says "No file changes." and never
opens another. Preserve pinned revisions and distinct same-path versions.

`presentRevisions` decides which revisions lists show: hide empty ones (no files, no capture
errors) unless the one before had content, then label it "Changes reverted". Number shown ones
from 1 and mark the newest Latest, in one visible and spoken label. Open a review at its newest
shown revision. Relay snapshots list only shown ones, or "No changes yet.".

## Guided Git setup

Chat owns guided Git setup with selectable files and bounded previews. Preserve
conversation/drafts, require explicit initial-commit confirmation and explicit task continuation.
Show failures and partial completion honestly. Never replay dispatch or suggest Refresh can
recover a non-isolated run baseline.
