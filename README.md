<h1 align="center">
  <img src="media/brand/code60.svg" width="100" height="79" alt="Code60">
</h1>

<p align="center">
  <strong>The open source workspace for coding agents.</strong>
</p>

<p align="center">
  Say what you want in a chat, or start a campaign for work that takes days. Agents work in parallel in isolated Git worktrees, and a campaign brings the result to a pull request. It runs on your machine, with your keys and the agents you already use.
</p>

<p align="center">
  <a href="https://github.com/CodeManufactoryLLC/code60/releases"><img src="https://img.shields.io/github/v/release/CodeManufactoryLLC/Code60?include_prereleases&label=release" alt="Latest release"></a>
  <a href="https://github.com/CodeManufactoryLLC/Code60/actions/workflows/ci.yml"><img src="https://github.com/CodeManufactoryLLC/Code60/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache 2.0 license"></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey" alt="macOS, Linux and Windows">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-code60-does">What it does</a> ·
  <a href="knowledge/reference/faq/INDEX.md">FAQ</a> ·
  <a href="ARCHITECTURE.md">Architecture</a>
</p>

<p align="center">
  <a href="docs/readme/hero.mp4"><img src="docs/readme/hero.webp" width="100%" alt="A tour of Code60: provider settings with your own key, workers in parallel worktrees, a Code Mode script, hybrid code search and Mission Control charting tokens and host CPU"></a>
</p>

<p align="center"><sub>Click the animation for the full video.</sub></p>

## What Code60 does

### Campaigns: context for the work at hand

Skills, memories and context files are easy to collect and costly to keep current. They help at first, then go out of date and slow agents down. A campaign keeps the files, prompts, tasks and assistants for one piece of work together, outside your repository. It can be a feature, a sprint or something with no set end.

1. **Decide what to work on.** Start a campaign for it.
2. **Gather context widely.** It costs your repository nothing.
3. **Start again when it stops helping.** Archive the campaign and create a new one. Its files and history stay, and you can open it again.

Put what should last, such as a rule for every contributor, in the repository.

### Campaigns that carry the work through

A campaign is a lasting body of work in one project, led by one agent, its Work Owner. It agrees the details with you and stays free to talk. A second agent, the Orchestrator, starts subagents on their own branches and brings the changes to pull requests. You can write to it, or to any subagent, at any time. You set how far it goes without asking: report only, up to a pull request, or merge. You can also limit its agent hours per day. Code60 is Apache 2.0 and runs entirely on your machine.

### Bring your own key, or your own harness over ACP

Use the built-in Code60 Agent with your own OpenRouter key, or bring the harness you already pay for. Claude Code, Codex, GitHub Copilot CLI, Factory Droid, Antigravity, Kiro and OpenCode connect over the [Agent Client Protocol](https://agentclientprotocol.com), keep their own sign-in, and can be installed and verified from inside Code60. Any other ACP agent works with a custom launch command.

<img src="docs/readme/providers.png" width="100%" alt="The Providers page showing Code60 Agent using your own OpenRouter API key">

### Built for long-horizon work

A campaign's tasks, files and decisions outlive any one chat session or restart. The Work Owner can ask for an independent review, in which a new agent reads the commit and answers approve, changes or blocked. Close the browser and the work keeps going while the local backend runs. Chats can also set schedules, so they check on something later or work toward a goal for days.

### Parallel agents in isolated Git worktrees

Relay and project chats split one request into tasks and give each to its own worker in its own Git worktree, so agents never overwrite each other. A chat's finished work merges straight into your project folder, and **Undo** puts it back. A campaign's subagents stay on their own branches.

<img src="docs/readme/workers.png" width="100%" alt="Three workers listed under Relay, each in its own worktree, beside one worker's steps: files read and edited and tests run">

### One assistant across your projects

Relay works across every open project. Ask it for a change in any of them, or what is going on. It dispatches workers, lists your campaigns and messages their Work Owners. Custom Assistants do the same kind of work with instructions you write.

### Code Mode across harnesses

Instead of one model round trip per tool call, the agent writes a short script that calls its connector tools. The script runs in a sandbox with no network, files or environment, and only its result goes back to the model, which saves tokens and steps. Every call inside the script is still recorded. Code Mode is on for Code60 Agent today, and each other harness switches on once it passes a live check ([compatibility matrix](COMPATIBILITY.md#coding-agent-providers)).

<img src="docs/readme/code-mode.png" width="100%" alt="A worker's steps showing one script that ran three codebase tool calls, each recorded under it">

### Multi-repository hybrid search

Code60 indexes the main branch of every repository you add with a bundled, offline embedding model, so no code leaves your machine to be embedded. Agents and the Codebase Index page search them with hybrid semantic and keyword ranking.

<img src="docs/readme/search.png" width="100%" alt="Codebase search in a chosen repository, returning a match ranked by both semantic and lexical scores">

### Usage observability and host monitoring

Mission Control charts estimated token spend, working agents, host CPU and tool calls, sampled every second, beside a live stream of every turn and ACP payload. Panels can be split, docked and resized into the layout you want.

<img src="docs/readme/mission-control.png" width="100%" alt="Mission Control charting token spend, agents working, host CPU and tool calls above a live event stream">

## How it works

```mermaid
flowchart LR
  C[Chat, Relay or campaign] --> W1[Worker in worktree A]
  C --> W2[Worker in worktree B]
  C --> W3[Worker in worktree C]
  W1 & W2 & W3 -->|Chat or Relay| F[Your project folder]
  W1 & W2 & W3 -->|Campaign| R[Pull request]
  R -->|Merge, within your limits| M[Your remote]
```

Code60 is a Node backend with a browser interface, bound to your machine's loopback address. Agents run as local processes, and project workers edit in Git worktrees. Code60 pushes, opens and merges pull requests only for a campaign, within the limits you set.

## Quick start

1. **Run Code60.** Start the Docker image, bound to your machine's loopback interface:

   ```sh
   docker run --rm -it \
     --name code60 \
     -p 127.0.0.1:6060:6060 \
     -v code60-home:/home/node \
     -v "$HOME/projects:/workspaces" \
     mjholliday/code60:latest
   ```

2. **Open it.** Go to `http://127.0.0.1:6060` in your browser.
3. **Connect a provider and open a project.** The built-in **Code60 Agent** needs only an OpenRouter API key; other agents can be installed and signed in from the same dialog. Project workers need a Git repository with at least one commit.

Unsigned desktop previews for macOS, Windows and Linux are attached to each [GitHub pre-release](https://github.com/CodeManufactoryLLC/code60/releases). Your operating system warns before opening them, and they do not update themselves yet.

**Guides:** [install, open and update](knowledge/operations/getting-started/install-and-open.md) · [first provider and project](knowledge/operations/getting-started/first-provider-and-project.md) · [Remote Access (Beta)](knowledge/operations/getting-started/remote-access.md) · [provider sign-in](knowledge/reference/faq/provider-authentication.md) · [Docker options](docker/README.md) · [Windows](knowledge/operations/distribution/windows.md)

## More features

<details>
<summary><b>Chat and Relay</b></summary>

Relay, project chats, custom assistants and interactive workers share one chat window: the conversation in order, one "Worked for" summary per turn that expands to the agent's steps, and the live status as the last row. Errors, warnings and approvals appear in the conversation, and the composer stays at the bottom. Enter sends and Shift+Enter adds a line. Stop acts on the current conversation. While a turn runs you can keep typing: Enter queues the message (Queue) and Cmd+Enter, or Ctrl+Enter on Windows and Linux, stops the turn and sends it (Send now). Queued messages wait above the draft, send one per turn and can be edited, removed, sent now or cleared. After Stop or a restart the queue is held until you resume it or send a new message. You can switch chats while a turn is running and return to its messages, draft and pending approvals.

In a project chat, type `/` or `$` to browse commands. Select a suggestion and add arguments, or type the full `$name` directly. Use the adjacent Files and Changes panels to attach code.

</details>

<details>
<summary><b>Campaigns</b></summary>

Choose **Create Campaign** under **Chats**. Each campaign is a card with tabs for its chats, tasks, files, assistants and pull requests. Its name shows its Home: task progress, pull requests and merges per day. **Work Owner** opens its chat. Its Work Owner asks you questions and shows you files to approve in the conversation. A push, pull request or merge past its limit waits for your **Confirm**. See [the campaigns FAQ](knowledge/reference/faq/campaigns.md) for limits, reviews and what happens after a restart.

</details>

<details>
<summary><b>Schedules</b></summary>

**Settings → Schedules** lists every timed thing in one place: the schedules Relay, assistants and chats set for their conversations, and the background jobs that run a prompt alone. Run, pause, resume or end a schedule; run, pause or end a background job. Schedules run only while Code60 is running on an awake computer.

</details>

<details>
<summary><b>MCP servers</b></summary>

Configure MCP servers under **Settings → MCP Servers** with guided forms or validated JSON, scoped to User or an open project. The page includes activation, project approval, connection tests, secure credentials and OAuth, backup and reset, reviewed transaction recovery and safe troubleshooting reports. Configuration validity, authentication and observed connection health are reported separately. See [MCP configuration](MCP.md) and the [MCP recovery runbooks](knowledge/operations/runbooks/mcp-storage.md).

</details>

<details>
<summary><b>Remote Access (Beta)</b></summary>

Use Code60 from a phone, tablet or second computer on a trusted private network. Turn it on under **Settings → Remote Access (Beta)** from the localhost browser, then pair the other device with a single-use code. Traffic is plain HTTP, so use it only on a network you trust. See [Remote Access (Beta)](knowledge/operations/getting-started/remote-access.md).

</details>

<details>
<summary><b>Appearance</b></summary>

Code60 uses upstream IBM Carbon controls with White and G100 themes. Under **Settings → Appearance**, **Accent color** changes the default verdigris, and the browser remembers your choice across themes. Home, Settings and project and provider homes use destination rows with direct creation buttons. The Activity Bar on the left holds Relay (Mod+K), Chats, Campaigns, Projects, Search, Workspace (connection and appearance controls) and Settings; each shows its list in the Primary Sidebar beside the open tabs. The header offers Commands and Alerts.

</details>

## Project status

Code60 is in alpha. It ships as a Linux x64 Docker image, with unsigned desktop previews for macOS, Windows and Linux while the [conversion to desktop apps](ARCHITECTURE.md) continues. Contributors can run Code60 from source on macOS Apple Silicon, Linux x64 and Windows 10 or 11 with Node 24, npm and Git.

[COMPATIBILITY.md](COMPATIBILITY.md) lists supported platforms, protocol versions, pinned provider releases, Code Mode support and their support tiers.

## Contributing

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run prepare:models
npm run dev
```

Development uses isolated configuration and state under the ignored `test-results/dev`, a foreground Node backend and Vite React Fast Refresh. It prints a browser address, plus a code only when pairing is enabled. UI edits keep running agents; backend edits restart gracefully. Your normal Code60 data is untouched.

### Development commands

```sh
npm run check
npm run test:browser
npm run build
npm start
npm run shell
npm run readme:media
```

Browser tests run headlessly with fake providers and isolated state. `npm start` runs the built backend in the foreground; use `node dist/management/main.js open` in another terminal to open it. `npm run shell` runs the desktop shell from source; see [desktop packages](knowledge/operations/distribution/desktop.md). `npm run readme:media` records Code60 with a scripted demo agent and renders the video and stills above with [Remotion](media/readme/README.md).

<details>
<summary><b>Linux development container and Windows</b></summary>

An optional [Linux development container](.devcontainer/README.md) provides an isolated non-root x64 environment for development and headless browser tests. Docker Desktop is optional; the container uses a local Linux Docker engine with Compose v2. After installing the host dependencies above, run `npm run devcontainer -- start` to prepare the container and open the printed browser URL without VS Code. Ctrl+C stops it and cleans up its containers and images, keeping caches and each worktree's private provider home. Provider tools and file-based logins persist across container recreation; see the guide for installation and sign-in.

Development from source does not require Docker. On Windows, run the same commands in PowerShell with plain `npm ci`; building the host helper needs Microsoft C++ Build Tools and a Windows SDK ([Code60 on Windows](knowledge/operations/distribution/windows.md)).

</details>

New here? [CONTRIBUTING.md](CONTRIBUTING.md) covers reporting problems, finding something to work on and sending a pull request. Coding agents follow [AGENTS.md](AGENTS.md).

## Documentation

[FAQ](knowledge/reference/faq/INDEX.md) · [Architecture](ARCHITECTURE.md) · [Capabilities](knowledge/reference/capabilities/INDEX.md) · [MCP integration](MCP.md) · [Security](SECURITY.md) · [Privacy](PRIVACY.md) · [Releases](knowledge/operations/releasing.md) · [Recovery runbooks](knowledge/operations/runbooks/INDEX.md) · [Knowledge base](knowledge/INDEX.md)

## License

Code60 is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [TRADEMARKS.md](TRADEMARKS.md).
