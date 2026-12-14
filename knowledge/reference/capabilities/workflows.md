---
id: KB-REF-023
title: "Capabilities: Workflows"
domain: reference
kind: reference
status: active
summary: Generated capability spec for native multi-step Workflows inside Code60 Gateway, run from the Workflows page or by a project chat's Workflow tools.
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
- Purpose: Save a workflow you run often as a template with up to 20 parameters, written in task text as {{name}}; a task can repeat once for each item of a list parameter (one item per line), so one template can produce a different number of tasks each run, up to 100; copies run one after another or at the same time (one stage, a lane each, 12 to a stage), and template tasks can hold stages; Use fills them in on a Parameters page (in place of Describe), remembers the repository the template last ran in, and shows the values and every filled-in task, including check commands, before Start. Templates are kept on this machine only. From Execution history, open the player for one run (runs started from Scheduled Jobs are marked Scheduled), edit a copy for fresh review, or save a run as a template. Create ordered coding workflows with the New workflow wizard (Setup: repository, provider and optional title; Describe: draft tasks from a prompt or write them yourself; Tasks: edit the ordered list, or turn on Run tasks in stages to give each task a stage, a lane (Lane A to Lane L) and the earlier tasks it needs, so tasks in one stage run at the same time, with any stage problem said on the task that causes it; Start: review, optional Advanced settings, then Start workflow), choosing any verified Code60 provider and explicitly starting them in dedicated saved-file worktrees, or schedule recurring workflows from Scheduled Jobs off a local base branch. A copy of a past workflow keeps its stages, and the drafting assistant keeps them and adds stages only when asked for tasks at the same time. Track independent verification, repairs, decisions and accepted diffs.
- Access: Factory → Templates tab (also Automations → Workflows and Apps → Workflows, which open it); project chat agents → code60_list_workflows, code60_read_workflow, code60_read_workflow_events, code60_save_workflow_draft, code60_delete_workflow_draft, code60_start_workflow, code60_control_workflow, code60_steer_workflow and code60_answer_workflow
- Prerequisite: runtime
- Agent access: existing-tools
- Confirmation: Existing permissions apply.
- Limits: A project chat's assistant can list and read this project's Workflows and their activity, save unstarted drafts (listed under Drafts on the Workflows page, marked Chat, where the person can open or delete them), start a draft, and pause (now or after the running turn), resume, stop, steer or answer a question of a started Workflow. It never answers a permission request, never edits or deletes a started Workflow, never applies, merges, commits or pushes its work, and cannot reach another project's Workflows; Relay, Custom Assistants, workers, Scheduled Job runs and agents inside a Workflow get none of these tools. Drafts follow the wizard's rules, limits and defaults, start from the project folder's current branch unless the chat names one, and are replaced only at their current revision; at most 100 drafts are kept. A Workflow a chat starts runs from committed files on that branch, so uncommitted edits are not included, and its activity records the chat behind each change. The player shows run activity with tool calls collapsed until expanded, recorded execution time, accepted-task progress, scheduled provenance when triggered by a schedule and ordered task configuration/results. Pause and resume are available for all active workflows. Choose Stop workflow to stop permanently. Cancel has initial focus. Execution runs directly inside Code60 Gateway using your verified Code60 providers over ACP, with each workflow saved as run records and its accepted work as commits on its own code60 branches—no separate engine daemon, bundled runtime or separate workflow login is required. Automatic permission approvals default on. Work continues after closing the browser while the Code60 backend stays running; stopping the backend pauses or ends active workflows. The Describe step uses the Carbon prompt line with Send and Stop and a 16,000-character input limit. Prompt drafting uses the verified primary provider, bounded root README/package scripts and no tools; generated fields never start work. Source files, HEAD and index stay unchanged; worktrees/evidence remain. No automatic apply or Undo integration. Read-only views never start execution. One active or uncertain workflow per source checkout across manual and scheduled runs. A workflow whose tasks carry stages and lanes (the wizard does not write these yet) works on the tasks of one stage at the same time, up to four (Advanced settings: Tasks at once, 1 to 4), each lane in its own worktree, merges each accepted task into the workflow's branch, and lists every open question with its task. A coordinating agent takes part in such a workflow: it briefs the workers of each stage, answers a worker's question when the plan settles it, may resolve a merge conflict (a verifier then checks the result), checks each merged stage before the next one starts and may send one task back for repair, and proposes a plan change when a task fails. It never accepts a task, changes the plan or answers a permission request, and when it fails or is late the workflow goes on without it: the question goes to you, the conflict goes back to its task as a repair, and an unchecked stage waits for your answer. Advanced settings can give the verifier another verified provider than the one that does the work, give the coordinator another provider, or turn the coordinator off; every provider a workflow names must be ready before it starts, and the Start page and the player's details show who verifies and coordinates; at most 100 ordered tasks with 30 checks each, repair/retry allowances 0–30 (default two), optional Advanced settings time limits (an agent turn timeout of up to 1,440 minutes that cancels the turn and retries in a fresh session, and a workflow time limit of up to 10,080 minutes of active running time that fails the run; 0 means no limit, and time paused or waiting for input never counts), and 1,000 retained workflows within 16 MiB. Activity is paginated with labelled excerpts above 32,768 characters per detail and a display window of 1,000 events within one million characters. Drafting is bounded to 20 messages, 120 seconds, and 160,000 characters each for composed context and output.
- Pages: `workflows`
- Settings sections: none
- Tools: `code60_list_workflows`, `code60_read_workflow`, `code60_read_workflow_events`, `code60_save_workflow_draft`, `code60_delete_workflow_draft`, `code60_start_workflow`, `code60_control_workflow`, `code60_steer_workflow`, `code60_answer_workflow`
