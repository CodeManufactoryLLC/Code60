---
id: KB-REF-010
title: "FAQ: Workspaces, Worktrees, Data, and Storage"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on repository setup, Git worktree lifecycle, local storage locations, and disk usage.
updated: 2026-12-16
code_refs:
  - src/git/tasks.ts
  - src/application/health-check.ts
  - src/application/log-store.ts
  - src/contracts/usage.ts
  - src/application/plugins/tasks/host.ts
related:
  - KB-REF-009
  - KB-OPS-002
tags:
  - faq
  - workspaces
  - worktrees
  - storage
---

# FAQ: Workspaces, Worktrees, Data, and Storage

> **Applies to:** Code60 `v1.0.0-alpha.22` · **Last update:** `2026-12-16`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Workspaces and Worktrees

### Do I need to update my repository to use Code60?

No. Code60 requires no special configuration files, scripts, or dependencies inside a repository. Opening a project never initializes Git or edits repository files automatically.

- **Workspace chooser roots:** Manage file-selector roots locally with `code60 roots list`, `add`, and `remove --yes`. Changes write private `0600` settings and reload a running gateway without stopping active agents. Workspace roots scope the file selector only and do not sandbox agents.
- **Git repository:** Separate Git worktrees for project workers, **Scheduled Jobs**, and **Workflows** require a Git repository with at least one commit. Without Git, **Relay** can target a folder directly or you can run **Set up Git**. Common secret files such as `.env` stay unchecked by default during Git setup.
- **Optional project config:** A user can optionally create `.code60/mcp.json` inside a repository for project-scope MCP servers. Git run records stay inside `<git-common-dir>/code60/runs/` without touching repository source files.

### Does Code60 automatically delete worktrees?

Only empty `code60/*` worktrees or worktrees with a discard mark past the **Heartbeat** age limit, while **Heartbeat** clean-worktree pruning stays on. Code60 never deletes a worktree with edits automatically.

- **Normal lifecycle events:** Finishing, cancelling, or stopping a run leaves existing worktrees intact. Closing the browser, stopping or restarting **Code60 Gateway**, or updating Code60 also keeps them on disk.
- **Heartbeat clean-worktree pruning:** Under **System → Maintenance**, Heartbeat removes inactive `code60/*` worktrees with zero diff against their base branch after 24 hours by default. It skips active runs, live processes, workflows, checkpoints, and every worktree with edits, while keeping `run.json` and `events.jsonl`.
- **Manual removal:** For an inactive run, open its actions menu (for example, in **System → Data Viewer**) and choose **Delete worktree**. Code60 blocks removal while the run or its agent process remains active.
- **Confirmation and history:** Before removing a worktree and its run branch manually, Code60 shows a confirmation dialog. That dialog lists the worktree path, branch, and every file with edits that removal erases. After removal, the session record stays visible as inactive.

### Where do the tasks on the Projects page live?

Each task belongs to one project folder. Code60 saves tasks in the connected database, not in your repository, so adding a task never changes repository files.

- **Which projects you can use:** The **Projects** page shows tasks for every project Code60 knows, whether or not it is open. You do not need to open a project to edit its tasks.
- **Seeing every project at once:** The list shows all projects' tasks together, with a **Project** column. Use **Project** to filter to one project.
- **Tasks and specs:** Every task has exactly one spec, and every spec has exactly one task. A new task creates its spec, a spec written on the **Specs** page creates its task, and deleting either deletes both.
- **Statuses:** A task's status follows its spec and the work on it: Spec, Ready, Queued, Building, In review, Deploying, Running, Needs attention, and Done. When you approve the spec, the task is Ready, and **Add to Factory queue** puts it last in the Factory queue. An upgrade puts tasks from Backlog in Spec.
- **Adding a task from the full list:** The task dialog asks which project the task belongs to.
- **Stopping or forgetting a project:** Tasks stay when you stop a project's work or forget the project. A forgotten project's tasks come back when you add that folder again.
- **Who can change tasks:** Only people using Code60 can change tasks. Agents, workers, and MCP clients cannot read or change them.

### Where does a Factory build start, and how can I watch it?

Each build fetches the tip of the project's base branch from GitHub and starts from that commit. It works on its own `code60/factory-<workflow id>` branch, so a spec can build again.

- **GitHub out of reach:** The spec waits in Queued with a note, and Code60 tries again every 30 seconds. The wait uses none of the spec's builds.
- **A pull request that conflicts:** The Factory merges the base branch into the build's branch, and a repair task resolves the conflicts. The reviewer then reads the result, at most three times for each build.
- **Watch:** From Building to Done, a spec on the Factory line shows **Watch**. It opens the build's workflow, and while the spec is In review, the reviewer's text as it arrives.
- **Who builds it:** The provider chosen when you add the spec to the queue builds it. Otherwise the project's **Build with** setting applies, then Code60's default provider. The line names the provider on each spec's card.
- **A provider that is not connected:** The spec waits in Queued with a note, and the next queued spec may build first. The reviewer always uses Code60's default provider.
- **Tokens:** Each spec's card shows the estimated tokens its builds, repairs and reviews used, failed attempts included. Select it to see them by stage.
- **Large reviews:** One review reads a change of up to 300,000 characters. A larger change stops in Needs attention.

## Data and Storage

### How does Code60 store data?

Code60 keeps all application data locally on the host machine. New run directories and files use private permissions (`0700` and `0600`), and Code60 does not encrypt local files.

- **Databases:** Project history, configurations, **System Prompts** edits, and `$` commands live in SQLite (default `$XDG_DATA_HOME/code60/databases/default.sqlite`). Application memory uses a separate private `memory.sqlite`.
- **Run records and transcripts:** Runs write `run.json` and `events.jsonl` under `<git-common-dir>/code60/runs/`, `$XDG_STATE_HOME/code60/dirs/<key>/runs/`, or `.code60_workspace/` beside the database. Code60 does not automatically scrub or expire transcripts.
- **Configuration, workflows, and logs:** MCP files live at `$XDG_CONFIG_HOME/code60/mcp.json` and `<project>/.code60/mcp.json`, and **Workflows** state lives under `$XDG_STATE_HOME/code60/workflows`. Diagnostic logs under `$XDG_STATE_HOME/code60/logs` carry a 7-day, 20 MiB cap.
- **Usage ledger:** Token metrics live in `$XDG_STATE_HOME/code60/usage/usage.sqlite` with a 90-day, 500,000-turn cap. That file holds numeric counts, provider IDs, model IDs, and opaque IDs without prompts, replies, file paths, or secrets.
- **Codebase search index:** Vector Codebase Search saves repository embeddings and full-text chunks in `$XDG_STATE_HOME/code60/codebase-index/index.sqlite` with private permissions (`0600`).
- **Credentials:** Provider logins stay in each provider's own backend-user storage. MCP secrets stay in macOS Keychain, Linux Secret Service, or explicit temporary backend memory.

### How much disk space does a Code60 installation use?

A base installation typically uses about **400 MB to 1 GB**, depending on platform and private provider installs. Total usage grows over time with Git worktrees and local transcripts.

| Component | Typical size or limit | Notes |
| --- | --- | --- |
| **Typical base total** | **About 400 MB to 1 GB** | Covers app files, local embeddings, and optional private providers. |
| Local embedding model | About 164 MB | Local INT8 weights for offline embeddings. |
| Embedding runtime dependencies | About 125 MB (macOS Apple Silicon) | Total with model: about 290 MB. |
| Private provider installs | Varies by provider | Lives under `~/.local/share/code60/providers/`, or `%LOCALAPPDATA%\code60\providers\` on Windows. |
| Git worktrees | Varies by repository | **Heartbeat** prunes empty `code60/*` worktrees after 24 hours. |
| Heartbeat history | Up to 512 KiB | Keeps the latest 50 sweeps in `$XDG_STATE_HOME/code60/heartbeat/state.json`. |
| Debugger cases | Up to 512 KiB | Keeps up to 100 open and 100 recent cases in `$XDG_STATE_HOME/code60/debugger/state.json`. |
| Conversation transcripts | No automatic limit | Local `events.jsonl` and **Relay** journals never expire automatically. |
| Request checkpoints | Up to 256 MiB per chat | Keeps up to 100 prior requests per chat. |
| Workflow history | Up to 16 MiB | Keeps up to 1,000 workflow records. |
| Diagnostic logs | Up to 20 MiB | Expires after 7 days. |
| Usage history | Up to 90 days or 500,000 turns | Numeric counts and opaque IDs only. |
| **Scheduled Jobs** free-space guard | At least 2 GiB free | **Scheduled Jobs** refuse to start below 2 GiB free. |

Size figures reflect macOS Apple Silicon measurements from Code60 `v0.4.1` on `2026-11-25`. See [Low disk space](../../operations/runbooks/low-disk.md) for storage recovery guidance.
