---
id: KB-SUB-007
title: Assistants in a Campaign
domain: subsystems
kind: subsystem
status: active
summary: The Orchestrator a new campaign starts with, what an assistant in a campaign may do, when a check-in is skipped, how it reports, the limits, archiving, and how a side chat differs.
updated: 2026-12-28
code_refs:
  - src/application/assistant-campaign.ts
  - src/application/application-agents.ts
  - src/application/assistant-changes.ts
  - src/application/custom-agent-store.ts
  - src/application/side-chat-title.ts
  - src/application/plugins/campaigns/watch.ts
  - src/contracts/campaign-prompts.ts
  - src/renderer/campaigns/campaign-assistant.tsx
related:
  - KB-SUB-003
  - KB-SUB-004
  - KB-SUB-005
  - KB-SUB-006
tags:
  - campaigns
  - assistants
  - behaviour
---

# Assistants in a Campaign

An assistant looks after one thing in a campaign, such as running its work or watching bug reports. It is a Custom Assistant that belongs to the campaign. [Campaigns](campaigns.md) (`KB-SUB-005`) covers the rest.

## 1. The Orchestrator

- A new campaign starts with one assistant, the Orchestrator. The Work Owner stays free to talk with the person and hands it the work. It splits the work, starts subagents, has changes reviewed, delivers them and keeps the computer's resources within limits.
- It is an ordinary assistant without check-ins. Its role is only text: its special instructions, and the Work Owner's rules in `prompts/WORK-OWNER-RULES.md`. The person can edit, rename or archive it. A Work Owner without one runs the work itself.
- A project can choose other assistants in `Campaigns/<project>/templates/assistants/`: one Markdown file for each, with the name as the file name and the special instructions as its text. An empty folder means none. A project without that folder, but with its own `templates/prompts/WORK-OWNER-RULES.md`, also starts with none, because those rules may know no Orchestrator.
- A campaign made before this keeps its rules and assistants. When the assistants cannot be added, the campaign is still made.

## 2. Add, change and remove

- The person adds one, and edits, pauses, resumes, archives or deletes it from its chat's **Actions** menu; Code60 asks in the page before a pause, resume, archive or delete. Only Settings, Archive restores one.
- The Work Owner and Relay can do the same with `code60_change_assistant`, and only when the person asks. Each change waits as a card in the asking chat until the person presses its button; Cancel changes nothing, and a delete is a danger card. The Work Owner reaches only its own campaign's assistants. An assistant has no such tool, so it can never change its own chat.
- Code60 refuses a name another assistant in the campaign has, and an edit of one that is working. The card warns, without refusing, of check-ins under every 30 minutes and of a campaign that would have 6 or more assistants.
- Paused, it takes no messages and its schedules stop until it is resumed. Deleting stops its turn first, then removes its history, schedules and its subagents' worktrees.
- A new one needs a name, special instructions and a goal, and how often it checks: from every 15 minutes to once a day. It runs on the primary provider and that provider's default model unless the person picks others. One an agent makes takes that agent's provider and model, and no schedule unless asked.
- **Check in as soon as the assistant is added** is on by default: the first check-in then starts at once, and the others follow at their interval. When it cannot start, the assistant is still added and the page says so.
- It keeps one lasting chat. It stays in the campaign it was made in, and shows only there.
- When the check-ins cannot be set, the assistant is still added and the page says so.
- Custom Assistants outside campaigns work as before.

## 3. Check-ins

- A check-in is a run of an ordinary schedule with a goal ([Turns Code60 Starts Itself](system-started-turns.md), `KB-SUB-003`). The person can run it now, pause it or end it in the chat. **Run Now** starts a check-in even when nothing changed. The assistant can set others.
- With "skip when nothing changed", Code60 compares before each run the workspace files and tasks, the state and checks of the campaign's pull requests, and the project's branches. Branches of other campaigns' subagents are left out. Turns of its own subagents count as a change.
- When all are the same the run is skipped and no turn starts. The run names what changed.
- What the assistant changed with its own tools is not a change for it.
- Each schedule is compared with its own last run. The first run after Code60 starts always goes ahead. So does one that Code60 could not compare.
- Code60 does not see changes elsewhere, such as issues or a website. A check-in on those must not be skipped.

## 4. Report

- An assistant and its Work Owner message each other. It cannot message Relay, another campaign or another assistant.
- Unless its instructions give it work, it reports a finding to the Work Owner and starts nothing. The Work Owner decides what happens. This is an instruction to the agent, not a block.
- The Work Owner is told at each turn which assistants it has. A finding is information and approves nothing.

## 5. Work of its own

- Where its instructions give it work, an assistant can start subagents. Code60 refuses one that names no task of the campaign.
- The subagent works in the campaign's project on its own branch and worktree. The task lists it, and the page shows it under Agents.
- It has the campaign's task, file, review and delivery tools. Only the Work Owner can ask the person to agree on a file.
- What comes of its work goes to it and not to the Work Owner: its subagents' and reviews' results, events on a pull request it opened, and the person's answer to an action of its that waited for them. Once it is archived, these go to the Work Owner. The person's answer also reaches the Work Owner, in whose chat they gave it.
- The Work Owner is told at its next turn of the tasks and files an assistant changed.

## 6. Limits

- Both limits cover assistants and their subagents. Their time counts with the Work Owner's, archived assistants included.
- At the daily limit a check-in, report or reply waits. The person is still answered.

## 7. Archiving

- Archiving the campaign stops its assistants. Their chats, goals and schedules stay. A check-in that comes due meanwhile runs once after the campaign is restored.
- Archiving one assistant ends its schedules, as for any Custom Assistant.

## 8. Side chats

A side chat is a chat in a campaign for the person's own ad hoc work. It is kept as a record of the same catalog with `kind: "side"` (`agents.json` format 6, written only while one exists), and it is never turned into an assistant.

- **Made by:** the person with the + of the campaign's Side Chats section (the `custom-agent` operation's `create-side` request, with no dialog), or Relay or the campaign's Work Owner with `code60_change_assistant` action `create_side_chat`, only when the person asks. The agent gives only `campaign`; a Work Owner only its own. The card changes nothing until the person presses Create. A person-made one runs on the primary provider and its default model; an agent-made one takes the asking chat's.
- **Name:** a new adjective-animal handle that no chat, subagent or other side chat holds. It is titled by the chat title rules (`src/application/side-chat-title.ts`): the title its agent reports, else one fallback title run after the first exchange. A title the person sets with Rename in its header (`rename`) is never replaced. Its header has Rename, Archive and Delete only.
- **Rules:** the built-in side chat rules (`contract.campaign-side-chat`) after the Operating Contract and the global and campaign rules. The campaign's `prompts/ASSISTANT-RULES.md` and special instructions are not used.
- **Tools:** role `side-chat`, an assistant's tools without the schedule tools. It names a task for each subagent, as an assistant does. Edit, pause and resume are refused.
- **Messages:** only with its own Work Owner, at `side:<id>`. The Work Owner is told each turn of the open side chats (`context.campaign-side-chats`). Internally the mailbox stays `assistant:<id>`.
- **Agents cannot** list, rename, archive or delete one; `code60_list_assistants` leaves side chats out. Archive and delete follow the assistant paths and are listed in Settings, Archive as "Side chat".
- They share the catalog's limit of 64 entries with assistants, archived ones included, and do not count toward the card's warning at 6 assistants.

## 9. Verification

`test/side-chats-manage.test.ts`, `test/side-chats-agent-request.test.ts`, `test/side-chats-tools.test.ts`, `test/side-chats-titles.test.ts`, `test/campaign-assistants.test.ts`, `src/application/plugins/campaigns/host.test.ts`, `src/application/agent-messages.test.ts`, `src/application/custom-agent-store.test.ts` and `test/campaigns.e2e.ts` cover this behaviour.
