---
id: KB-REF-015
title: "FAQ: Context, History, and Compaction"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on context sent to agents, triggers, long conversation history, Relay working state and fresh sessions, and automatic context handoff.
updated: 2026-12-19
code_refs:
  - src/application/memory-limits.ts
  - src/application/relay-service.ts
  - src/application/relay-fresh-session.ts
  - src/automation/schedules.ts
related:
  - KB-REF-014
  - KB-OPS-004
tags:
  - faq
  - context
  - memory
  - history
---

# FAQ: Context, History, and Compaction

> **Applies to:** Code60 `v1.0.0-alpha.24` · **Last update:** `2026-12-19`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Context and History

### What context does Code60 send to an agent?

Code60 sends the user's request, role instructions, relevant session continuity, and explicit attachments to the active **Agent Provider**.

- **Prompts and attachments:** Code60 sends the chat message and up to eight attachments: code references from **Files** or **Changes**, or text files from **Attach files**. Each file sends its name and up to 8,000 characters as untrusted content.
- **Role instructions:** Project orchestrators receive the **Operating Contract**, **Relay** receives its own application instructions, and **Custom Assistants** receive their custom instructions. Workers receive the standalone task prompt, follow-ups from their orchestrator, and the global rules.
- **Global rules:** Text in **Settings → Rules** goes at the start of each turn to every agent, including workers, **Scheduled Jobs**, and **Workflows**. One-turn helpers such as chat titles do not receive it.
- **Continuity, history, and recall:** **Relay** sends up to 64,000 characters of recent history once after a restart. Context handoffs send a continuity checkpoint, and active **Memory** adds relevant long-term recall.
- **Memory tools:** **Relay**, **Custom Assistants**, and project chats can search, record, correct, promote, and forget memories. Workers get no memory tools, and **Relay** recalls memories from its earlier connections.
- **Updates, plans, and helpers:** Orchestrators receive automatic worker-update summaries and plans the user accepts. **Search** overviews send matching project excerpts, memories, and Code60 help text.
- **Sent by:** A chat shows each prompt's sender and exact text.
- **Exclusions:** Code60 never sends provider passwords, MCP secrets, diagnostic logs, or composer drafts automatically. Once active in a repository, an agent can still read files under its operating-system permissions.

### When does Code60 send context to an agent?

Code60 sends context only during explicit user actions, active orchestration updates, **Scheduled Jobs**, **Debugger** briefs, or optional background helpers. Startup, page navigation, opening projects, viewing history, and provider checks send no prompts.

- **User actions:** Sending a chat message, accepting or resuming a plan, or running **Search**.
- **Active orchestration and handoffs:** When a worker finishes or fails, Code60 mails a worker update to its orchestrator. Between turns at 70% capacity, Code60 runs a no-tool helper to build a continuity checkpoint before opening a fresh ACP session.
- **Scheduled Jobs:** **Code60 Gateway** sends a job's prompt for one headless turn when an active schedule reaches its next run time. Only jobs from an earlier release still have a schedule.
- **Schedules:** A due schedule sends its brief at the chat's next free turn, unless it skips a quiet run.
- **Factory builds:** On its schedule, the **Factory** starts a **Workflow** for the first spec in its queue. That **Workflow** sends each task to its worker and verifier, and build decisions to the spec's Work Owner. A **System** gate on a writing stage has the spec's Work Owner write the next step.
- **Debugger briefs:** When Code60 cannot repair a problem, it can send **Relay** a short brief about it. This happens at most 12 times a day, only while **Relay** is idle, and only while **Hand unrepaired problems to Relay** stays on.
- **Optional Memory extraction:** Only while **Memory** stays on, a no-tool helper periodically summarizes recent turns into long-term memories. Turning **Memory** off stops this capture.

### How does Code60 handle long conversation history?

Code60 keeps complete transcripts on disk, bounds what the browser loads into memory, and rotates long agent sessions automatically between turns.

- **Complete transcripts on disk:** Runs write full transcripts to local `events.jsonl` files, and **Relay** writes to private local journal files. Unlike diagnostic logs (which expire after 7 days or 20 MiB), conversation transcripts never expire automatically.
- **On-demand browser views and windows:** Inactive chats send only lightweight summaries (unread counts and worker status) over the app stream. Opening a chat loads its live window: up to 1,000,000 characters in **Relay**, or 512 events and 256,000 characters per worker target. Oldest events leave the live view when that budget fills, while complete records stay on disk.
- **Paged history tables:** In **Data Viewer**, Code60 loads older records in server-side pages with expiring cursors to keep browser memory low.
- **Automatic context handoff:** Before a new turn crosses 70% of context capacity, Code60 summarizes recent context into a continuity checkpoint. Code60 assumes 128,000 tokens when a provider omits capacity, then opens a fresh ACP session without interrupting an active turn. Context handoff runs even when **Memory** stays off, while turning **Memory** on adds long-term recall.
- **Restart and reconnect windows:** After a restart, **Relay** attaches up to 64,000 characters of recent history once on the first human send. Continuing an inactive project run tries ACP session restore first, then falls back to a handoff summary without replaying past tasks.

### Does Relay keep its conversation after a restart?

Yes. **Relay** saves every message to its private journal, so the conversation is still there after Code60 restarts.

- **Scroll back:** Messages saved before the current connection appear above the live ones. Scrolling to the top loads older saved messages, 50 at a time.
- **Display limit:** The conversation shows up to the latest 500 saved messages. Older messages stay on disk.
- **Read only:** Saved messages have no Copy or Undo controls. Reading them sends nothing to the provider and resumes no work.

### How does Relay keep its place in a long conversation?

**Relay** keeps a working state, and starts a fresh session when its context grows large. Project chats and **Custom Assistants** keep a working state too.

- **Working state:** A chat records its goal, phase, next step, approaches it rejected, and what it produced, such as a pull request. Code60 shows a snapshot of the record, at most 2,400 characters, at the start of every turn.
- **Fresh session:** **Relay** starts a fresh session on the same provider and model when a turn ends with 200,000 tokens of context or more. A smaller model window lowers that limit to half the window.
- **What carries over:** Code60 summarizes nothing. The working state carries over, the next request carries the recent conversation, and the chat says **Conversation Compacted**. Workers keep running.

### How does Code60 interact with an Agent Provider's context compaction?

Code60 neither triggers nor blocks an Agent Provider's internal context compaction. If a harness compacts its own context during a turn, Code60 lets it run normally.

- **Live context gauge:** The composer footer shows the token count and capacity that the provider reports over ACP and never guesses from transcript length. When a provider compacts context, the gauge can drop to match the new report.
- **Chat notice:** When a provider reports a compaction or a notice over ACP, the chat shows it inline at that point in the history.
- **Interaction with Code60 context handoff:** Between turns, Code60 starts automatic context handoff at 70% of context capacity. That check uses the higher of the provider's report and Code60's own session estimate. Code60's 70% rollover often occurs before late-window provider compaction, while early provider compaction still runs inside the harness.
- **Safety and continuity:** Neither provider compaction nor Code60's context handoff deletes local transcripts, restores old permissions, or replays past tool calls. Code60 also carries explicit in-session **Model** choices into the fresh handoff session.

### How does Vector Codebase Search work?

Vector Codebase Search indexes the committed files of each project folder locally using Code60's ONNX embedding engine (`jina-embeddings-v2-base-code`) and SQLite `FTS5` search.

- **Search matches what workers get:** Code60 indexes the folder's checked-out commit, never the remote. Workers start from the same folder, so search finds only code that a worker can edit. Uncommitted files are not searched.
- **Folder state:** Every search result reports how many commits the folder is behind its remote default branch, such as `origin/main`. It also reports the number of uncommitted files. Code60 fetches the remote to measure this and never changes local files, branches, or the Git index.
- **Available surfaces:** **Relay**, **Custom Assistants**, project orchestrators, workers, **Workflows**, and **Scheduled Jobs** receive `code60_search_codebase` and `code60_codebase_index_status`. **Relay** and **Custom Assistants** pass an explicit repository path, while other surfaces search their active repository automatically.
- **Local privacy and sharing:** Code60 runs CPU embeddings offline in a separate Node.js worker process and saves vectors in `$XDG_STATE_HOME/code60/codebase-index/index.sqlite`. Worktrees of the same repository share one index, which follows the folder searched most recently.
- **Inspection and management:** Open **System → Codebase Index** to view every repository index, file and chunk counts, storage size, and last run time. That page also supports re-indexing, removal after confirmation, and live query tests.
