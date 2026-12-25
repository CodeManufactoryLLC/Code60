---
id: KB-SUB-004
title: Campaign Delivery and Limits
domain: subsystems
kind: subsystem
status: active
summary: How a campaign's branches are reviewed, pushed and merged, what waits for the person, how the daily limit counts time, and what happens after a restart.
updated: 2026-12-23
code_refs:
  - src/application/plugins/campaigns/delivery.ts
  - src/application/plugins/campaigns/delivery-store.ts
  - src/application/plugins/campaigns/host.ts
  - src/gateway/campaign-delivery.ts
  - src/contracts/campaign-tools.ts
related:
  - KB-SUB-003
  - KB-SUB-005
tags:
  - campaigns
  - delivery
  - behaviour
---

# Campaign Delivery and Limits

The agent that runs the work, the Orchestrator or the Work Owner, decides when to review, push, open and merge. Code60 fixes no order. It enforces only the person's two limits. [Campaigns](campaigns.md) (`KB-SUB-005`) covers the rest.

## 1. Actions

- `code60_deliver` pushes a branch, opens, edits or merges a pull request, and updates a branch from its base. `code60_review` has a reviewer that has not seen the chat read one commit.
- Only `code60/` branches are pushed. The Work Owner may force a push, which replaces that branch on GitHub. A push, an opened pull request and a merge each name the exact commit.
- Merging is not held back by checks or a missing review. GitHub's own branch rules decide. The record says when a merge had no independent review of its commit.
- A pull request opened from a subagent's branch is linked to the task that names the subagent.
- A pull request's record keeps the time GitHub gives for its merge, from the read that first finds it merged. Campaign Home counts the merges of the last 24 hours from it. A record an earlier release saved as merged has no such time; Home shows a dash for its counts until that record is a day old, and never a guessed number.

## 2. How far agents go

- The limit is report only, up to a pull request, or merge (the default). Nothing waits at merge.
- Past it, the action is saved as waiting and nothing is sent. The person sees one button that names the action. One confirmation covers one action at one commit.
- A newer request for the same thing replaces the waiting one.
- It covers pull requests the campaign did not make in the same way.
- The general GitHub tools go through the same limit in a campaign's chat.
- An agent with a shell can still use the person's own GitHub sign-in. Code60 shows a pull request or merge that did not come through its tools.

## 3. Restarts and missing answers

- Every action is saved before it is sent. One found unfinished after a restart is looked up on GitHub first.
- Opening looks for an open pull request of the branch first. Merging looks at whether it is already merged or queued. Neither happens twice.
- A comment, an edit or a rerun with no answer is recorded as unknown and is not repeated.
- A review cut short has to be asked for again.

## 4. Agent time per day

- Time is the sum of turns since local midnight for the Work Owner, its assistants and their subagents, running turns and reviews included.
- At the limit no turn starts by itself and no subagent or review can be started. Turns that already run are not stopped. The person is still answered.
- Waiting messages are delivered after midnight, or when the person raises the limit.
- Finished time comes from the usage records. When those cannot be read it counts as zero.
