---
id: KB-REF-014
title: "FAQ: Orchestration, Workers, MCP, and Concurrency"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on Code60 workers versus provider subagents, browser automation, MCP support, the GitHub connection, and concurrency limits.
updated: 2026-12-28
code_refs:
  - src/core/orchestrator.ts
  - src/core/index.ts
  - src/core/config.ts
  - src/contracts/automation.ts
  - src/application/mcp-gateway.ts
  - src/application/github.ts
  - src/application/relay-reviews.ts
  - src/gateway/campaign-delivery.ts
  - src/application/worker-slots.ts
related:
  - KB-REF-011
  - KB-REF-015
  - KB-REF-016
tags:
  - faq
  - orchestration
  - workers
  - mcp
  - github
---

# FAQ: Orchestration, Workers, MCP, and Concurrency

> **Applies to:** Code60 `v1.0.0-alpha.27` · **Last update:** `2026-12-28`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Orchestration and Workers

### How are Code60 subagents different than my Agent Provider's subagents?

In Code60's Two-Layer Architecture, Code60 subagents (workers) are full Code60 sessions that run in separate Git worktrees. An Agent Provider's internal subagents run inside that single provider's process and stay outside Code60's orchestration controls.

- **Separate Git worktrees:** Each Code60 project worker edits files in its own Git worktree and run branch. Code60 merges those edits into the working tree of the project chat that dispatched the worker, and supports message-level **Undo**. A provider's internal subagents typically share one working directory.
- **Cross-provider flexibility:** Code60 can dispatch workers using any active **Agent Provider** and apply separate model defaults for orchestrators and workers. A provider's internal subagents stay within that single provider's harness.
- **Direct visibility and control:** Each Code60 worker has its own sidebar chat, live transcript, and diff viewer. A user can directly message, cancel, stop, or resume a worker, and can queue a message during a turn or use **Send now**. Provider-internal subagents usually run as internal tool calls without separate Code60 worker views.
- **Local run records:** Code60 keeps local run records, transcripts, and process-group tracking for each worker. A user or orchestrator can inspect or continue an inactive worker later.
- **Using both together:** Code60 does not block a provider's internal subagents. If a harness spawns its own subagents inside a worker session, they run within that worker's worktree under that provider's control.

### Can I run several project chats on one project at the same time?

Yes. Every chat's work goes straight into the project folder, as with any coding agent. Chats that run at the same time do not overwrite each other.

- **Straight into the project:** When a worker finishes a turn, Code60 merges its changes into the project folder. There is no separate apply step.
- **Taking turns:** Merges from different chats take turns. Each one merges against the files on disk now, so it keeps edits by you or another chat.
- **Conflicts:** If a worker changed lines that someone edited since, Code60 writes none of that turn. It sends the files to the chat, and the worker redoes them.
- **JSON files:** When two chats change different values in one JSON file, Code60 merges them by key, even on neighbouring lines.
- **Review the changes:** A tag above the message box shows the chat's changed files and lines. Select it to open the **Changes** tab.
- **Undo:** Message **Undo** restores the files that request changed.
- **Older chats:** Earlier builds kept each chat's changes in a `code60/chat-*` working tree. Code60 merges what is left there into the project once. On a conflict, it writes nothing and names the branch.
- **Exploratory workers:** Their changes stay in their own worktree and review, and Code60 never merges them. Ask the chat not to change the project, and it uses them.

### Does Code60 use my Agent Provider's subagents?

No. Code60 does not call or manage an Agent Provider's internal subagents directly.

In Code60's Two-Layer Architecture, orchestrators delegate coding tasks by starting Code60 worker sessions through ACP. Each project worker runs in its own Git worktree with its own transcript and lifecycle controls.

Code60 does not block a provider's internal subagents. If a harness spawns its own subagents during a turn, they run inside that session's directory or worktree under that provider's control.

### Does Code60 have Computer Use capabilities?

No. Code60 has no native desktop Computer Use control.

- **Web browser automation:** **Relay**, **Custom Assistants**, and project chats include the `code60_browser` tool using Playwright. It controls web pages in **Headless**, **Visible**, or **Existing Browser** mode and cannot control native desktop applications.
- **Scope and limits:** Workers, helpers, and **Scheduled Jobs** do not receive `code60_browser`. Message **Undo** does not undo external website changes.
- **External MCP servers:** A user can connect external MCP servers under **Settings → MCP Servers** for extra automation outside Code60's browser tool.

### Does Code60 support MCP?

Yes. Code60 supports MCP for both its own orchestration tools and external tool servers. See [MCP Configuration](../../../MCP.md) for full details.

- **Orchestration tools:** In Code60's Two-Layer Architecture, orchestrators receive Code60's MCP tools for worker control, reviews, messages, and browser automation. Workers never receive those tools.
- **Codebase search tools:** Orchestrators, workers, and **Scheduled Jobs** receive Code60's read-only Vector Codebase Search tools (`code60_search_codebase` and `code60_codebase_index_status`).
- **External MCP servers:** Under **Settings → MCP Servers**, a user can manage User and open-project servers with visual forms or strict JSON. Project server IDs override User IDs, new servers start off, and project servers require human approval for their exact revision.
- **Code Mode:** Code60 Agent, the default provider, reaches external MCP servers through one script tool. Only the script's final value returns to the model. The **Code Mode** switch beside a provider in **Settings → Providers** turns it off, and [COMPATIBILITY.md](../../../COMPATIBILITY.md) lists each provider's state.
- **Transports and scope:** Code60 supports `stdio` and Streamable HTTP transports for tools only. It omits legacy Server-Sent Events (SSE), resources, prompts, sampling, and elicitation.
- **Secrets and limits:** MCP secrets stay in macOS Keychain, Linux Secret Service, or explicit temporary memory, with S256 PKCE OAuth support. **Scheduled Jobs**, setup probes, and internal helpers receive no external MCP servers.

### Does Code60 connect to GitHub?

Yes. Code60 has a built-in GitHub connection for the `github.com` repositories of open projects.

- **Connecting:** Open **Settings → GitHub**. Select **Sign In with GitHub** and enter the code it shows on GitHub. Sign-in reaches only repositories where the Code60 app is installed.
- **What Code60 shows:** The **GitHub** page lists up to **30** open pull requests and **30** open issues, with check counts. The **Projects** page shows the pull requests and issues of every open project.
- **What you can change:** A row's menu offers **Comment**, **Merge**, **Rerun Failed Checks**, and **Close**. Merge and Close ask you to confirm first. Code60 sends each change once.
- **What agents can do:** A project chat's orchestrator can read the same items and make the same changes. Code60 asks you in the chat first, unless **Settings → Auto-Approve → Auto-approve GitHub changes by agents** is on. A Work Owner follows its campaign's limits instead.
- **Other agents:** **Relay** and **Custom Assistants** can do the same in a project they name. Workers cannot.
- **No personal access tokens:** Code60 accepts only the GitHub sign-in.
- **Sign-in storage:** The sign-in stays in macOS Keychain or Linux Secret Service, or with consent in backend memory until restart. A Code60 container can keep it in a private file. Code60 sends its token only to `api.github.com` and to a campaign's fetch and push on `github.com`, never to an agent.
- **Current limits:** Only a campaign pushes, opens and merges pull requests, within the limits you set. Code60 cannot review or label. It supports neither GitHub Enterprise Server nor a second account.

### Does Code60 limit the number of agents that I can run simultaneously?

Yes. Code60 applies per-feature concurrency limits alongside the host machine's resources and each **Agent Provider's** rate limits.

- **Interactive workers** default to **4** slots per conversation (`maxParallel` in `config.json`). Idle workers hold slots. Only direct batches queue surplus runs and keep slots when workers pause.
- **Slot use** in `code60_get_worker_slots` includes counts, holders and one reason per waiting worker. Relay sees all details, project chats see their own project and assistants see their own conversation. Outside that scope, the tool hides custom provider names, shows standard provider IDs and identifies workers only by handle when available.
- **Dispatch refusals** show `owner_slots_full` if a project chat, Relay or an assistant has no free slot. Relay and assistants also report `host_stopping` if their execution host is stopping or closing. Only the latest dispatch refusal per owner appears for up to 10 minutes, even if Code60 later refuses a resume.
- **Adjusting worker slots:** A user can raise `maxParallel` to any positive integer in `config.json`. Manual multi-copy runs cap at **32** copies per batch.
- **Scheduled Jobs:** At most **1** job runs at a time. It holds its repository lock until it finishes or stops.
- **Campaigns:** Each Work Owner has the same worker limit as a project chat. One delivery runs at a time in each campaign.
- **Custom Assistants:** Code60 supports up to **64** **Custom Assistants** application-wide.
- **Hardware and provider limits:** Running many agents at once still depends on local CPU, memory, and each **Agent Provider's** own rate limits.
