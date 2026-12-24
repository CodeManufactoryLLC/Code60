---
id: KB-SUB-008
title: Workstream Cards
domain: subsystems
kind: subsystem
status: active
summary: How the Chats page shows a workstream, with its card and tabs in Chat History, its Home in the chat's place, and the Quiet group.
updated: 2026-12-23
code_refs:
  - src/renderer/workstreams/workstream-list.tsx
  - src/renderer/workstreams/workstream-card.tsx
  - src/renderer/workstreams/workstream-home.tsx
  - src/renderer/workstreams/workstream-model.ts
related:
  - KB-SUB-005
  - KB-SUB-007
  - KB-REF-026
tags:
  - workstreams
  - interface
---

# Workstream Cards

Chat History shows each [workstream](workstreams.md) as a card above the other chats.

## 1. Card and Home

- Chat History shows each workstream as a card with a tab each for chats, tasks, workspace files, assistants and pull requests. The shown workstream's card opens by itself; the chevron collapses it. Cards and groups slide open and closed, at once when the system asks for reduced motion, and reopen as they were left.
- Chats lists the Work Owner and the assistants. Show Subagents adds the subagents; one that needs the person, or is shown, is listed either way. A subagent has its origami icon, and its handle shows on hover.
- A task's bar has a segment per step, or one bar past ten steps. A pull request's bar shows checks passed of all.
- Choosing the card's name shows its Home in the chat's place: its agents, tasks with a bar for their finished steps, pull requests, and merges of the last 24 hours. Only the name does; creating or reopening one opens the Work Owner's chat.
- **Work Owner** opens the chat, on the card and on Home. Home ends when any conversation is opened.
- The trash icon on an assistant archives it. Archived assistants stay on the Assistants tab and can be restored.

## 2. Quiet

- Chat History lists a workstream under Quiet when it has no unfinished task, no agent at work, no review or brief under way, and nothing that waits on the person. Nobody sets this. One whose folder or tasks cannot be read is never quiet.
- The group is closed at first. A quiet workstream the person opens keeps its place until they leave it. Any message or new work brings it back.

## 3. Verification

`src/renderer/workstreams/workstreams.test.tsx`, `test/workstreams-interaction.test.tsx` and `test/workstreams.e2e.ts` cover this behaviour.
