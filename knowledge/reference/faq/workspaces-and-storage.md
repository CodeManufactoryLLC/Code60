---
id: KB-REF-010
title: "FAQ: Workspaces, Worktrees, Data, and Storage"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on repository setup, Git worktree lifecycle, local storage locations, chat export, and disk usage.
updated: 2026-12-29
code_refs:
  - src/git/tasks.ts
  - src/application/health-check.ts
  - src/application/log-store.ts
  - src/contracts/usage.ts
  - src/application/chat-checkpoints.ts
  - src/application/plugins/campaigns/files.ts
  - src/platform/storage.ts
  - src/core/records.ts
related:
  - KB-REF-009
  - KB-REF-026
  - KB-OPS-002
tags:
  - faq
  - workspaces
  - worktrees
  - storage
---

# FAQ: Workspaces, Worktrees, Data, and Storage

> **Applies to:** Code60 `v1.0.0-alpha.28` · **Last update:** `2026-12-29`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Workspaces and Worktrees

### Do I need to update my repository to use Code60?

No. Code60 requires no special configuration files, scripts, or dependencies inside a repository. Opening a project never initializes Git or edits repository files automatically.

- **Workspace chooser roots:** Manage file-selector roots locally with `code60 roots list`, `add`, and `remove --yes`. Changes write private `0600` settings and reload a running gateway without stopping active agents. Workspace roots scope the file selector only and do not sandbox agents.
- **Git repository:** **Campaigns**, and separate Git worktrees for project workers and **Scheduled Jobs**, require a Git repository with at least one commit. Without Git, **Relay** can target a folder directly or you can run **Set up Git**. Common secret files such as `.env` stay unchecked by default during Git setup.
- **Optional project config:** A user can optionally create `.code60/mcp.json` inside a repository for project-scope MCP servers. Git run records stay inside `<git-common-dir>/code60/runs/` without touching repository source files.
- **Campaign files:** A campaign keeps its tasks and files beside the database, outside the repository.

### Does Code60 automatically delete worktrees?

Only empty `code60/*` worktrees or worktrees with a discard mark past the **Heartbeat** age limit, while **Heartbeat** clean-worktree pruning stays on. Code60 never deletes a worktree with edits automatically.

- **Normal lifecycle events:** Finishing, cancelling, or stopping a run leaves existing worktrees intact. Closing the browser, stopping or restarting **Code60 Gateway**, or updating Code60 also keeps them on disk.
- **Heartbeat clean-worktree pruning:** Every five minutes by default, Heartbeat removes clean `code60/*` worktrees whose runs ended at least one minute ago. Adjust both timings under **Settings → Maintenance**. It skips active runs, live processes, checkpoints, and every worktree with edits, while keeping `run.json` and `events.jsonl`.
- **Manual removal:** For an inactive run, open its actions menu (for example, in **Settings → Data Viewer**) and choose **Delete worktree**. Code60 blocks removal while the run or its agent process remains active.
- **Confirmation and history:** Before removing a worktree and its run branch manually, Code60 shows a confirmation dialog. That dialog lists the worktree path, branch, and every file with edits that removal erases. After removal, the session record stays visible as inactive.

### Where do a campaign's tasks and files live?

In the campaign's own folder, under `.code60_workspace/Campaigns/` beside the connected database. They are never in your repository, and Git does not track them.

- **Tasks:** Each task is one file, `tasks/<id>/task.json`. The Work Owner and you can both change it.
- **Other files:** `campaign.md` describes the work. The Work Owner adds notes and other files as it needs them. **Workspace** in the campaign's row opens them.
- **Prompts:** The `prompts` folder holds what Code60 tells the Work Owner, its assistants and the independent reviewer. You and the Work Owner can change these files.
- **Archive:** An archived campaign keeps its files, tasks and branches. Settings, Archive restores it, or deletes it with its workspace folder, its chats and assistants, and its workers' worktrees and local branches. Nothing on GitHub changes.
- **Project tasks:** The **Projects** page has no task list. It shows pull requests, issues and chats.

## Data and Storage

### How does Code60 store data?

Code60 keeps all application data locally on the host machine. New run directories and files use private permissions (`0700` and `0600`), and Code60 does not encrypt local files.

- **Databases:** Project history, **System Prompts** edits, and `$` commands live in SQLite (default `$XDG_DATA_HOME/code60/databases/default.sqlite`). Application memory uses a separate private `memory.sqlite`.
- **Run records and transcripts:** Runs write `run.json` and `events.jsonl` under `<git-common-dir>/code60/runs/`, `$XDG_STATE_HOME/code60/dirs/<key>/runs/`, or `.code60_workspace/` beside the database. Code60 does not automatically scrub or expire transcripts.
- **Configuration and logs:** MCP files live at `$XDG_CONFIG_HOME/code60/mcp.json` and `<project>/.code60/mcp.json`. Diagnostic logs under `$XDG_STATE_HOME/code60/logs` carry a 7-day, 20 MiB cap.
- **Usage ledger:** Token metrics live in `$XDG_STATE_HOME/code60/usage/usage.sqlite` with a 90-day, 500,000-turn cap. That file holds numeric counts, provider IDs, model IDs, and opaque IDs without prompts, replies, file paths, or secrets.
- **Codebase search index:** Vector Codebase Search saves repository embeddings and full-text chunks in `$XDG_STATE_HOME/code60/codebase-index/index.sqlite` with private permissions (`0600`).
- **Credentials:** Provider logins stay in each provider's own backend-user storage. MCP secrets stay in macOS Keychain, Linux Secret Service, or explicit temporary backend memory.

### Can older versions read my reviews?

Opening an old review leaves its format alone. The next save switches it to format 2, so older versions cannot open it. The file `<review-id>.v1` keeps the previous metadata only.

### What survives a power loss?

The record and transcript of every finished agent turn. Code60 writes files as the agent works, and flushes them to the drive when each turn ends.

- **What is flushed:** Run records, transcripts, delivered texts, shown images, saved chat records and held worker results (`held-mail.json`).
- **When:** At the end of each agent turn, however it ends. Also when a run ends, and when Code60 quits cleanly (`flushPrivateWrites` in `src/platform/storage.ts`).
- **What can be lost:** A power loss or kernel panic can lose the turn in progress. It can also lose a chat record or held worker result saved between turns, until the next turn ends.
- **What a crash of Code60 loses:** Nothing already written. The files are on disk as soon as they are written.
- **Why not every write:** A flush takes several milliseconds on macOS, because it empties the whole drive's cache.
- **If a flush fails:** The turn keeps its result, and Code60 warns once for that run.
- **Flushed on every write:** Relay's journal, worker reply queues and other private state files written with `writePrivateJson`.
- **Never flushed:** Preferences, Relay state and reviews are replaced atomically but not flushed. Logs are appended and not flushed.

### Can Code60 show an HTML file as a page?

Yes, from a project chat's **File Explorer** or a campaign's **Workspace**. Right-click an `.html` or `.htm` file and choose **Preview**. The page opens in the Chat Sidecar, and **Source** shows its text.

- **Isolation:** The page runs without Code60's credentials and cannot change files. Its scripts can reach the internet.
- **Limits:** Previews work only on the computer that runs Code60. **Relay** and **Custom Assistant** chats show the source.

### Can I save a chat as a file?

Yes. **Export transcript** beside **Attach** saves the chat's requests and replies as a Markdown file, with the chat's title and the date in its name.

The file leaves out thinking, tool steps and notices. It covers only the events that the open chat holds, so older **Relay** messages that load on scroll stay out.

### How much disk space does a Code60 installation use?

A base installation typically uses about **400 MB to 1 GB**, depending on platform and private provider installs. Total usage grows over time with Git worktrees and local transcripts.

| Component | Typical size or limit | Notes |
| --- | --- | --- |
| **Typical base total** | **About 400 MB to 1 GB** | Covers app files, local embeddings, and optional private providers. |
| Local embedding model | About 164 MB | Local INT8 weights for offline embeddings. |
| Embedding runtime dependencies | About 125 MB (macOS Apple Silicon) | Total with model: about 290 MB. |
| Private provider installs | Varies by provider | Lives under `~/.local/share/code60/providers/`, or `%LOCALAPPDATA%\code60\providers\` on Windows. |
| Git worktrees | Varies by repository | **Heartbeat** prunes empty `code60/*` worktrees starting one minute after a run ends. |
| Heartbeat history | Up to 512 KiB | Keeps the latest 50 sweeps in `$XDG_STATE_HOME/code60/heartbeat/state.json`. |
| Debugger cases | Up to 512 KiB | Keeps up to 100 open and 100 recent cases in `$XDG_STATE_HOME/code60/debugger/state.json`. |
| Conversation transcripts | No automatic limit | Local `events.jsonl` and **Relay** journals never expire automatically. |
| Project chat and Relay reviews | 16 MiB per record | No revision count limit. |
| Request checkpoints | Up to 256 MiB per chat | Keeps the 100 most recent prior requests per chat. Older checkpoints and their folder data are dropped. |
| Diagnostic logs | Up to 20 MiB | Expires after 7 days. |
| Usage history | Up to 90 days or 500,000 turns | Numeric counts and opaque IDs only. |
| **Scheduled Jobs** free-space guard | At least 2 GiB free | **Scheduled Jobs** refuse to start below 2 GiB free. |

Size figures reflect macOS Apple Silicon measurements from Code60 `v0.4.1` on `2026-11-25`. See [Low disk space](../../operations/runbooks/low-disk.md) for storage recovery guidance.
