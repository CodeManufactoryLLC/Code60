---
id: KB-SUB-008
title: Campaign Cards
domain: subsystems
kind: subsystem
status: active
summary: How the Campaigns sidebar opens Campaign Home and Main Chat, groups campaign work and shows activity, and how Home works in the Chat Sidecar.
updated: 2026-12-30
code_refs:
  - src/renderer/campaigns/use-campaign-views.tsx
  - src/renderer/campaigns/campaign-list.tsx
  - src/renderer/campaigns/campaign-card.tsx
  - src/renderer/campaigns/campaign-home.tsx
  - src/renderer/campaigns/campaign-panel.tsx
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

- Select the campaign name by click, Enter or Space to open **Campaign Home** in the main tab area. This works before a manager chat exists. Selecting the name again reuses the tab. The name shows as selected while Home is active. Only the chevron folds or expands the campaign, and its button exposes `aria-expanded`.
- **Chat** comes first, followed by **Pull Requests** and **Tasks**. Inside Chat, **Main Chat** opens the Campaign Manager's conversation (the Work Owner's chat). **Side Chats** and **Assistants** follow in that order. Each section has an icon. Only the campaign header has a chevron. Vertical guides show the nesting.
- Click a section heading or use Enter or Space to fold it. Folding Chat hides all three items and preserves the state of its nested sections. The folded Chat heading carries unread and working indicators. Folding the whole campaign moves those indicators to the campaign name. The header also shows Needs you or Limit, reduced to a marker when narrow.
- With Chat open, folded Side Chats and Assistants keep rows that need attention visible. The separate + buttons start a side chat, add an assistant or open a new task without folding the section.
- Main Chat uses the Work Owner's origami animal. The chat icon appears until the conversation starts. Earlier saved chats receive a handle on load. The Orchestrator is the first assistant and uses its assigned origami shape. Hover over a chat row to see its handle name. Side Chats lists open side chats by title, falling back to the agent handle's name. Subagents are available in Campaign Home and the Sidecar's Subagents tab.
- Agent rows show unread replies with a dot and include the state in their accessible name. Narrow rows hide the state text to make room for the name. A working agent, task or pull request highlights its label. Folded sections show activity from hidden rows. Reduced motion and forced colors replace the moving highlight with a steady dotted underline.
- Pull Requests lists the open ones with checks passed of all and a bar under the row. Tasks lists those not done or cancelled, blocked and under way first, with status and steps and a segment per step, or one bar past ten steps. There are no Show Subagents, Archived, Finished or Closed groups: finished subagents, done tasks and merged or closed pull requests drop off, and Home still lists them.
- Campaigns and sections start open. The sidebar remembers their state per campaign and database in local storage. The list scrolls with no length limit.
- Workspace files are not listed in the sidebar. The chat's right-side Workspace tab lists them, and a task's or question's file link opens one over the chat.
- Campaign Home shows agents including side chats, task progress, pull requests and merges over the last 24 hours. **Work Owner** on Home opens a chat preview with **Open in full Chat**. Creating or reopening a campaign opens the manager's chat.
- Select a task or pull request in the sidebar or either Campaign Home to open a dialog over the current page. **New Task** opens the same editor with a blank form. Closing the editor keeps unsaved changes for the next time you open that task in this window. **Discard Changes** resets the form. Saving closes the editor unless you make further changes while the save is in progress. A linked pull request opens over the editor and returns to it on close.
- The gear at the top right of the Campaign Home banner opens **Campaign Settings**. Edit the name, autonomy and daily hours here. The checkbox saves the limits for new campaigns. Archiving requires confirmation. **Catch Me Up** and timers stay in the Work Owner chat.
- An assistant's chat header has Edit and Archive. A side chat's header has Rename (its title, kept from then on), Archive and Delete; Code60 asks in the page before an archive or delete. An archived assistant or side chat leaves the list; Settings, Archive restores or deletes it.

## 2. Home as a Sidecar tab

- Every chat of a campaign (its Work Owner's, an assistant's, a side chat's, a subagent's) offers **Campaign Home** first on the Chat Sidecar's New Tab page and in its `+` menu, above File Explorer. A chat of no campaign is not offered it. The other choices keep their labels and order.
- The tab shows the Home of the chat's own campaign, with its sections, waiting questions and row actions, and follows the campaign as it changes. A subagent its chat keeps only as retired after a restart or rewind still counts as the campaign's, as the host counts it. A chat has at most one; opening it again selects it. Narrower than two columns need, its sections show in one. It closes, moves and takes keys as any Sidecar tab does, and is not kept across a restart.
- When the person opens the Campaign Manager's chat through Main Chat, a Campaign Home link, search or Relay, its Sidecar gets the tab, shown, the first time. If the Sidecar is hidden, it opens then for that chat alone: every other chat keeps the Sidecar as the person left it, also when a tab is opened in that chat, and the person's next show or hide applies to the whole window again, as it always has. Only one chat is held open this way: a second Campaign Manager chat's first visit takes it over, and the first goes back to the window's hidden Sidecar. Later opens show the tab, never a second one, and never open a Sidecar the person hid. Once the person closes the tab, it is not added again while the record of it lasts: it is kept in memory with that chat's Sidecar tabs, so it survives switching chats, and is lost when the chat's project is closed, the database is switched or reconnected, the window is reloaded or closed, or Code60 restarts. A switch back through a Main Tab Area tab changes nothing. An archived campaign gets no tab.
- Until the campaigns are read the tab says Loading campaign…, and when reading them failed it shows the reason, as the Campaigns list does. When the campaign is archived the tab says so in place of Home. When the chat stops belonging to a campaign the tab is closed.
- A campaign's agents open it in their own chats with `code60_open_campaign_home` (see `MCP.md`). The request waits in the app summary (`campaignHomeRequests`) until the page takes it (`campaign-home-claim`), so a refused or unanswered request changes no tab. The tab is selected in that chat's Sidecar only. A closed Sidecar is opened, for that chat alone as on a first visit, only when that chat is on show as the request is taken; for a chat not on show the tab is added when the person next shows it, and nothing is opened. Nothing is focused, and no chat, page or window is opened. Only one page controls Code60 at a time, so the request goes to that page.

## 3. Ordering

- Campaigns stay in their fixed creation order (`created_at DESC, id`) with no Quiet group and no automatic reordering when tasks finish or agents wait. A campaign leaves the sidebar only when manually archived or deleted.

## 4. Verification

`src/renderer/campaigns/campaign-accordion.test.ts`, `src/renderer/campaigns/campaigns.test.tsx`, `src/renderer/campaigns/side-chats-model.test.ts`, `src/renderer/campaigns/side-chats-card.test.tsx`, `test/campaigns-interaction.test.tsx`, `test/campaigns.e2e.ts` and `test/primary-sidebar.e2e.ts` cover this behaviour. The Sidecar tab is covered by `src/renderer/file-tabs.test.ts`, `src/renderer/campaigns/campaign-home-opens.test.ts`, `test/campaign-home-opens-interaction.test.tsx`, `test/manager-campaign-home.test.tsx`, `test/sidecar-visibility.test.tsx` and `src/application/campaign-home-tabs.test.ts`.
