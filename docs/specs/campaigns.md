# Campaigns

Status: approved 2026-12-21. Stages 1 to 4 are built. It records the design interview of that day and replaces the [task records draft](task-records.md). Campaigns were called workstreams until 2026-12-23. Code60 converts existing workstreams when it first opens their database.

## 1. Intent

Give a person one place to run a piece of work with agents, for as long as it is useful. The work may have an end, such as adding refunds, or may keep changing, such as looking after them.

A campaign holds the context for that work, outside the repository. Context is easy to collect and costly to keep current, so a person archives a campaign that stops helping and starts a new one. What should last belongs in the repository.

One agent, the Work Owner, talks with the person and owns the goals. By default a second one, the Orchestrator, runs the work. Code60 gives it tools, keeps the record, wakes it when something happens and enforces the person's limits. Code60 never chooses the next step.

### Words

| Word | Meaning |
|---|---|
| **Campaign** | A lasting body of work in one project. It can be active, quiet or archived, never "done". |
| **Work Owner** | The chat the person talks to. It owns what the campaign is for, and runs the work when there is no Orchestrator. |
| **Orchestrator** | The assistant a new campaign starts with. It runs the work the Work Owner hands it. |
| **Subagent** | An agent the Work Owner or an assistant starts for part of the work. |
| **Assistant** | A long-running agent in a campaign that owns a goal, such as PR Checker. |
| **Workspace** | The campaign's folder of files. |
| **Task** | A piece of work that can finish, with steps the Work Owner can change. |

A **spec** is not part of Code60's model. It is a file a campaign may use.

### In the chat list

```text
Campaigns
  My Campaign ABC
    Assistants
      PR Checker
      Bug Tracker
    Workspace
      myfile.md
      myotherfile.md
    Agents
      Work Owner
        Subagent 1
        Subagent 2
    Tasks
      add dropdown menu      [x][x][ ][ ][ ]
      upgrade node.js        [x][x][x][x][ ]
      check accessibility    [ ][ ][ ][ ][ ]
```

---

## 2. Requirements

### Campaigns

**REQ-1.1 Create.** Code60 shall offer Create Campaign as an action separate from starting a chat. It shall ask only what the person wants to do and in which project, and shall show the two limits (section Limits) set to the person's defaults.

**REQ-1.2 Set up by the Work Owner.** When a campaign is created, its Work Owner shall name it, write `campaign.md` and ask in the chat about anything unclear.

**REQ-1.3 One Work Owner.** Code60 shall give each campaign exactly one Work Owner, whose conversation lasts as long as the campaign.

**REQ-1.3.1 Orchestrator by default.** A new campaign shall start with the assistants in the project's `templates/assistants/`, or with an Orchestrator when the project has neither that folder nor Work Owner rules of its own. Its role shall be text the person can change. Code60 shall not depend on it: a campaign without one shall work.

**REQ-1.4 One project.** Code60 shall tie each campaign to one project, and shall record the project on each task so that later versions can allow more.

**REQ-1.5 Quiet.** While a campaign has no unfinished tasks, no running agents and nothing waiting on the person, Code60 shall list it in a collapsed Quiet group. A message or any wake-up shall bring it back.

**REQ-1.6 Archive.** Only a person shall archive a campaign. Archiving shall stop its agents and every wake-up, and keep its files and history. The person can reopen it at any time.

**REQ-1.7 Ordinary chats.** Code60 shall keep ordinary project chats separate from campaigns, with no conversion between them in this version.

### Cards and page

**REQ-2.1 Cards.** Code60 shall list campaigns in the Chats page as cards that collapse, each with a tab for its chats (Work Owner, assistants and, on request, subagents), tasks, workspace files, assistants and pull requests.

**REQ-2.2 Open.** When a person selects a campaign, Code60 shall show its Campaign Home in the chat's place: its name, repository and brief, what waits on the person, its agents, its tasks with their progress, its pull requests and how many were merged in the last 24 hours. Selecting an agent or assistant shall open its conversation; the Work Owner is listed first among the agents. Selecting a file or task shall open it beside the chat or Home. Creating or reopening a campaign shall open its Work Owner's chat.

**REQ-2.3 Needs you.** When anything in a campaign waits on the person, Code60 shall show that on the campaign's card, also while it is collapsed, and list those campaigns first.

**REQ-2.4 Talk to a subagent.** Code60 shall let a person message a subagent directly, and shall tell the Work Owner about it at its next turn.

### Orchestration

**REQ-3.1 The agent decides.** Code60 shall leave to the Work Owner how to split work, which agents to use, when to test, whether to get an independent review and what to do after a failure. Code60 shall not require an order of steps.

**REQ-3.2 Tools.** Code60 shall let the Work Owner start, message, resume and stop subagents, change tasks, read checks, get an independent review, push a branch, open and update a pull request, and merge it, each as a separate action.

**REQ-3.3 Separate changes.** Code60 shall keep each subagent's code changes on its own branch and worktree, and shall not merge them into the project folder by itself.

**REQ-3.4 Way of working.** The Work Owner shall follow `campaign.md`, which the person and the Work Owner can both change at any time.

**REQ-3.5 Record.** Code60 shall record what was done with each pull request: checks, reviews and merge. When it was merged without an independent review, Code60 shall say so.

### Agreement

**REQ-4.1 Ask in chat.** When the Work Owner thinks work needs the person's agreement, or the person asks for a spec first, it shall show the file in the chat and ask whether the person approves, disagrees or wants changes.

**REQ-4.2 Keep what was approved.** When the person approves a file, Code60 shall keep a copy of that exact version and give it to the agents that build or check the work.

**REQ-4.3 Without a spec.** When the Work Owner starts a code change without asking for agreement, it shall say so in the chat.

**REQ-4.4 Private.** Code60 shall keep workspace files out of the project's repository unless the person asks for one to be added.

### Tasks

**REQ-5.1 File.** Code60 shall store each task at `tasks/<task-id>/task.json` in the workspace. That file is the only authoritative copy.

**REQ-5.2 Contents.** A task shall have a title, a status (open, in progress, blocked, done or cancelled), optional notes, an ordered list of steps, and links to agents, files and pull requests.

**REQ-5.3 Flexible steps.** The Work Owner shall write the steps and may add, remove, reword or reorder them at any time. Code60 shall set no fixed stages and need no approval for a change.

**REQ-5.4 Progress.** Code60 shall show one segment for each step, filled when the step is done, or one bar when there are many, and show the step's words on hover, on focus and in the open task.

**REQ-5.5 Links.** When a subagent is started for a task, or a pull request is opened for one, Code60 shall add the link itself.

**REQ-5.6 Direct edits.** The person shall be able to add a task and change its title, status, notes and steps without an agent turn.

**REQ-5.7 Files from anywhere.** When a task file is changed by any program, Code60 shall show the change within 5 seconds while the cards are visible, and in the next agent read. An unreadable file shall not hide the others.

**REQ-5.8 No lost edits.** If a task changed since the writer read it, then Code60 shall refuse the write and return the current version.

### Coming back

**REQ-6.1 Brief.** When a person opens a campaign after at least four hours away and something changed, its Work Owner shall write a re-orientation brief: where things stand, what changed, what needs the person and what it suggests next.

**REQ-6.2 At once.** While the brief is being written, Code60 shall already show what is waiting on the person and shall accept messages.

**REQ-6.3 Catch me up.** Code60 shall offer a Catch me up button that asks for a new brief at any time.

**REQ-6.4 Nothing new.** When nothing changed, Code60 shall show the last brief with its date and start no agent turn.

### Waking up

**REQ-7.1 Sources.** Code60 shall wake a Work Owner for the person's messages, its own subagents and assistants, its schedules, events on pull requests the campaign opened (comments, reviews, checks that failed or all passed, merge, close) and new files in `inbox/`.

**REQ-7.1.1 To whoever asked.** When an assistant started a subagent or a review, opened a pull request, or asked for an action the person must confirm, Code60 shall send what comes of it to that assistant. Once the assistant is archived, Code60 shall send it to the Work Owner.

**REQ-7.2 Inbox.** When a file is added to `inbox/` and has stopped changing, Code60 shall tell the Work Owner once. Files that arrive together shall be sent together.

**REQ-7.3 Handled.** The Work Owner shall move a handled file to `inbox/handled/`. Code60 shall find files added while it was closed when it starts.

**REQ-7.4 Other files.** Changes elsewhere in the workspace shall not wake anyone. Code60 shall name files and tasks that others changed at the Work Owner's next turn.

**REQ-7.5 No authority.** Inbox files, pull request comments and other outside text shall reach agents as information. They cannot approve anything or change a limit.

### Assistants

**REQ-8.1 In a campaign.** Code60 shall let a person add assistants to a campaign, each with a name, instructions, its own lasting chat and a goal with check-ins.

**REQ-8.2 Quiet check-ins.** When nothing an assistant watches has changed, Code60 shall skip its check-in without an agent turn.

**REQ-8.3 Report by default.** Where its instructions give it no work of its own, an assistant shall report what it finds to the Work Owner, which decides what happens.

**REQ-8.4 Own duties.** Where an assistant's instructions give it work to do itself, it may start its own subagents. It shall add a task first, so that the person and the Work Owner can see the work.

**REQ-8.5 Elsewhere.** Custom Assistants outside campaigns shall keep working as they do today.

**REQ-8.6 Side chats.** Code60 shall let a person have side chats in a campaign: chats for ad hoc work with an assistant's context and tools, but no special instructions, schedule or standing job. A side chat shall message only its own Work Owner and shall never become an assistant. Relay and a Work Owner may ask for one only when the person asks, and the person confirms it. The full requirements are kept with the campaign's specifications as `campaign-side-chats`.

### Limits

**REQ-9.1 How far.** Code60 shall let the person choose, for each campaign, how far its agents may go by themselves: report only, up to a pull request, or merge. The default shall be merge (changed by the person on 2026-12-22; it was up to a pull request).

**REQ-9.2 Past the limit.** When an agent asks Code60 to go further than the limit, Code60 shall do nothing until the person confirms that one action.

**REQ-9.3 Spending.** Code60 shall let the person set a daily limit on agent time for each campaign. At the limit it shall start no further turns that day, except to answer the person, and shall show that on the campaign's row.

**REQ-9.4 Everyone.** Both limits shall cover the Work Owner, its subagents and the campaign's assistants together. No agent can change them.

**REQ-9.5 Nothing else.** Code60 shall enforce no other way of working. GitHub's own branch rules still apply.

### Removing the old model

**REQ-10.1 Remove.** Code60 shall remove the Specs page, the Factory page and line, the spec and Factory tools, plans, and Workflows with their pages, chat tools, MCP server tools and scheduled workflow jobs.

**REQ-10.2 No conversion.** Code60 shall not convert existing specs, Factory items, plans or workflows.

**REQ-10.3 Keep files.** Code60 shall leave the old `Capabilities` folder on disk.

---

## 3. Design

### What is reused

| Need | Today | Change |
|---|---|---|
| Cards | `src/renderer/carbon/tree.tsx` for workspace files | Add a card per campaign with five tabs and progress bars |
| Conversations | `chat-workspace.tsx` shows orchestrator and worker chats | Add the brief above the Work Owner's chat |
| Files beside the chat | `file-panel.tsx`, project files only | Add the workspace as a second root |
| Workspace | `src/platform/capability-files.ts` and `specs/files.ts`: safe paths, conflict checks, history | Key them by campaign |
| Work Owner | `src/application/spec-chats.ts`: one lasting chat per spec | One per campaign, without the Factory decision points |
| Tasks | `src/bridge/plans.ts`: titles, steps, progress | Keep the shape; drop acceptance, revisions and worker rules |
| Subagents | Dispatch, send, resume and stop tools. `exploratory` already keeps changes in a separate worktree | Make that the only behaviour in a campaign |
| Delivery | `factory/builds.ts`: push, open, review, checks, merge, update from base | Expose as tools, keyed by branch instead of workflow |
| Messages | The lasting mailbox and `agent-routes.ts` | Add campaign and assistant addresses |
| Schedules | `src/automation`, which survives restarts and skips quiet runs | Let campaign assistants own goals |
| Assistants | `src/application/custom-agent-store.ts` | Add an optional campaign |

### Workspace

`.code60_workspace/Campaigns/<project>/<title> <id>/`, beside the database:

```text
campaign.md
inbox/
  handled/
tasks/
  dropdown-7f3a9c/
    task.json
```

Everything else is up to the campaign. `campaign.md` is free text: purpose, how it works, whether it uses specs and where. Code60 gives it to the Work Owner and its assistants but does not interpret it. Limits are kept in the database, not in this file, so an agent cannot raise them by editing it.

### Task file

```json
{
  "format": 1,
  "id": "dropdown-7f3a9c",
  "title": "Add dropdown menu",
  "status": "in_progress",
  "notes": "Reuse the existing menu component.",
  "steps": [
    { "text": "Find the menu component", "done": true },
    { "text": "Add the dropdown", "done": true },
    { "text": "Test with a keyboard", "agent": "claude-20261221-101500" },
    { "text": "Get a review" },
    { "text": "Open the pull request" }
  ],
  "agents": [{ "id": "claude-20261221-101500", "label": "Keyboard test" }],
  "files": [{ "path": "menu-notes.md" }],
  "pullRequests": [{ "repository": "acme/shop", "number": 412 }],
  "project": "acme-shop"
}
```

- Only `format`, `id`, `title` and `status` are required, so a person can write one by hand. `id` equals the folder name.
- Unknown fields are kept. A newer `format` is shown as unreadable and never changed.
- There is no index. The list reads the folder, so nothing needs rebuilding.
- More than ten steps are shown as a count, such as "7 of 14".
- Done and cancelled tasks are in a closed group.

### Tools

| Tool | Used for |
|---|---|
| `code60_tasks` | List (by owner too), read, create and update tasks, append a note, and claim, release or (Work Owner only) assign a task's owner |
| `code60_workspace` | Search, list, read, write and move workspace files |
| `code60_ask_person` | Show a question, or a file with Approve, Disagree and Request changes |
| Existing worker tools, with an optional task | Start, message, resume and stop subagents |
| `code60_deliver` | Push a branch, open or update a pull request, update from the base branch |
| `code60_review` | Get a read-only independent review of a branch |
| Existing GitHub tools | Read checks, rerun failures, comment and merge |

- The campaign comes from the session Code60 keeps, so no call has to name it.
- When several subagents' changes belong together, the Work Owner decides how to combine them, for example by starting one subagent from another's branch.
- `code60_ask_person` does not pause anything. The answer arrives as a message, and the Work Owner may continue with other work. A plain reply in the chat works as well as the buttons.
- Tool results describe what happened and never prescribe a next step.

### Limits in practice

Each delivery tool checks the limit. Past it, the tool returns "Waiting for the person" and Code60 shows the action with a Confirm button, such as **Merge pull request 412**.

**What this cannot do.** Agents run on the person's computer and can use a shell. An agent that ran `git push` or `gh pr merge` itself, with the person's own login, would bypass Code60's tools. Agents are told not to. Code60 shows a merge or pull request that did not come through its tools. Branch protection on GitHub is the firm way to stop a merge, and the limit's help text says so.

Agent time is used for spending because Code60 measures it for every provider. Token counts are estimates, and subscriptions have no price per turn.

### Waking up

All sources post to the Work Owner's mailbox, which already holds messages while an agent is busy and across restarts.

- **Inbox.** The backend checks `inbox/` of each campaign that is not archived every 10 seconds and at startup. A file counts as settled when its size and time are the same in two checks. Code60 remembers what it has sent, so each version is sent once. A large or non-text file is named without its contents.
- **Pull requests.** Code60 reads each open pull request about once a minute while it runs. Reading comments and reviews is new.
- **Loops.** A campaign's own comments and pushes do not wake it. The daily limit bounds anything missed.
- **Code60 closed.** Nothing wakes while it is closed. Events are picked up at the next start.

### Brief

Code60 keeps the time of the person's last visit and the events since. On return it asks the Work Owner for a brief, with those events as data. The reply is saved in the chat and shown at the top of the campaign. If the daily limit is reached, the brief is still written, because the person asked by opening it.

### Relay

Relay loses its Factory tools. It can list campaigns and message their Work Owners. It does not create, archive or change the limits of a campaign.

### Removing Workflows

- The Factory builds with the workflow engine, so Workflows can only go with or after the Factory. The delivery operations in `factory/builds.ts` must stop depending on workflow records first.
- `src/core/agent-budget.ts` is used only by the engine today. Keep its time counting if it suits the daily limit.
- A scheduled job can run a prompt or a workflow. Prompt jobs stay. Saved workflow jobs are listed to the person, then removed with their feature. The scheduler must still open its saved data when it holds such a job.
- Programs that start workflows through Code60's MCP server stop working. This version offers no replacement for them.

### Rules and docs

- Replace the Factory and spec pages in `knowledge/subsystems/`, and update `knowledge.ts`, the C4 model and `src/contracts/versions.ts`.
- Old database tables stay unread. Opening the database needs no migration of their contents, so `VER-4.2.2` (no data lost) holds.
- New Work Owner, brief and assistant prompts need catalog entries and evals. Evals of removed prompts go with them. Recording new ones is a billed live run and needs approval each time.

### Risks

- **The Work Owner makes poor choices.** Nothing fixed catches them. The person sees tasks, branches, reviews and merges, can correct `campaign.md`, and holds the merge by default.
- **A long conversation loses detail.** Decisions belong in the workspace and tasks, not only in the chat. The Work Owner's instructions say so.
- **Agents keep each other busy.** Reports between them can start turns. The daily limit bounds the cost.
- **Removing the Factory removes safeguards** built up over time, such as recovery after a restart in the middle of a merge. The delivery tools must keep that handling. It is part of stage 2, not a later fix.

### Not in this version

- Turning a chat into a campaign, and templates.
- Campaigns across several projects.
- Copying specs into the repository by default.
- Waking on new GitHub issues, Slack or webhooks, except through a script that writes to `inbox/`.
- Sync between computers, and agent transcripts in the workspace.

---

## 4. Plan

Each stage is usable by itself. Later stages may change after the person has used the earlier ones.

### Stage 1: Core

Requirements: 1.1 to 1.4, 1.6, 1.7, 2.1 to 2.4, 3.1, 3.3, 3.4, 4.1 to 4.4, 5.1 to 5.8.

1. Campaign store, workspace and task files.
2. Work Owner chat, its instructions and tools, and subagents on their own branches.
3. Create Campaign, the cards, and files and tasks beside the chat.

Usable when a person can create a campaign, agree on a file, watch subagents work through tasks, and restart Code60 without losing anything. Changes stay on local branches. The old features remain until stage 2.

### Stage 2: Delivery, limits and removal

Requirements: 3.2, 3.5, 9.1 to 9.5, 10.1 to 10.3.

1. Delivery and review tools keyed by branch, with today's handling of restarts, unknown GitHub answers and changed heads.
2. Both limits and the confirmations.
3. Removal of the old features, once a real change has been merged from a campaign. Check first that no Factory build or workflow is running.

Usable when a change goes from request to merge, a limit stops a merge until confirmed, and stopping Code60 at each delivery step never opens or merges twice.

### Stage 3: Coming back

Requirements: 1.5, 6.1 to 6.4.

Usable when returning after a day gives a correct brief, and returning with nothing changed starts no agent turn.

### Stage 4: Waking up and assistants

Requirements: 7.1 to 7.5, 8.1 to 8.5.

Usable when an inbox file, a review comment and a schedule each wake the Work Owner once, and a Bug Tracker reports a finding that becomes a task.

---

## Decisions

**From the interview**

1. Campaign is the unit. Specs are optional files inside it.
2. Only agents orchestrate. The Factory line goes.
3. Agreement is a conversation about a file, not a stage.
4. Code60 enforces two limits and nothing else. New campaigns may merge without asking (changed 2026-12-22).
5. Task steps are written by the Work Owner. There are no fixed stages.
6. The Work Owner writes a brief when the person returns, and on request.
7. Schedules, own pull requests and `inbox/` wake a campaign. Other file changes do not.
8. Assistants report by default and act alone where their instructions say so.
9. Creating a campaign is explicit and separate from chats. Each has one project.
10. Quiet is automatic. Archiving is the person's choice.
11. The old features, including Workflows, are deleted without conversion.

**Filled in while writing, then approved with the spec**

12. The build order in section 4.
13. The spending limit is agent time per day.
14. "Away" means at least four hours.
15. Plans go everywhere, including Relay and ordinary chats.
16. The old spec files stay on disk.
