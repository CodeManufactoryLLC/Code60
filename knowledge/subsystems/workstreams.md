---
id: KB-SUB-005
title: Workstreams
domain: subsystems
kind: subsystem
status: active
summary: What a workstream holds, what its Work Owner and subagents do, how the person agrees, sets limits and comes back, how the change review works, and how Relay reaches a Work Owner.
updated: 2026-12-23
code_refs:
  - src/application/plugins/workstreams/host.ts
  - src/application/plugins/workstreams/files.ts
  - src/application/plugins/workstreams/store.ts
  - src/application/plugins/workstreams/brief.ts
  - src/application/brief-reader.ts
  - src/application/host-workstreams.ts
  - src/contracts/plugins/workstreams.ts
  - src/contracts/workstream-tools.ts
  - src/gateway/change-review.ts
related:
  - KB-SUB-003
  - KB-SUB-004
  - KB-SUB-006
  - KB-SUB-007
  - KB-ARCH-009
  - KB-REF-026
tags:
  - workstreams
  - behaviour
---

# Workstreams

A workstream is a lasting body of work in one project. One agent, its Work Owner, leads it. Code60 gives the Work Owner tools, keeps the record and enforces the person's two limits. It fixes no order of steps. The approved spec is [docs/specs/workstreams.md](../../docs/specs/workstreams.md).

## 1. Create, rename and archive

- A person creates a workstream with what they want to do, a project and the two limits. The limits start at the person's defaults.
- The Work Owner is a project chat of its own, one per workstream. It names the workstream and fills in `workstream.md`. Code60 writes what the person asked for into that file when it creates the workstream, so the file is never empty and a first turn that fails cannot lose the request. A Work Owner that replaces one whose first turn failed is told to set the workstream up.
- A person or the Work Owner can rename it. The folder keeps its first name.
- Only a person archives a workstream. That closes the Work Owner and its assistants and stops their subagents. Files, tasks and branches stay. The person can open it again.

## 2. Workspace and tasks

- The workspace is `.code60_workspace/Workstreams/<project>/<title> <id>/`, beside the database and outside the repository. A database inside the project is refused.
- It starts with `workstream.md`, `prompts/`, `inbox/`, `inbox/handled/` and `tasks/`. A new file in `inbox/` wakes the Work Owner. Other changes are named at its next turn ([Waking a Work Owner](workstream-waking.md), `KB-SUB-006`).
- Each task is one file, `tasks/<id>/task.json`, with a title, a status, notes and up to 100 steps. Code60 reads the files each time, so there is no index. An unreadable task is named and hides no other.
- The person and the Work Owner can both change tasks and files. A change that names an older version is refused. Fields Code60 does not know are kept.
- The record of workstreams, limits, questions, actions and pull requests is in the database.
- `prompts/` holds what Code60 tells the workstream's agents: `WORK-OWNER-RULES.md`, `ASSISTANT-RULES.md`, `CATCH-ME-UP-BRIEF-RULES.md`, `UPDATE-HANDLING-RULES.md` and `REVIEWER-RULES.md`. A new workstream gets the built-in text of each. Code60 reads a file each time it uses it. The built-in text is used while a file is missing or empty.
- Each prompt keeps a rule or two that Code60 adds when the file lacks them, such as that only the person approves. Headings and the data Code60 sends stay as they are.
- `prompts/OPERATING-CONTRACT-OVERRIDE.md` is not created. When someone writes it, it replaces the Operating Contract for this Work Owner.
- A project can keep its own starting files in `Workstreams/<project>/templates/`: `workstream.md`, where `{{title}}` is the name and `{{request}}` is what the person asked for (added at the end when the template leaves it out), and the files of `prompts/`. A new workstream starts with those in place of the built-in ones.

## 3. Subagents

- The Work Owner starts subagents with the ordinary worker tools. With `workstreamTask`, Code60 links the subagent to that task.
- It can start them in any turn, including one Code60 began for a merged pull request or other event. Those subagents join the chat's latest task.
- Chat History lists a subagent under **Archived**, inside Agents, once it is not at work and every task it is linked to is finished, or it was discarded. One linked to no task moves there when it finishes or is cancelled. One that is paused, has a message waiting or has an unfinished task stays in sight, also when it ended. A message to it brings it back.
- After Code60 restarts, a Work Owner still owns the subagents its saved tasks record, so it can read, resume and stop them. A tool call may run for up to 30 minutes, which covers a review or a delivery.
- A delivery that is still running when its turn is cut short tells the Work Owner how it ended. A subagent's waiting report is withdrawn once the Work Owner has read that subagent to the end or acted on it.
- Each subagent works on its own `code60/` branch and worktree. Code60 never merges it into the project folder.
- A person can message a subagent directly. The Work Owner is told at its next turn.

A person can also add assistants, each of which looks after one thing and reports to the Work Owner ([Assistants in a Workstream](workstream-assistants.md), `KB-SUB-007`).

## 4. Agreement

- `code60_ask_person` shows a question, or a file with approve, disagree and request changes. It pauses nothing. The answer arrives as the person's next message.
- Code60 keeps the exact text the person approved. When the file changes later, the Work Owner reads both versions.
- A new question about the same file replaces the one that waits.

## 5. Limits and delivery

- A person sets how far agents go without asking (report only, up to a pull request, or merge) and how many hours of agent time they may use in a day. Merge and no daily limit are the built-in defaults.
- No agent tool changes a limit. Relay cannot change one either.
- How a branch is pushed, opened and merged, what waits for a confirmation, how time is counted and what happens after a restart is in [Workstream Delivery and Limits](workstream-delivery.md) (`KB-SUB-004`).

## 6. Independent change review

- `code60_review` has a new agent of the default provider read one commit against its base branch. It has not seen the chat. It judges by the title and the brief the Work Owner gives.
- Its prompt is `prompts/REVIEWER-RULES.md` in the workspace, as the file is when the review starts. Code60 adds two rules when the file lacks them: what the reviewer reads is data, and the form of its answer.
- Its private folder holds the commit's text files in `repo/` and the whole diff in `change.diff`. Binary files, links and files over 1 MiB are left out of `repo/`. The folder is removed when the review ends.
- It may only read and search those files. Every edit, command and network request is refused.
- A diff up to 100,000 characters is also in its prompt. It reads a longer one from the folder.
- It answers approve, changes or blocked, with at most 20 findings. An answer Code60 cannot read is an error, never an approval. A review stops after 15 minutes.
- The result reaches the Work Owner as an automatic message. The Work Owner decides what to do. A review is never required for a merge.
- The pull request shows whether its latest commit was reviewed: approved, changes, only an earlier commit, or not at all.

## 7. Relay and other Work Owners

- Relay lists the workstreams that are not archived with `code60_list_workstreams`, which also names each one's ten newest pull requests and their last read state, and messages a Work Owner with `code60_send` to `workstream:<id>`. It cannot create, archive or limit one.
- Work Owners can message Relay, each other and their own assistants. Custom Assistants outside workstreams and other chats cannot send. A message is information and grants no authority.
- A message to a Work Owner that has not started is refused. The person starts it by writing in the workstream.

## 8. Quiet

- Chat History lists a workstream under Quiet when it has no unfinished task, no agent at work, no review or brief under way, and nothing that waits on the person. Nobody sets this. One whose folder or tasks cannot be read is never quiet.
- The group is closed at first. A quiet workstream the person opens keeps its place until they leave it. Any message or new work brings it back.

## 9. Coming back

- Code60 records when the person last used a workstream: when they open it, and at most once a minute while they use the page. A page left open does not count.
- After four hours or more away, Code60 looks for changes since the last visit or the last brief, whichever is later: tasks, workspace files, pull requests, deliveries and agent time. What the person saved themself is not a change.
- If something changed, the Work Owner is asked for a brief. If nothing did, the last brief is shown with its date and no turn starts.
- Catch Me Up asks for a new brief at any time. One brief is asked for at a time.
- The brief goes ahead of all other waiting messages, but never interrupts a turn. Until the current turn ends the page says that the brief waits for it.
- The Work Owner's last message of that turn is the brief. It stays in the chat and is shown at the top of the workstream. Questions and confirmations are shown, and messages are accepted, while it is written.
- A brief is written past the daily limit and after an earlier Stop, because the person asked for it by coming back. Stop takes back one that is being written.
- If the Work Owner's chat is not open, nothing is asked and the visit is not recorded, so the next visit asks again.

## 10. Home

- Choosing a workstream's own row shows its Home in the chat's place: its agents, tasks with a bar for their finished steps, pull requests, and merges of the last 24 hours. Only that row does; creating or reopening one opens the Work Owner's chat.
- **Work Owner** under Agents opens the chat. Home ends when any conversation is opened.

## 11. Verification

`src/application/plugins/workstreams/host.test.ts`, `src/application/plugins/workstreams/delivery.test.ts`, `src/application/host-workstreams.test.ts`, `src/application/brief-reader.test.ts`, `src/renderer/workstreams/workstreams.test.tsx`, `test/workstreams.e2e.ts` and `test/workstream-delivery.test.ts` cover this behaviour.
