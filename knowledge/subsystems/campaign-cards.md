---
id: KB-SUB-008
title: Campaign Cards
domain: subsystems
kind: subsystem
status: active
summary: How the Campaigns sidebar shows a campaign, with its card and tabs, its Home in the chat's place, and the Quiet group.
updated: 2026-12-25
code_refs:
  - src/renderer/campaigns/campaign-list.tsx
  - src/renderer/campaigns/campaign-card.tsx
  - src/renderer/campaigns/campaign-home.tsx
  - src/renderer/campaigns/campaign-model.ts
related:
  - KB-SUB-005
  - KB-SUB-007
  - KB-REF-026
tags:
  - campaigns
  - interface
---

# Campaign Cards

The Campaigns sidebar (opened from the flag icon in the activity bar, separate from the normal Chat History) shows each [campaign](campaigns.md) as a card.

## 1. Card and Home

- The Campaigns sidebar shows each campaign as a card with a tab each for chats, tasks, workspace files, assistants and pull requests. The shown campaign's card opens by itself; the chevron collapses it. Cards and groups slide open and closed, at once when the system asks for reduced motion, and reopen as they were left.
- Chats lists the Work Owner and the assistants. Show Subagents adds the subagents; one that needs the person, or is shown, is listed either way. A subagent has its origami icon, and its handle shows on hover.
- A task's bar has a segment per step, or one bar past ten steps. A pull request's bar shows checks passed of all.
- Choosing the card's name shows its Home in the chat's place: its agents, tasks with a bar for their finished steps, pull requests, and merges of the last 24 hours. Only the name does; creating or reopening one opens the Work Owner's chat.
- **Work Owner** opens the chat, on the card and on Home. Home ends when any conversation is opened.
- The trash icon on an assistant archives it. An archived assistant leaves the Assistants tab; Settings, Archive restores or deletes it.

## 2. Quiet

- Chat History lists a campaign under Quiet when it has no unfinished task, no agent at work, no review or brief under way, and nothing that waits on the person. Nobody sets this. One whose folder or tasks cannot be read is never quiet.
- The group is closed at first. A quiet campaign the person opens keeps its place until they leave it. Any message or new work brings it back.

## 3. Verification

`src/renderer/campaigns/campaigns.test.tsx`, `test/campaigns-interaction.test.tsx` and `test/campaigns.e2e.ts` cover this behaviour.
