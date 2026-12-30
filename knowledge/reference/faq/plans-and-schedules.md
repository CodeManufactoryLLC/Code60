---
id: KB-REF-016
title: "FAQ: Plans, Schedules, and Scheduled Jobs"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on asking for a plan, provider planning modes, conversation schedules, and how Scheduled Jobs run and recover.
updated: 2026-12-30
code_refs:
  - src/contracts/commands.ts
  - src/automation/scheduler.ts
  - src/automation/schedules.ts
related:
  - KB-REF-014
  - KB-REF-026
  - KB-OPS-001
tags:
  - faq
  - plans
  - scheduler
---

# FAQ: Plans, Schedules, and Scheduled Jobs

> **Applies to:** Code60 `v1.0.0-alpha.29` · **Last update:** `2026-12-30`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Plans

### How do I get a plan before an agent starts?

Ask for a plan in any chat. In a project orchestrator chat, you can also start the message with `$plan`.

The agent reads what it needs, replies with the plan, and waits until you agree. Until then it changes nothing and starts no work that changes files.

- **Agree or change it:** Answer in the chat. There is no button to press, and Code60 keeps no separate plan document.
- **Larger work:** For work that lasts days or needs several pull requests, create a campaign. See [What is a campaign?](campaigns.md#what-is-a-campaign)

### How do I find a command?

Type `$` at the start of a project orchestrator message to find Code60 commands. Commands you save in **Settings → Commands** take priority over defaults with the same name.

Type `/` in a project, Relay or worker chat to see commands the current agent offers. Code60 sends `/name` and its arguments to the agent. Relay and worker chats leave `$` commands as plain text.

### Does `$plan` use my Agent Provider's planning feature?

No. `$plan` is an instruction that Code60 sends to the agent.

Code60 still forwards any provider **Harness mode**, including a provider's own Plan mode, when a harness offers one in the composer. That mode controls only the harness's own behavior.

## Schedules and Scheduled Jobs

### Can I still create or run Scheduled Jobs?

You can run, pause, resume and end a job, but no page creates or edits one. **Settings → Schedules** lists each job under **Background Jobs**, with **Run Now**, **Pause**, **Resume** and **End**. The old **Scheduled Jobs** link opens that page.

- **Jobs from an earlier release:** Such a job keeps its schedule and still runs in Code60 Gateway. **Settings → Schedules** shows its next run and status, but not its history.
- **Location of a run:** Each run works on the host computer in a separate Git worktree from the job's repository and base branch. There is no cloud runner.
- **Job limits:** At most 1 job runs at a time. Each job keeps its deny-by-default tool allowlist.
- **Changes:** Code60 never automatically applies, merges, commits, or pushes a job's changes.
- **Recurring work in this release:** A chat can set its own schedules. See [Can a chat schedule work for later?](#can-a-chat-schedule-work-for-later)
- **Workflow jobs from an earlier release:** Code60 removes them, and one **Inbox** alert names each of them.

### Do Scheduled Jobs automatically resume when I restart my computer?

Future occurrences resume when Code60 Gateway runs again. Incomplete prompt runs and occurrences during downtime never replay.

- **Startup after a restart:** Code60 does not start itself at login. Start it again yourself, or give its Docker container a restart policy. Future occurrences then continue on their normal cadence.
- **No catch-up or prompt replay:** Code60 never catches up on downtime occurrences and never replays a single-prompt run that stops during a reboot.
- **Uncertain leftover processes:** If a reboot leaves uncertain process ownership behind, Code60 pauses new launches. A user must confirm the old process no longer runs and clear the block in **Settings → Services**.

### Do Scheduled Jobs re-try automatically?

Not by default. **Scheduled Jobs** never retry occurrences that fail, time out, or overlap with another active job.

The **Retry failed work** switch on the **Debugger** page lets **Relay** run a failed job again, once for each failure. The switch starts off because each retry uses the provider behind **Relay**. A job that could not start never gets a retry.

Each job runs one headless turn.

A job that fails also opens a **Debugger** case.

### Can a chat schedule work for later?

Yes. **Relay**, a **Custom Assistant** or a project chat can set a schedule with a name and a brief.

- **Kinds:** A schedule runs once, repeats with an optional done-when for each run, or carries a goal over days or weeks. Only **Relay** and **Custom Assistants** set goals.
- **When a run comes due:** Code60 sends the schedule's name and brief to the chat at its next free turn, and starts no agent. A later run merges into one that still waits. A **Custom Assistant** that is not open opens in the background.
- **Limits:** Each chat holds up to 10 schedules, 3 of them with a goal. A single run falls between 10 seconds and 7 days ahead. A repeating one runs every 1 minute to 7 days (15 minutes or more with a goal), or daily or weekly at a local time.
- **Quiet runs:** A schedule can skip a run when no worker finished since the last run and one still works.
- **Managing schedules:** The header **Timers** dialog lists this chat's schedules, and **Settings → Schedules** lists all of them. Both offer **Run Now**, **Pause**, **Resume** and **End**.
- **Run Now:** An extra run starts at the chat's next free turn, even for a paused schedule.
- **Restarts and stops:** Schedules last through a restart, and a waiting run goes out afterwards. Code60 does not catch up repeating runs that fell while it was off. After a person stops a chat, its runs wait for that person's next message or **Run Now**.

### Can a chat ask me to choose between options?

Yes. **Relay**, a **Custom Assistant**, a **Work Owner** or a project chat can show a card with one to five questions. Each question asks you to pick one option, pick several, or write a short text.

- **Answering:** **Next** and **Previous** move between questions and keep your answers. **Send** sends them all as one message. **Other** takes your own words.
- **Skipping:** **You decide** tells the agent to make the choice itself. **Not now** folds the card and sends nothing. **Answer now** opens it again.
- **Waiting:** The agent keeps working. The card stays through a restart and when you write something else. It closes once your answer reaches the agent, or when the agent withdraws it.
- **Changing an answer:** An answer waits while the agent's current reply runs. **Change answer** takes it back until Code60 sends it.
- **Undo:** Undo of the request that led to the card removes it. Undo of your answer opens it again.
