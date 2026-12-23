---
id: KB-SUB-007
title: Assistants in a Workstream
domain: subsystems
kind: subsystem
status: active
summary: What an assistant in a workstream may do, when a check-in is skipped, how it reports to the Work Owner, how the limits cover it, and what archiving does.
updated: 2026-12-23
code_refs:
  - src/application/assistant-workstream.ts
  - src/application/application-agents.ts
  - src/application/custom-agent-store.ts
  - src/application/plugins/workstreams/watch.ts
  - src/contracts/workstream-prompts.ts
  - src/renderer/workstreams/workstream-assistant.tsx
related:
  - KB-SUB-003
  - KB-SUB-004
  - KB-SUB-005
  - KB-SUB-006
tags:
  - workstreams
  - assistants
  - behaviour
---

# Assistants in a Workstream

An assistant looks after one thing in a workstream, such as bug reports. It is a Custom Assistant that belongs to the workstream. [Workstreams](workstreams.md) (`KB-SUB-005`) covers the rest.

## 1. Add, edit and archive

- Only a person adds, changes, archives or restores one. No agent has a tool for it.
- A new one needs a name, special instructions and a goal, and how often it checks: from every 15 minutes to once a day.
- **Check in as soon as the assistant is added** is on by default: the first check-in then starts at once, and the others follow at their interval. When it cannot start, the assistant is still added and the page says so.
- It keeps one lasting chat. It stays in the workstream it was made in, and shows only there.
- When the check-ins cannot be set, the assistant is still added and the page says so.
- Custom Assistants outside workstreams work as before.

## 2. Check-ins

- A check-in is a run of an ordinary schedule with a goal ([Turns Code60 Starts Itself](system-started-turns.md), `KB-SUB-003`). The person can run it now, pause it or end it in the chat. **Run Now** starts a check-in even when nothing changed. The assistant can set others.
- With "skip when nothing changed", Code60 compares before each run the workspace files and tasks, the state and checks of the workstream's pull requests, and the project's branches. Branches of other workstreams' subagents are left out. Turns of its own subagents count as a change.
- When all are the same the run is skipped and no turn starts. The run names what changed.
- What the assistant changed with its own tools is not a change for it.
- Each schedule is compared with its own last run. The first run after Code60 starts always goes ahead. So does one that Code60 could not compare.
- Code60 does not see changes elsewhere, such as issues or a website. A check-in on those must not be skipped.

## 3. Report

- An assistant and its Work Owner message each other. It cannot message Relay, another workstream or another assistant.
- By default it reports a finding to the Work Owner and starts nothing. The Work Owner decides what happens. This is an instruction to the agent, not a block.
- The Work Owner is told at each turn which assistants it has. A finding is information and approves nothing.

## 4. Work of its own

- Where its instructions give it work, an assistant can start subagents. Code60 refuses one that names no task of the workstream.
- The subagent works in the workstream's project on its own branch and worktree. The task lists it, and the page shows it under Agents.
- It has the workstream's task, file and delivery tools. Only the Work Owner can ask the person to agree on a file or have a branch reviewed.
- The Work Owner is told at its next turn of the tasks and files an assistant changed.

## 5. Limits

- Both limits cover assistants and their subagents. Their time counts with the Work Owner's, archived assistants included.
- At the daily limit a check-in, report or reply waits. The person is still answered.

## 6. Archiving

- Archiving the workstream stops its assistants. Their chats, goals and schedules stay. A check-in that comes due meanwhile runs once after the workstream is reopened.
- Archiving one assistant ends its schedules, as for any Custom Assistant.

## 7. Verification

`test/workstream-assistants.test.ts`, `src/application/plugins/workstreams/host.test.ts`, `src/application/agent-messages.test.ts`, `src/application/custom-agent-store.test.ts` and `test/workstreams.e2e.ts` cover this behaviour.
