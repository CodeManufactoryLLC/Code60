---
id: KB-SUB-008
title: Campaign Cards
domain: subsystems
kind: subsystem
status: active
summary: How the Campaigns sidebar shows a campaign as one accordion whose header opens its Campaign Manager's chat, with its agents, side chats, pull requests and tasks, and its Home as a Chat Sidecar tab.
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

## 1. Accordion

- The header row has a gray background in light mode and black in dark mode: an empty icon column, the name, at the same font size as the rows' (14px) and cut off with an ellipsis when narrow, and a chevron at the right edge. Choosing the name (click, Enter or Space) opens the Campaign Manager's chat (the Work Owner's) and leaves the campaign open or closed as it was; its accessible name is "<name>, Open Campaign Manager" and its tooltip "Open Campaign Manager". The header shows as selected while that chat is on show, with the chat's unread dot after the name. Only the chevron, a button of its own with `aria-expanded` and a target as tall as the header, opens and closes the campaign. Showing the Campaign Manager's chat never opens a closed campaign.
- While the Campaign Manager's own turn runs, the name carries the spotlight (a band that crosses the text), open or closed, and its description says "Campaign Manager working". While the campaign is closed and something else in it is at work, the name carries the spotlight too and says "An agent inside is working"; open, only the rows inside show that work. A small yellow marker before the chevron says Needs you (also for the Campaign Manager), or Limit once the day's agent time is used up; a narrow sidebar shows it as a small yellow square (not to be confused with the round unread dot). The description says these states too.
- Under it, in this order: the subagents the Campaign Manager started (Subagents of Campaign Manager), then the sections **Assistants**, **Side Chats**, **Pull Requests** and **Tasks**. Each section's header folds it, as a section of VS Code's Explorer does: a chevron, the uppercase label and a thin line above it, one button with `aria-expanded` that Enter and Space work too. Every section starts open. A folded section hides its rows (including the currently shown row), listing only in Assistants or Side Chats any row or subagent that waits on the person (a subagent under the row that started it), as a closed agent row lists its waiting subagents. Assistants has a + that adds an assistant, Side Chats a + (New Side Chat) that makes a side chat at once, with no form, and shows its chat, and Tasks a + that opens a new task; a + is its own button and folds nothing, and the card's disabled state disables it.
- Side Chats lists the campaign's open side chats by title, each with its agent handle's icon; one with no title yet shows its handle's name. With none, the section still shows its heading and its +. A side chat is never listed under Assistants, and an archived one leaves the list.
- The Orchestrator is the first assistant. The Campaign Manager's subagents are all listed, each with the arrow. A row whose agent started subagents has a chevron that lists them under it, indented one column, each with Chat History's down-and-right arrow (`↳`) before its origami icon; one that needs the person is listed while the row is closed too.
- Every row has an icon column and a label column, at one left edge, and keeps no place for activity, with counts and chevrons at one right edge. In a narrow sidebar an agent row's state word (Needs you, Working) gives way so the name keeps its room; the row's accessible name and tooltip still say it. A subagent row's arrow takes its parent's icon column and its icon starts where its parent's name does, so each level keeps fixed columns. A row's name carries the spotlight while its agent, pull request or task is at work. An agent row whose subagents are folded away, and a folded section, show the work hidden in them the same way and say so in words; opened, they stop and the rows inside show it. Reduced motion and forced colors replace the moving band with a steady dotted underline. An assistant's row and a side chat's row show a small round dot after the name, in the row's own text color in both themes, while their chat has an unread reply, until it is read; a screen reader hears Unread in the row's name. Subagent rows are never marked: Code60 keeps no unread count for worker chats, as in Chat History.
- Pull Requests lists the open ones with checks passed of all and a bar under the row. Tasks lists those not done or cancelled, blocked and under way first, with status and steps and a segment per step, or one bar past ten steps. There are no Show Subagents, Archived, Finished or Closed groups: finished subagents, done tasks and merged or closed pull requests drop off, and Home still lists them.
- A campaign and each of its sections start open and an agent row starts closed; all three are remembered per campaign in local storage, apart for each database, and forgotten once the database no longer lists the campaign. The list has no length limit; the sidebar scrolls.
- Workspace files are not listed in the sidebar. The chat's right-side Workspace tab lists them, and a task's or question's file link opens one over the chat.
- Campaign Home shows its agents (its side chats among them, counted in working / active), tasks with a bar for their finished steps, pull requests, and merges of the last 24 hours. It shows only as a Chat Sidecar tab (section 2). **Work Owner** on Home, or the header, opens the Campaign Manager's chat; creating or reopening a campaign opens it too.
- An assistant's chat header has Edit and Archive. A side chat's header has Rename (its title, kept from then on), Archive and Delete; Code60 asks in the page before an archive or delete. An archived assistant or side chat leaves the list; Settings, Archive restores or deletes it.

## 2. Home as a Sidecar tab

- Every chat of a campaign (its Work Owner's, an assistant's, a side chat's, a subagent's) offers **Campaign Home** first on the Chat Sidecar's New Tab page and in its `+` menu, above File Explorer. A chat of no campaign is not offered it. The other choices keep their labels and order.
- The tab shows the Home of the chat's own campaign, with its sections, waiting questions and row actions, and follows the campaign as it changes. A subagent its chat keeps only as retired after a restart or rewind still counts as the campaign's, as the host counts it. A chat has at most one; opening it again selects it. Narrower than two columns need, its sections show in one. It closes, moves and takes keys as any Sidecar tab does, and is not kept across a restart.
- When the person opens the Campaign Manager's chat (its header, a Campaign Home link, search, Relay), its Sidecar gets the tab, shown, the first time. If the Sidecar is hidden, it opens then for that chat alone: every other chat keeps the Sidecar as the person left it, also when a tab is opened in that chat, and the person's next show or hide applies to the whole window again, as it always has. Only one chat is held open this way: a second Campaign Manager chat's first visit takes it over, and the first goes back to the window's hidden Sidecar. Later opens show the tab, never a second one, and never open a Sidecar the person hid. Once the person closes the tab, it is not added again while the record of it lasts: it is kept in memory with that chat's Sidecar tabs, so it survives switching chats, and is lost when the chat's project is closed, the database is switched or reconnected, the window is reloaded or closed, or Code60 restarts. A switch back through a Main Tab Area tab changes nothing. An archived campaign gets no tab.
- Until the campaigns are read the tab says Loading campaign…, and when reading them failed it shows the reason, as the Campaigns list does. When the campaign is archived the tab says so in place of Home. When the chat stops belonging to a campaign the tab is closed.
- A campaign's agents open it in their own chats with `code60_open_campaign_home` (see `MCP.md`). The request waits in the app summary (`campaignHomeRequests`) until the page takes it (`campaign-home-claim`), so a refused or unanswered request changes no tab. The tab is selected in that chat's Sidecar only. A closed Sidecar is opened, for that chat alone as on a first visit, only when that chat is on show as the request is taken; for a chat not on show the tab is added when the person next shows it, and nothing is opened. Nothing is focused, and no chat, page or window is opened. Only one page controls Code60 at a time, so the request goes to that page.

## 3. Ordering

- Campaigns stay in their fixed creation order (`created_at DESC, id`) with no Quiet group and no automatic reordering when tasks finish or agents wait. A campaign leaves the sidebar only when manually archived or deleted.

## 4. Verification

`src/renderer/campaigns/campaign-accordion.test.ts`, `src/renderer/campaigns/campaigns.test.tsx`, `src/renderer/campaigns/side-chats-model.test.ts`, `src/renderer/campaigns/side-chats-card.test.tsx`, `test/campaigns-interaction.test.tsx`, `test/campaigns.e2e.ts` and `test/primary-sidebar.e2e.ts` cover this behaviour. The Sidecar tab is covered by `src/renderer/file-tabs.test.ts`, `src/renderer/campaigns/campaign-home-opens.test.ts`, `test/campaign-home-opens-interaction.test.tsx`, `test/manager-campaign-home.test.tsx`, `test/sidecar-visibility.test.tsx` and `src/application/campaign-home-tabs.test.ts`.
