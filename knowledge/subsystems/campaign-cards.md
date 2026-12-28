---
id: KB-SUB-008
title: Campaign Cards
domain: subsystems
kind: subsystem
status: active
summary: How the Campaigns sidebar shows a campaign as one accordion of its agents, side chats, pull requests and tasks, its Home in the chat's place, and that Home as a Chat Sidecar tab.
updated: 2026-12-28
code_refs:
  - src/renderer/campaigns/campaign-list.tsx
  - src/renderer/campaigns/campaign-card.tsx
  - src/renderer/campaigns/campaign-home.tsx
  - src/renderer/campaigns/campaign-model.ts
  - src/renderer/campaigns/campaign-home-opens.ts
  - src/renderer/file-tabs.ts
  - src/application/campaign-home-tabs.ts
  - src/contracts/campaign-home.ts
related:
  - KB-SUB-005
  - KB-SUB-007
  - KB-REF-026
tags:
  - campaigns
  - interface
---

# Campaign Cards

The Campaigns sidebar (opened from the flag icon in the activity bar, separate from the normal Chat History) shows each [campaign](campaigns.md) as one accordion. It has no tabs.

## 1. Accordion and Home

<<<<<<< HEAD
- The header row has a gray background in light mode and black in dark mode: an empty icon column (no icon; the Campaign Manager row keeps the Flag), the name, at the same font size as the rows' (14px) and cut off with an ellipsis when narrow, and a chevron at the right edge. While the campaign is closed and anything in it is at work, its name carries the spotlight (a band that crosses the text) and its accessible name and tooltip say "An agent inside is working"; open, its name is still and the rows inside show their own work. A small yellow marker before the chevron says Needs you, or Limit once the day's agent time is used up; a narrow sidebar shows it as a small yellow square (not to be confused with the round unread dot of a row). Choosing the name shows Home; the chevron folds the campaign.
- Under it, in this order: **Campaign Manager** (the Work Owner's chat), then the sections **Assistants**, **Side Chats**, **Pull Requests** and **Tasks**. Each section's header folds it, as a section of VS Code's Explorer does: a chevron, the uppercase label and a thin line above it, one button with `aria-expanded` that Enter and Space work too. Every section starts open. A folded section hides its rows (including the currently shown row), listing only in Assistants or Side Chats any row or subagent that waits on the person (a subagent under the row that started it), as a closed agent row lists its waiting subagents. Assistants has a + that adds an assistant, Side Chats a + (New Side Chat) that makes a side chat at once, with no form, and shows its chat, and Tasks a + that opens a new task; a + is its own button and folds nothing, and the card's disabled state disables it.
- Side Chats lists the campaign's open side chats by title, each with its agent handle's icon; one with no title yet shows its handle's name. With none, the section still shows its heading and its +. A side chat is never listed under Assistants, and an archived one leaves the list.
||||||| 68303f3b1
- The header row has a gray background in light mode and black in dark mode: a loader, an empty icon column (no icon; the Campaign Manager row keeps the Flag), the name, at the same font size as the rows' (14px) and cut off with an ellipsis when narrow, and a chevron at the right edge. Its loader spins while anything in the campaign is at work. A small yellow marker before the chevron says Needs you, or Limit once the day's agent time is used up; a narrow sidebar shows it as a small yellow square (not to be confused with the round unread dot of a row). Choosing the name shows Home; the chevron folds the campaign.
- Under it, in this order: **Campaign Manager** (the Work Owner's chat), then the sections **Assistants**, **Pull Requests** and **Tasks**. Each section's header folds it, as a section of VS Code's Explorer does: a chevron, the uppercase label and a thin line above it, one button with `aria-expanded` that Enter and Space work too. Every section starts open. A folded section hides its rows (including the currently shown row), listing only in Assistants any assistant or subagent that waits on the person (a subagent under the assistant that started it), as a closed agent row lists its waiting subagents. Assistants has a + that adds an assistant and Tasks has a + that opens a new task; a + is its own button and folds nothing.
=======
- The header row has a gray background in light mode and black in dark mode: an empty icon column (no icon; the Campaign Manager row keeps the Flag), the name, at the same font size as the rows' (14px) and cut off with an ellipsis when narrow, and a chevron at the right edge. While the campaign is closed and anything in it is at work, its name carries the spotlight (a band that crosses the text) and its accessible name and tooltip say "An agent inside is working"; open, its name is still and the rows inside show their own work. A small yellow marker before the chevron says Needs you, or Limit once the day's agent time is used up; a narrow sidebar shows it as a small yellow square (not to be confused with the round unread dot of a row). Choosing the name shows Home; the chevron folds the campaign.
- Under it, in this order: **Campaign Manager** (the Work Owner's chat), then the sections **Assistants**, **Pull Requests** and **Tasks**. Each section's header folds it, as a section of VS Code's Explorer does: a chevron, the uppercase label and a thin line above it, one button with `aria-expanded` that Enter and Space work too. Every section starts open. A folded section hides its rows (including the currently shown row), listing only in Assistants any assistant or subagent that waits on the person (a subagent under the assistant that started it), as a closed agent row lists its waiting subagents. Assistants has a + that adds an assistant and Tasks has a + that opens a new task; a + is its own button and folds nothing.
>>>>>>> d03602ae245f5abf718a4a2c1c5791a273989268
- The Orchestrator is the first assistant. A row whose agent started subagents has a chevron that lists them under it, indented one column, each with Chat History's down-and-right arrow (`↳`) before its origami icon; one that needs the person is listed while the row is closed too.
<<<<<<< HEAD
- Every row has an icon column and a label column, at one left edge, and keeps no place for activity, with counts and chevrons at one right edge. In a narrow sidebar an agent row's state word (Needs you, Working) gives way so the name keeps its room; the row's accessible name and tooltip still say it. A subagent row's arrow takes its parent's icon column and its icon starts where its parent's name does, so each level keeps fixed columns. A row's name carries the spotlight while its agent, pull request or task is at work. An agent row whose subagents are folded away, and a folded section, show the work hidden in them the same way and say so in words; opened, they stop and the rows inside show it. Reduced motion and forced colors replace the moving band with a steady dotted underline. The Campaign Manager's row, an assistant's row and a side chat's row show a small round dot after the name, in the row's own text color in both themes, while their chat has an unread reply, until it is read; a screen reader hears Unread in the row's name. Subagent rows are never marked: Code60 keeps no unread count for worker chats, as in Chat History.
||||||| 68303f3b1
- Every row has a loader column, an icon column and a label column, at one left edge, with counts and chevrons at one right edge. In a narrow sidebar an agent row's state word (Needs you, Working) gives way so the name keeps its room; the row's accessible name and tooltip still say it. A subagent row keeps the loader column; its arrow takes its parent's icon column and its icon starts where its parent's name does, so each level keeps fixed columns. A row's loader spins while its agent, pull request or task is at work. The Campaign Manager's row and an assistant's row show a small round dot after the name, in the row's own text color in both themes, while their chat has an unread reply, until it is read; a screen reader hears Unread in the row's name. Subagent rows are never marked: Code60 keeps no unread count for worker chats, as in Chat History.
=======
- Every row has an icon column and a label column, at one left edge, and keeps no place for activity, with counts and chevrons at one right edge. In a narrow sidebar an agent row's state word (Needs you, Working) gives way so the name keeps its room; the row's accessible name and tooltip still say it. A subagent row's arrow takes its parent's icon column and its icon starts where its parent's name does, so each level keeps fixed columns. A row's name carries the spotlight while its agent, pull request or task is at work. An agent row whose subagents are folded away, and a folded section, show the work hidden in them the same way and say so in words; opened, they stop and the rows inside show it. Reduced motion and forced colors replace the moving band with a steady dotted underline. The Campaign Manager's row and an assistant's row show a small round dot after the name, in the row's own text color in both themes, while their chat has an unread reply, until it is read; a screen reader hears Unread in the row's name. Subagent rows are never marked: Code60 keeps no unread count for worker chats, as in Chat History.
>>>>>>> d03602ae245f5abf718a4a2c1c5791a273989268
- Pull Requests lists the open ones with checks passed of all and a bar under the row. Tasks lists those not done or cancelled, blocked and under way first, with status and steps and a segment per step, or one bar past ten steps. There are no Show Subagents, Archived, Finished or Closed groups: finished subagents, done tasks and merged or closed pull requests drop off, and Home still lists them.
- A campaign and each of its sections start open and an agent row starts closed; all three are remembered per campaign in local storage, apart for each database, and forgotten once the database no longer lists the campaign. The list has no length limit; the sidebar scrolls.
- Workspace files are not listed in the sidebar. The chat's right-side Workspace tab lists them, and a task's or question's file link opens one over the chat.
- Home, in the chat's place, shows its agents (its side chats among them, counted in working / active), tasks with a bar for their finished steps, pull requests, and merges of the last 24 hours. Only the name shows it; creating or reopening one opens the Work Owner's chat. **Work Owner** on Home, or the Campaign Manager row, opens the chat. Home ends when any conversation is opened.
- An assistant's chat header has Edit and Archive. A side chat's header has Rename (its title, kept from then on), Archive and Delete; Code60 asks in the page before an archive or delete. An archived assistant or side chat leaves the list; Settings, Archive restores or deletes it.

## 2. Home as a Sidecar tab

- Every chat of a campaign (its Work Owner's, an assistant's, a side chat's, a subagent's) offers **Campaign Home** first on the Chat Sidecar's New Tab page and in its `+` menu, above File Explorer. A chat of no campaign is not offered it. The other choices keep their labels and order.
- The tab shows the Home of the chat's own campaign, with the same sections, waiting questions and row actions as Home in the chat's place, and follows the campaign as it changes. A subagent its chat keeps only as retired after a restart or rewind still counts as the campaign's, as the host counts it. A chat has at most one; opening it again selects it. Narrower than two columns need, its sections show in one. It closes, moves and takes keys as any Sidecar tab does, and is not kept across a restart.
- Until the campaigns are read the tab says Loading campaign…, and when reading them failed it shows the reason, as the Campaigns list does. When the campaign is archived the tab says so in place of Home. When the chat stops belonging to a campaign the tab is closed.
- A campaign's agents open it in their own chats with `code60_open_campaign_home` (see `MCP.md`). The request waits in the app summary (`campaignHomeRequests`) until the page takes it (`campaign-home-claim`), so a refused or unanswered request changes no tab. The tab is selected in that chat's Sidecar only. A closed Sidecar is opened only while that chat is on show; for a chat not on show the tab is added when the person next shows it. Nothing is focused, and no chat, page or window is opened. Only one page controls Code60 at a time, so the request goes to that page.

## 3. Ordering

- Campaigns stay in their fixed creation order (`created_at DESC, id`) with no Quiet group and no automatic reordering when tasks finish or agents wait. A campaign leaves the sidebar only when manually archived or deleted.

## 4. Verification

`src/renderer/campaigns/campaign-accordion.test.ts`, `src/renderer/campaigns/campaigns.test.tsx`, `src/renderer/campaigns/side-chats-model.test.ts`, `src/renderer/campaigns/side-chats-card.test.tsx`, `test/campaigns-interaction.test.tsx`, `test/campaigns.e2e.ts` and `test/primary-sidebar.e2e.ts` cover this behaviour. The Sidecar tab is covered by `src/renderer/file-tabs.test.ts`, `src/renderer/campaigns/campaign-home-opens.test.ts`, `test/campaign-home-opens-interaction.test.tsx` and `src/application/campaign-home-tabs.test.ts`.
