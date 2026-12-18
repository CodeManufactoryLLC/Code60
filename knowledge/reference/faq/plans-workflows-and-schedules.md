---
id: KB-REF-016
title: "FAQ: Plans, Workflows, Schedules, and Scheduled Jobs"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on Code60 Plans versus Workflows, provider planning modes, Workflow check commands, conversation schedules, and Scheduled Jobs execution and recovery.
updated: 2026-12-17
code_refs:
  - src/core/workflow-engine.ts
  - src/core/workflow-machine.ts
  - src/core/workflow-state.ts
  - src/application/workflow-chat-tools.ts
  - src/application/plans.ts
  - src/automation/scheduler.ts
  - src/automation/schedules.ts
related:
  - KB-REF-014
  - KB-REF-025
  - KB-OPS-001
tags:
  - faq
  - plans
  - workflows
  - scheduler
---

# FAQ: Plans, Workflows, Schedules, and Scheduled Jobs

> **Applies to:** Code60 `v1.0.0-alpha.22` · **Last update:** `2026-12-17`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Plans and Workflows

### What is the difference between Plans and Workflows?

**Plans** guide interactive chat orchestration in Code60 Gateway, while Workflows run standalone multi-task coding runs inside **Code60 Gateway**.

- **Execution and providers:** Both **Plans** and **Workflows** run on any active **Agent Provider** through ACP. **Plans** run inside chat (**Relay**, **Custom Assistants**, or project chats). The **Factory** starts a **Workflow** to build each spec, and a chat starts one with its Workflow tools.
- **Structure and verification:** A **Plan** is an optional task list that an orchestrator revises in chat and executes by dispatching interactive Code60 workers. A **Workflow** defines up to 100 tasks with independent verification criteria, optional check commands, and automatic repair and retry limits. Its tasks run one after another, or several at the same time when Run tasks in stages is on.
- **When a Workflow reaches a limit:** Running out of retries or time, or a provider that needs sign-in, no longer fails the run. The run may raise one task's retries or its own time limit twice at most, then asks you with an **Inbox** alert. **Ask me before raising a limit** asks every time.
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

Yes, in its own project. Ask the chat to draft a Workflow, and the chat saves a draft. The chat can start it, read its progress, steer it, answer its questions, and pause, resume or stop it.

- **Drafts:** No page opens a draft. Only an agent's Workflow tools read, start or delete one.
- **Workflow view:** A Workflow that builds a spec shows on that spec's **Building** tab, and the chat's **Open workflow** link opens it there. A Workflow outside any spec has no view.
- **Factory builds:** A project chat can read a Factory build, but it cannot pause, stop, steer or answer one. The spec's own chat makes the build's decisions. See [Which chat follows a spec?](factory-and-specs.md#which-chat-follows-a-spec)
- **Files:** A Workflow that a chat starts reads only files in Git commits and never changes the project folder.
- **Permission requests:** Only a person answers a permission request, in the workflow view.
- **Limits:** No tool edits or deletes a Workflow after its start. See `MCP.md` for the tools and limits.

### Does Code60 run a Workflow's check commands?

Code60 runs only the check command in a Factory's settings. It never runs a check that a plan lists.

- **Factory check command:** After the verifier accepts a task, Code60 runs the command in the task's folder for up to 30 minutes. The task passes only when the command exits with 0.
- **A check that fails:** The task goes back to its worker with the end of the command's output.
- **Plan checks:** The verifier must report each check in a plan as a pass. Code60 does not run them, because an agent can write a plan.

<<<<<<< HEAD
### Can Relay run the Factory?

Yes. **Relay** answers for each spec from its approval to its merge, and needs no switch or confirmation for each step.

- **Relay's actions:** It reads a project's Factory line and approves a spec when all of its steps have text. It also uses **Queue**, **Continue**, **Back to Ready** and **Pull now**.
- **Checks:** Each action names the spec revision that Relay read. Code60 refuses it when the spec changes in the meantime. The spec's note says when Relay acted.
- **People only:** A person turns a Factory on or off, changes its settings and limits, and answers permission requests. Custom Assistants and project chats get none of these tools.

### How do I answer a Factory step that stopped?

Press a button on the question in the build's workflow or on the spec's Factory card.

- **Choices:** Repair or take the step again, leave it for you, or move back to Ready.
- **Note:** An optional note goes to the repair as guidance.
- **Text answers:** A chat's text answer alone takes the first choice, and the text becomes its note. A question saved before choices existed still takes text, and the step is taken again.
- **Status:** Until the Factory takes the step, the workflow shows **Handed back to the Factory** with your choice.

## Scheduled Jobs
||||||| eafb7e21
### Can Relay run the Factory?

Yes. **Relay** answers for each spec from its approval to its merge, and needs no switch or confirmation for each step.

- **Relay's actions:** It reads a project's Factory line and approves a spec when all of its steps have text. It also uses **Queue**, **Continue**, **Back to Ready** and **Pull now**.
- **Checks:** Each action names the spec revision that Relay read. Code60 refuses it when the spec changes in the meantime. The spec's note says when Relay acted.
- **People only:** A person turns a Factory on or off, changes its settings and limits, and answers permission requests. Custom Assistants and project chats get none of these tools.

## Scheduled Jobs
=======
## Schedules and Scheduled Jobs
>>>>>>> 5be18c6e8cacf0c80a122d5f9244144b1a9a6e2b

### Can I still create or run Scheduled Jobs?

You can run, pause, resume and end a job, but no page creates or edits one. **System → Schedules** lists each job under **Background Jobs**, with **Run Now**, **Pause**, **Resume** and **End**. The old **Scheduled Jobs** link opens that page.

- **Jobs from an earlier release:** Such a job keeps its schedule and still runs in Code60 Gateway. **System → Schedules** shows its next run and status, but not its history.
- **Location of a run:** Each run works on the host computer in a separate Git worktree from the job's repository and base branch. There is no cloud runner.
- **Job limits:** At most 1 single-prompt job and 2 workflow jobs run at a time, with one job per repository checkout. Single-prompt jobs keep their deny-by-default tool allowlist.
- **Changes:** Code60 never automatically applies, merges, commits, or pushes a job's changes.
- **Recurring work in this release:** The **Factory** builds the specs in its queue on its schedule. A chat can also set its own schedules. See [Can a chat schedule work for later?](#can-a-chat-schedule-work-for-later)

### Do Scheduled Jobs automatically resume when I restart my computer?

Future occurrences resume when Code60 Gateway runs again. Incomplete prompt runs and occurrences during downtime never replay.

- **Startup after a restart:** Code60 does not start itself at login. Start it again yourself, or give its Docker container a restart policy. Future occurrences then continue on their normal cadence.
- **No catch-up or prompt replay:** Code60 never catches up on downtime occurrences and never replays a single-prompt run that stops during a reboot. **Workflows** that were running continue by themselves after Code60 restarts.
- **Uncertain leftover processes:** If a reboot leaves uncertain process ownership behind, Code60 pauses new launches. A user must confirm the old process no longer runs and clear the block in **System → Services**.

### Do Scheduled Jobs re-try automatically?

Not by default. **Scheduled Jobs** never retry occurrences that fail, time out, or overlap with another active job.

The **Retry failed work** switch on the **Debugger** page lets **Relay** run a failed job again, once for each failure. The switch starts off because each retry uses the provider behind **Relay**. A job that could not start never gets a retry.

**Relay** can also put a spec from **Needs attention** back in the **Factory** queue itself, with no switch. See [Can Relay run the Factory?](factory-and-specs.md#can-relay-run-the-factory).

Single-prompt jobs run one headless turn, while workflow jobs still apply their own in-run verification, repair passes, and fresh-session retries within that single run. Concurrency lanes enforce per-type limits and allow at most one active job per repository checkout.

A job that fails also opens a **Debugger** case.

### Can a chat schedule work for later?

Yes. **Relay**, a **Custom Assistant** or a project chat can set a schedule with a name and a brief.

- **Kinds:** A schedule runs once, repeats with an optional done-when for each run, or carries a goal over days or weeks. Only **Relay** and **Custom Assistants** set goals.
- **When a run comes due:** Code60 sends the schedule's name and brief to the chat at its next free turn, and starts no agent itself. A later run merges into one that still waits. A **Custom Assistant** that is not open opens in the background.
- **Limits:** Each chat holds up to 10 schedules, 3 of them with a goal. A single run falls between 10 seconds and 7 days ahead. A repeating one runs every 1 minute to 7 days (15 minutes or more with a goal), or daily or weekly at a local time.
- **Quiet runs:** A schedule can skip a quiet run with no model turn. Code60 checks whether the chat's workers finished any turns, and for **Relay** the Factory lines of up to 5 projects.
- **Seeing and stopping schedules:** The chat composer lists its own schedules, and **System → Schedules** lists them all. **Pause**, **Resume** and **End** work in both places, and the chat hears of each change.
- **Restarts and stops:** Schedules last through a restart, and a run that waited goes out afterwards. Code60 does not catch up repeating runs that fell while it was off. After a person stops a chat, its runs wait for that person's next message.
