---
id: KB-REF-023
title: "Capabilities: Workflows"
domain: reference
kind: reference
status: active
summary: Generated capability spec for native multi-step Workflows inside Code60 Gateway, started by the Factory or a chat's Workflow tools and shown on a spec's Workflow tab.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - automation
  - workflows
  - reference
---

# Capabilities: Workflows

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Workflows

- ID: `workflows`
- Status: shipped
- Purpose: Run ordered coding tasks, each checked by an independent verifier, in dedicated saved-file worktrees, with repairs, decisions and accepted diffs tracked. The Factory starts one to build each spec, and a chat starts one with its Workflow tools; a person no longer creates, templates, schedules or runs workflows by hand. A spec's Workflow tab shows the workflow building it in full: its tasks, activity and questions, with Pause, Resume and Stop.
- Access: Specs → a spec → Workflow tab (an Inbox workflow alert, Open Workflow on a project's Factory and a chat's Open workflow open it there); project chat agents → code60_list_workflows, code60_read_workflow, code60_read_workflow_events, code60_save_workflow_draft, code60_delete_workflow_draft, code60_start_workflow, code60_control_workflow, code60_steer_workflow and code60_answer_workflow
- Prerequisite: runtime
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: Every orchestrator can list and read a project's Workflows and their activity, save unstarted drafts, start a draft, and pause (now or after the running turn), resume, stop, steer or answer a question of a started Workflow. It never answers a permission request, never edits or deletes a started Workflow, never applies, merges, commits or pushes its work, A project chat reaches only its own project's Workflows, and Relay and Custom Assistants those of a known project whose folder they name; workers, Scheduled Job runs and agents inside a Workflow get none of these tools. Drafts follow the rules, limits and defaults of any workflow, start from the project folder's current branch unless the chat names one, and are replaced only at their current revision; at most 100 drafts are kept. A Workflow a chat starts runs from committed files on that branch, so uncommitted edits are not included, and its activity records the chat behind each change. The player shows run activity with tool calls collapsed until expanded, recorded execution time, accepted-task progress, scheduled provenance when triggered by a schedule and ordered task configuration/results. Pause and resume are available for all active workflows. Choose Stop workflow to stop permanently. Cancel has initial focus. Execution runs directly inside Code60 Gateway using your verified Code60 providers over ACP, with each workflow saved as run records and its accepted work as commits on its own code60 branches—no separate engine daemon, bundled runtime or separate workflow login is required. Automatic permission approvals default on. Work continues after closing the browser while the Code60 backend stays running; stopping the backend pauses or ends active workflows. Source files, HEAD and index stay unchanged; worktrees/evidence remain. No automatic apply or Undo integration. Read-only views never start execution. One active or uncertain workflow per source checkout. A workflow whose tasks carry stages and lanes works on the tasks of one stage at the same time, up to four (Tasks at once, 1 to 4), each lane in its own worktree, merges each accepted task into the workflow's branch, and lists every open question with its task. A coordinating agent takes part in such a workflow: it briefs the workers of each stage, answers a worker's question when the plan settles it, may resolve a merge conflict (a verifier then checks the result), checks each merged stage before the next one starts and may send one task back for repair, and proposes a plan change when a task fails. It never accepts a task, changes the plan or answers a permission request, and when it fails or is late the workflow goes on without it: the question goes to you, the conflict goes back to its task as a repair, and an unchecked stage waits for your answer. A workflow's settings can give the verifier another verified provider than the one that does the work, give the coordinator another provider, or turn the coordinator off; every provider a workflow names must be ready before it starts, and the player's details show who verifies and coordinates; at most 100 ordered tasks with 30 checks each, repair/retry allowances 0–30 (default two), optional time limits (an agent turn timeout of up to 1,440 minutes that cancels the turn and retries in a fresh session, and a workflow time limit of up to 10,080 minutes of active running time that pauses the run and asks you for more; 0 means no limit, and time paused or waiting for input never counts), and 1,000 retained workflows within 16 MiB. A task that uses up its retries asks you whether to allow more instead of failing the workflow, and each answer allows as many again as the plan's retries (at least one); a workflow at its time limit is paused, and an answer or Resume allows as much time again; a workflow whose provider needs sign-in or cannot be used is paused too, uses none of its retries, and an answer or Resume tries again; a Factory build waits at these questions as well, and is never asked for a permission. A workflow paused with a question raises the same Inbox alert as one that needs input. By default the workflow decides a reached retry or time limit itself: its coordinator allows more or passes it to you with its reason, and with no coordinator answer the limit is raised once and you are asked the next time; a workflow set to ask before raising a limit asks you every time. A start is refused before anything is created when less than 2 GB of disk space is free. After Code60 restarts, running workflows go on by themselves, and a start the last process left unconfirmed is sent again (Recover remains for one that is refused). While a workflow is open, the Ask drawer (header → Ask, or "Ask about this" beside a question) tells Relay which workflow you are looking at, so it can read it and its events, answer its questions (which allows more retries or time), steer its tasks, and pause, resume or stop it; the choices of a permission request show beside the chat as buttons only you press. Workflow details lists each limit in use: running time and each task's retries, with what is used, what is allowed and what you added. Activity is paginated with labelled excerpts above 32,768 characters per detail and a display window of 1,000 events within one million characters.
- Pages: `workflows`
- Settings sections: none
- Tools: `code60_list_workflows`, `code60_read_workflow`, `code60_read_workflow_events`, `code60_save_workflow_draft`, `code60_delete_workflow_draft`, `code60_start_workflow`, `code60_control_workflow`, `code60_steer_workflow`, `code60_answer_workflow`
