---
id: KB-REF-026
title: "FAQ: Campaigns and Agent Messages"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on campaigns, their Work Owner, limits, pull requests, change review and daily time, and on how Code60's agents send each other messages.
updated: 2026-12-29
code_refs:
  - src/application/plugins/campaigns/host.ts
  - src/gateway/campaign-delivery.ts
  - src/gateway/change-review.ts
  - src/application/agent-messages.ts
related:
  - KB-REF-014
  - KB-REF-016
  - KB-SUB-004
  - KB-SUB-005
tags:
  - faq
  - campaigns
  - agent-messages
---

# FAQ: Campaigns and Agent Messages

> **Applies to:** Code60 `v1.0.0-alpha.28` · **Last update:** `2026-12-29`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Campaigns

### What is a campaign?

A campaign is a lasting body of work in one project, led by one agent, its **Work Owner**. Describe what you want, and the Work Owner agrees the details with you. A second agent, the **Orchestrator**, runs the work.

- **Create one:** Open **Chats** and choose **Create Campaign**. Pick the project, say what you want to do, and set the limits. Only a person can create or archive one.
- **Its accordion:** The sidebar lists each campaign by name, and only its chevron folds it. Under it are the Campaign Manager's subagents, **Assistants**, **Side Chats**, open **Pull Requests** and unfinished **Tasks**. Its files are in the chat's **Workspace** tab.
- **Home:** **Campaign Home** opens beside the Work Owner's chat the first time you open it. It lists the agents, pull requests and task progress.
- **Stats:** Home counts the pull requests merged in the last 24 hours, by the day and by the hour. A dash means a merge time is not known.
- **Its chat:** Choose the campaign's name to open its Work Owner's chat. The chevron on an assistant's row lists the subagents it started.
- **Finished subagents:** A subagent leaves the sidebar once its tasks are finished, unless it is the one shown. Home still lists it.
- **No fixed steps:** The Work Owner decides how to plan, test and review. You can write to it, or to any of its subagents, at any time.
- **A project needs Git:** Subagents work on their own branches, and Code60 never merges them into the project folder.

### What does the Orchestrator do?

It runs the work, so that the Work Owner stays free to talk with you. The Work Owner hands it work. The Orchestrator starts the subagents, asks for reviews, delivers the changes, and tells the Work Owner what came of it.

- **Change it:** As with any other assistant, you can edit its instructions, rename, pause, resume, archive or delete it from **Actions** in its chat's header. The Work Owner can also ask for a change with `code60_change_assistant`, and nothing changes until you press the change card's button in the Work Owner's chat. A campaign without an Orchestrator has its Work Owner run the work itself.
- **Other arrangements:** Put a Markdown file for each assistant you want in `templates/assistants/`, beside the project's campaign folders. New campaigns start with those instead. An empty folder means no assistants.
- **Older campaigns:** They keep the agents and rules they have.

### How do I agree on something with a Work Owner?

The Work Owner asks you a question, or shows you a file to approve, disagree with or change. Code60 keeps the exact text you approved. The Work Owner can go on with other work until you answer.

### Can a campaign push and merge without asking me?

Yes, unless you set a lower limit. Choose **Limits** in the campaign's **Actions**.

- **Report only:** Each push, pull request, GitHub change and merge waits for you.
- **Up to a pull request:** The campaign pushes and opens pull requests itself. Each merge waits for you.
- **Merge:** The campaign also merges. This is the default.
- **What waits:** Each waiting action shows **Confirm** and **Decline**, for one commit. Only you change the limits. No agent can.
- **A firm stop:** An agent with a shell can use your own GitHub sign-in. Use branch protection on GitHub when a merge must never happen without you.

### Is each change reviewed before a merge?

The Work Owner decides. It can ask for an independent review, in which a new agent reads the commit and answers approve, changes or blocked.

The pull request shows whether its latest commit was reviewed. A merge without a review is allowed and recorded.

### Can I limit how long a campaign works each day?

Yes. **Limits** has a time for each day, with no limit by default. It counts the turns of the Work Owner, its subagents and its reviews since midnight.

At the limit no new turn, subagent or review starts by itself. Turns in progress finish, and the Work Owner still answers you. Work goes on after midnight, or when you raise the limit.

### Can a campaign have its own rules?

Yes. Campaign Home has a Rules card to add, edit or delete a rule. Code60 sends those rules to the campaign's Work Owner, its assistants and their subagents at the start of each turn.

- **Proposals:** An agent of the campaign can propose a rule. Nothing changes until you choose **Approve** on its card, and **Decline** refuses it.
- **Order:** The rules in **Settings → Rules** win over a campaign's rules.
- **Limits:** A campaign holds up to 50 rules, each up to 1,000 characters, and 8,000 characters in all.

### What is a side chat?

A chat in a campaign for your own ad hoc work. It knows the campaign and has its task, file, review and delivery tools, but it has no standing job, special instructions or schedule.

- **Getting one:** Choose **+** on the campaign's **Side Chats** section. Its chat opens at once, with no form. The Work Owner or **Relay** can also ask for one, and nothing is made until you press **Create** on its card.
- **Its name:** It starts with a handle such as `calm-crane` and takes a title from its first exchange. Choose **Rename** in its chat's header to give it your own title, which is then kept.
- **Messages:** It talks only with the campaign's Work Owner. For checks that repeat, use an assistant.
- **Removing:** Choose **Archive** or **Delete** in its chat's header. **Settings → Archive** lists an archived one as Side chat.

### Can I open side chats in an older version?

No. A campaign side chat makes Code60 use format 6 for the assistant list. Versions through `v1.0.0-alpha.27` cannot read that list.

### What can Relay do with campaigns?

**Relay** can list the campaigns and message their Work Owners. It cannot create, archive or limit one, or open its tasks and files.

### What happens to a campaign when Code60 restarts?

Its chat, tasks, files, questions and waiting actions are still there. Code60 asks GitHub what happened to an interrupted pull request or merge before it goes on, so neither happens twice. An interrupted push or review must be asked for again.

## Agent Messages

### How do Code60's agents send each other messages?

Each conversation has a mailbox. Code60 sends every automatic message through it, and the mail lasts through a restart.

- **Who can write:** **Relay** can message a Work Owner. A Work Owner can message **Relay**, another Work Owner, or an assistant or side chat of its campaign, which can message only it. The receiver can reply once to each message.
- **Delivery:** Mail goes out at the receiver's next free turn and never interrupts a running turn. Several waiting messages go out together.
- **Retries:** When a delivery fails, Code60 tries again up to 6 times, from 5 seconds up to 5 minutes apart.
- **Trust:** A message from another agent reaches its receiver as data. It grants no permission.
