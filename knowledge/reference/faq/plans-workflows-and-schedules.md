---
id: KB-REF-016
title: "FAQ: Plans, Workflows, and Scheduled Jobs"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on Code60 Plans versus Workflows, provider planning modes, and Scheduled Jobs execution and recovery.
updated: 2026-12-15
code_refs:
  - src/core/workflow-engine.ts
  - src/core/workflow-machine.ts
  - src/core/workflow-state.ts
  - src/application/workflow-chat-tools.ts
  - src/application/plans.ts
  - src/automation/scheduler.ts
related:
  - KB-REF-014
  - KB-OPS-001
tags:
  - faq
  - plans
  - workflows
  - scheduler
---

# FAQ: Plans, Workflows, and Scheduled Jobs

> **Applies to:** Code60 `v1.0.0-alpha.19` · **Last update:** `2026-12-14`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Plans and Workflows

### What is the difference between Plans and Workflows?

**Plans** guide interactive chat orchestration in Code60 Gateway, while Workflows run standalone multi-task coding runs inside **Code60 Gateway**.

- **Execution and providers:** Both **Plans** and **Workflows** run on any active **Agent Provider** through ACP. **Plans** run inside chat (**Relay**, **Custom Assistants**, or project chats), while **Workflows** start manually under **Factory → Templates** or on a cadence under **Factory → Schedules**.
- **Structure and verification:** A **Plan** is an optional task list that an orchestrator revises in chat and executes by dispatching interactive Code60 workers. A **Workflow** defines up to 100 tasks with independent verification criteria, optional check commands, and automatic repair and retry limits. Its tasks run one after another, or several at the same time when Run tasks in stages is on.
- **When a Workflow reaches a limit:** Running out of retries or time, or a provider that needs sign-in, no longer fails the run. The run decides for itself or pauses to ask you with an **Inbox** alert, and **Ask me before raising a limit** always asks. Factory builds wait the same way.
- **Changes and lifecycle:** **Plans** integrate worker edits with message-level **Undo**, while **Workflows** keep all edits inside a separate Git worktree without automatic apply or **Undo**. Both continue running after closing the browser and pause or stop when **Code60 Gateway** stops.

### Do Plans use my Agent Provider's planning feature?

No. Code60 **Plans** use Code60's own orchestration MCP tools (`code60_create_plan`, `code60_read_plan`, and `code60_update_plan`).

Code60 still forwards any provider **Harness mode** (including a provider's own Plan mode) when a harness offers one in the composer. Selecting a provider's Plan mode controls only that harness's internal behavior. It does not open a Code60 plan tab, enforce Code60's **Accept** button, or tie tasks to Code60 workers.

### How are Code60 Plans different from agent plans?

Code60 **Plans** are application-level plans with human approval gates and worker tracking across Code60's Two-Layer Architecture. Agent plans live inside a single provider harness.

- **Human Accept gate:** A Code60 draft plan blocks new worker dispatches in that conversation until a human clicks **Accept** on that exact revision. No agent tool can accept a Code60 plan.
- **Worker-level tracking:** After human acceptance, the orchestrator dispatches separate Code60 workers with task IDs (`planTaskId`) and reports progress with evidence notes and worker IDs.
- **Provider independence:** Code60 **Plans** work identically across every active **Agent Provider** and open in Chat's right panel with progress and execution time.
- **Safe persistence:** Code60 stores plan Markdown files under the conversation workspace (`plans/<id>.md`) and reopens the latest plan through **View Plan**. Restarting Code60 keeps the plan document without restoring execution authority.

### Can a project chat create and run Workflows?

Yes, in its own project. Ask the chat to draft a Workflow, and it saves a draft under **Drafts** on **Factory → Templates**. The chat can start it, read its progress, steer it, answer its questions, and pause, resume or stop it, as the Workflow player's buttons allow.

- The chat links each Workflow it touched with **Open in Workflows**.

- A Workflow started from a chat uses committed files only and never changes your project folder. You review its result on **Factory → Templates**.
- Permission requests stay with you on **Factory → Templates**.
- Started Workflows can't be edited or deleted. See `MCP.md` for the tools and limits.

## Scheduled Jobs

### Where do Scheduled Jobs run?

**Scheduled Jobs** run locally on the host computer inside a mandatory separate Git worktree. There is no cloud runner or remote service.

- **Local backend:** Code60 Gateway runs each job directly on the host machine, for as long as Code60 itself is running. Code60 installs no background service, and the machine must stay awake.
- **Separate Git worktree:** Each run creates a separate Git worktree from the job's local repository and base branch. Single-prompt jobs run one headless turn under an explicit deny-by-default allowlist, while workflow jobs run multi-task **Workflows** with an `autoApprove` option. Both receive Code60's read-only Vector Codebase Search tools without external MCP servers or implicit memory.
- **Manual review:** Code60 keeps the worktree, transcript, and diff on disk and never automatically applies, merges, commits, or pushes changes.

### What kinds of jobs can Scheduled Jobs run?

**Scheduled Jobs** uses an extensible action model that currently supports **Single prompt** jobs and **Workflow** jobs.

- **Single prompt jobs:** A single-prompt job runs one headless turn inside a separate Git worktree from the local base branch. It uses an explicit deny-by-default tool allowlist and records a transcript and diff in **Execution history**.
- **Workflow jobs:** A workflow job launches a multi-task **Workflow** from the local base branch with repairs, retries, and an `autoApprove` toggle. With `autoApprove` on, the run answers with a once-only allow option and cancels any request that offers none. With it off, permission requests pause the run for human review, which offers only once-only choices.
- **Live workflow interaction:** Every workflow run from **Scheduled Jobs** appears inside **Factory → Templates** with a **Scheduled** tag. A user can inspect activity, pause, resume, steer, answer questions, or stop the run there.

### Do Scheduled Jobs automatically resume when I restart my computer?

Future occurrences resume when Code60 Gateway is running again, while incomplete prompt runs and occurrences during downtime never replay.

- **Startup after a restart:** Code60 does not start itself at login. Start it again yourself, or give its Docker container a restart policy. Future occurrences from **Scheduled Jobs** then continue on their normal cadence.
- **No catch-up or prompt replay:** Code60 never catches up on downtime occurrences and never replays a single-prompt run that stops during a reboot. Active **Workflow** runs still use **Workflows** restart reconciliation under **Factory → Templates** and re-attach their status in **Scheduled Jobs**.
- **Uncertain leftover processes:** If a reboot leaves uncertain process ownership behind, Code60 pauses new launches. A user must confirm the old process no longer runs and clear the block in **System → Services**.

### Do Scheduled Jobs re-try automatically?

Not by default. **Scheduled Jobs** never retry occurrences that fail, time out, or overlap with another active job.

The **Retry failed work** switch on the **Debugger** page lets **Relay** run a failed job again, once for each failure. The switch starts off because each retry uses the provider behind **Relay**. A job that could not start never gets a retry.

The same switch lets **Relay** put a spec from **Needs attention** back in the **Factory** queue, once for each stop. It uses the revision you approved. It is refused when the spec changed after your approval or used up its builds.

Single-prompt jobs run one headless turn, while workflow jobs still apply their own in-run verification, repair passes, and fresh-session retries within that single run. Concurrency lanes enforce per-type limits and allow at most one active job per repository checkout. Code60 records every outcome in **Execution history** so a user can review results and click **Run** manually when ready.

A job that fails also opens a **Debugger** case.

### Can a chat wake itself later?

Yes. **Relay**, a **Custom Assistant**, or a project chat can set a timer with a note to itself. For example, the note can be a reminder to check a build or pull request.

- **When a timer fires:** A timer fires once after a delay, at an exact time, or on a repeating interval. Code60 sends its note to the chat at the chat's next free turn.
- **Limits:** Each chat holds up to 10 timers. The first wake-up falls between 10 seconds and 7 days ahead, and a repeating interval runs from 1 minute to 7 days.
- **Seeing and stopping timers:** The chat composer lists each timer with its note and next wake-up time. **Cancel** stops that timer.
- **Stopped chats:** After a person stops a chat, its wake-ups wait for that person's next message. Wake-ups of a repeating timer that come due meanwhile merge into one.
- **Restarts:** Timers last through a chat restart. They live in backend memory, so they end when Code60 stops.
