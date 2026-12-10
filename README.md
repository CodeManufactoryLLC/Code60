<p align="center">
  <img src="packaging/icon.png" width="96" height="96" alt="Code60 icon">
</p>

<h1 align="center">Code60</h1>

<p align="center">
  <strong>Run a team of coding agents on your machine, each in its own Git worktree, and merge only what you approve.</strong>
</p>

<p align="center">
  Code60 turns one request into a plan, hands each task to an agent in an isolated worktree, checks the results and shows you every change before it touches your project.
</p>

<p align="center">
  <a href="https://github.com/CodeManufactoryLLC/code60/releases"><img src="https://img.shields.io/github/v/release/CodeManufactoryLLC/Code60?include_prereleases&label=release" alt="Latest release"></a>
  <a href="https://github.com/CodeManufactoryLLC/Code60/actions/workflows/ci.yml"><img src="https://github.com/CodeManufactoryLLC/Code60/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache 2.0 license"></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey" alt="macOS, Linux and Windows">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#see-it-in-action">See it in action</a> ·
  <a href="knowledge/reference/faq/INDEX.md">FAQ</a> ·
  <a href="ARCHITECTURE.md">Architecture</a>
</p>

<p align="center">
  <img src="docs/readme/hero.gif" width="100%" alt="Code60 Relay turning a request into a three-task plan, running three workers in isolated worktrees, checking each result and ending with four changed files ready to review">
</p>

## Why Code60

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>Parallel, without collisions</h3>
      Every worker gets its own Git worktree, and each chat merges its workers into its own tree. Nothing reaches your project folder until you choose <b>Apply to project</b>, and <b>Undo</b> restores the files a request changed.
    </td>
    <td width="33%" valign="top">
      <h3>The agents you already use</h3>
      Code60 Agent is built in. Antigravity, Claude, Codex, Copilot, Droid, Kiro and OpenCode connect through the Agent Client Protocol, keep their own sign-in, and can be installed and verified from inside Code60.
    </td>
    <td width="33%" valign="top">
      <h3>Keeps working when you look away</h3>
      Workflows run ordered tasks with independent verification and repair. Scheduled jobs run on a timetable. Close the browser and approved work carries on while the local backend runs.
    </td>
  </tr>
</table>

## See it in action

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/relay-plan.png" alt="Relay showing a three-task plan to rate limit an API, with Accept and Dismiss buttons and each task's target worktree">
      <p><b>Plan first.</b> Relay turns a request into tasks, each with its target and an isolated worktree. Nothing runs until you accept.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/relay-running.png" alt="Relay monitoring three workers, listed in the sidebar as Rate limiter, Limiter tests and API guide">
      <p><b>Work in parallel.</b> One worker per task, each in its own worktree, so they cannot overwrite each other.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/worker.png" alt="A worker's transcript listing the files it read and edited and the test command it ran">
      <p><b>See every step.</b> Open any worker to follow the files it reads, the edits it makes and the commands it runs.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/relay-done.png" alt="Relay reporting each task checked against the plan, with a 4 files changed button">
      <p><b>Checked against the plan.</b> Relay reviews each result before it reports the work as done.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/changes.png" alt="The changes panel listing four changed files beside a side-by-side diff of the new rate limiter">
      <p><b>Review before you apply.</b> Every changed file, with a full diff. Select lines to cite them back in chat.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/providers.png" alt="The Connect another provider dialog listing Code60 Agent, Antigravity, Codex, Copilot, Droid, Kiro and OpenCode">
      <p><b>Bring your own agent.</b> Connect an installed CLI, or install and sign in to one from the catalog.</p>
    </td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
  R[Your request] --> P[Plan you approve]
  P --> W1[Worker in worktree A]
  P --> W2[Worker in worktree B]
  P --> W3[Worker in worktree C]
  W1 & W2 & W3 --> V[Verify and repair]
  V --> T[The chat's own tree]
  T -->|Apply to project| F[Your project folder]
```

A request becomes a plan you approve. Each task runs in its own Git worktree, results are checked and repaired, and the accepted work is merged into the chat's own tree. Your project folder changes only when you apply it. Code60 runs locally: a Node backend with a browser interface, bound to your machine's loopback address.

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

## Feature tour

<details>
<summary><b>Chat and Relay</b></summary>

Relay, project chats, custom assistants and interactive workers share one chat window: the conversation in order, one "Worked for" summary per turn that expands to the agent's steps, and the live status as the last row. Errors, warnings and approvals appear in the conversation, and the composer stays at the bottom. Enter sends and Shift+Enter adds a line. Stop acts on the current conversation. You can switch chats while a turn is running and return to its messages, draft and pending approvals.

In a project chat, type `/` or `$` to browse commands. Select a suggestion and add arguments, or type the full `$name` directly. Use the adjacent Files and Changes panels to attach code.

</details>

<details>
<summary><b>Workflows</b></summary>

**Automations → Workflows** creates ordered coding workflows manually or with **Create with prompt**, which uses the same composer to draft editable fields. Workflows run natively inside Code60 Gateway with any verified ACP provider in dedicated saved-file worktrees, and show implementation, verification, repair and decision status. Work continues after closing the browser while the backend stays running. See [Scheduled Jobs and Workflows](knowledge/reference/capabilities/automation.md) for prerequisites, approval defaults, pause and resume behavior and recovery.

</details>

<details>
<summary><b>Scheduled Jobs</b></summary>

**Automations → Scheduled Jobs** opens on Schedules. Scan schedule status, next run and live run status. Expand a row to read the saved prompt and settings. Use Run or Stop directly, or open the row menu to edit, pause, enable, inspect history or delete the job. New scheduled job opens a dedicated form.

Execution history shows all schedules by default; View history on a job applies an explicit filter. Search the loaded page, sort its columns, or select an execution for Transcript and Changes. Older and Latest page through retained records. Scheduled jobs run only while Code60 is running on an awake computer.

</details>

<details>
<summary><b>MCP servers</b></summary>

Configure MCP servers under **Integrations → MCP Servers** with guided forms or validated JSON, scoped to User or an open project. The page includes activation, project approval, connection tests, secure credentials and OAuth, backup and reset, reviewed transaction recovery and safe troubleshooting reports. Configuration validity, authentication and observed connection health are reported separately. See [MCP configuration](MCP.md) and the [MCP recovery runbooks](knowledge/operations/runbooks/mcp-storage.md).

</details>

<details>
<summary><b>Remote Access (Beta)</b></summary>

Use Code60 from a phone, tablet or second computer on a trusted private network. Turn it on under **Experiments → Remote Access (Beta)** from the localhost browser, then pair the other device with a single-use code. Traffic is plain HTTP, so use it only on a network you trust. See [Remote Access (Beta)](knowledge/operations/getting-started/remote-access.md).

</details>

<details>
<summary><b>Appearance</b></summary>

Code60 uses upstream IBM Carbon controls with White and G100 themes. Under **Settings → Appearance**, **Accent color** changes the default verdigris, and the browser remembers your choice across themes. Home, Apps, Settings and project and provider homes use destination rows with direct creation buttons. The header offers Commands and Workspace, including connection and appearance controls.

</details>

## Project status

Code60 is in alpha. It ships as a Linux x64 Docker image, with unsigned desktop previews for macOS, Windows and Linux while the [conversion to desktop apps](ARCHITECTURE.md) continues. Contributors can run it from source on macOS Apple Silicon, Linux x64 and Windows 10 or 11 with Node 24, npm and Git.

[COMPATIBILITY.md](COMPATIBILITY.md) lists supported platforms, protocol versions, pinned provider releases and their support tiers.

## Contributing

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run prepare:models
npm run dev
```

Development uses isolated configuration and state under the ignored `test-results/dev`, a foreground Node backend and Vite React Fast Refresh. It prints a browser address, plus a code only when pairing is enabled. UI edits keep running agents; backend edits restart gracefully. Your normal Code60 data is untouched.

```sh
npm run check
npm run test:browser
npm run build
npm start
npm run shell
npm run readme:media
```

Browser tests run headlessly with fake providers and isolated state. `npm start` runs the built backend in the foreground; use `node dist/management/main.js open` in another terminal to open it. `npm run shell` runs the desktop shell from source; see [desktop packages](knowledge/operations/distribution/desktop.md). `npm run readme:media` regenerates the screenshots above with a scripted demo agent.

<details>
<summary><b>Linux development container and Windows</b></summary>

An optional [Linux development container](.devcontainer/README.md) provides an isolated non-root x64 environment for development and headless browser tests. Docker Desktop is optional; the container uses a local Linux Docker engine with Compose v2. After installing the host dependencies above, run `npm run devcontainer -- start` to prepare the container and open the printed browser URL without VS Code. Ctrl+C stops it and cleans up its containers and images, keeping caches and each worktree's private provider home. Provider tools and file-based logins persist across container recreation; see the guide for installation and sign-in.

Development from source does not require Docker. On Windows, run the same commands in PowerShell with plain `npm ci`; building the host helper needs Microsoft C++ Build Tools and a Windows SDK ([Code60 on Windows](knowledge/operations/distribution/windows.md)).

</details>

Before contributing, read [AGENTS.md](AGENTS.md) and [CONSTITUTION.md](CONSTITUTION.md). They cover worktrees, branching, testing standards and the guardrails every change must keep.

## Documentation

[FAQ](knowledge/reference/faq/INDEX.md) · [Architecture](ARCHITECTURE.md) · [Capabilities](knowledge/reference/capabilities/INDEX.md) · [MCP integration](MCP.md) · [Security](SECURITY.md) · [Releases](knowledge/operations/releasing.md) · [Recovery runbooks](knowledge/operations/runbooks/INDEX.md) · [Knowledge base](knowledge/INDEX.md)

## License

Code60 is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [TRADEMARKS.md](TRADEMARKS.md).
