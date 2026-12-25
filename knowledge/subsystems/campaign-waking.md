---
id: KB-SUB-006
title: Waking a Work Owner
domain: subsystems
kind: subsystem
status: active
summary: What starts a Work Owner's turn without the person (inbox files, pull request events), what it is told at its next turn, and how each update is sent exactly once.
updated: 2026-12-25
code_refs:
  - src/application/plugins/campaigns/wakeups.ts
  - src/application/plugins/campaigns/wake-store.ts
  - src/application/plugins/campaigns/pull-news.ts
  - src/application/plugins/campaigns/delivery.ts
  - src/gateway/campaign-checks.ts
related:
  - KB-SUB-003
  - KB-SUB-004
  - KB-SUB-005
  - KB-SUB-007
  - KB-ARCH-009
tags:
  - campaigns
  - behaviour
---

# Waking a Work Owner

A Work Owner's turn starts for the person's message, a subagent's or review's result, a message from an assistant, a schedule, a new inbox file, or an event on one of its pull requests. The last two are covered here. [Campaigns](campaigns.md) (`KB-SUB-005`) covers the rest.

## 1. Looks

- The backend looks every 10 seconds and at startup, at each campaign that is not archived. Inboxes are read at every look, pull requests about once a minute.
- Nothing wakes while Code60 is closed. What happened meanwhile is found by the first looks after a start.
- An update waits in the Work Owner's mailbox like any other. It never interrupts a turn, and at the daily limit it waits until midnight. A closed project is opened for it.
- A campaign whose chat has not started gets its updates once it has.

## 2. Inbox files

- A file in `inbox/` is told of when its size and time are the same in two looks. Files that arrive together are told of together. One that keeps changing holds the others for at most a minute.
- Each version is told of once. Names that start with a dot and everything in `inbox/handled/` are left out.
- A short text file is sent with its text: up to 8,000 characters, and 20,000 for one update. A longer or binary file, or one that seems to hold a credential, is only named.
- `code60_workspace handled` moves files of any kind to `inbox/handled/`. It refuses a file that changed after it was told of. A name that is taken gets a number.
- A file the Work Owner puts there with its own tools does not wake it.

## 3. Pull requests

- Events on a pull request that an assistant opened go to that assistant, such as the Orchestrator, while it is not archived ([Assistants in a Campaign](campaign-assistants.md), `KB-SUB-007`). All others go to the Work Owner.
- The receiver is told of new comments, submitted reviews with their comments on lines, checks that failed or all passed, a merge, a close, and a pull request that left the merge queue without being merged.
- Failed checks are told of once for each commit, and again when they fail after they ran again. That all checks passed is told of once for each commit, when two looks in a row agree, because quick checks can pass before GitHub lists the others. A pull request without checks, or in the merge queue, is left out.
- What the campaign's agents did themselves is not news: their own merge, close and comments. A comment is their own when Code60 posted that text to that pull request. The person's comments from the same GitHub account do wake it.
- One update carries at most 20 remarks, 4,000 characters each. Earlier ones are counted.
- A pull request that cannot be read, for example offline, is read again a minute later.
- What was already on a pull request when Code60 first kept this is taken as known.

## 4. Changes by others

- Changes elsewhere in the workspace wake nobody. The next turn names the files and tasks that changed, or were removed, since the last one.
- Changes the Work Owner made with its tools, and links Code60 adds to a task, are left out. A file it changed from a shell is named.

## 5. Sent once

- Code60 saves what it has told, together with the update, in one database transaction. It then posts the update to the mailbox under its own key and removes it. A stop at any point neither loses an update nor sends it twice.

## 6. No authority

- File text, comments and reviews are sent as information. They approve nothing and change no limit.

## 7. Verification

`src/application/plugins/campaigns/wakeups.test.ts`, `src/application/plugins/campaigns/delivery.test.ts`, `src/gateway/campaign-checks.test.ts`, `test/github-merge.test.ts` and `test/campaigns.e2e.ts` cover this behaviour.
