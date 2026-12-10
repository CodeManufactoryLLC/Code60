# Code60

Code60 runs coding agents in isolated Git worktrees, with a browser interface and a local Node backend. It is distributed as a Linux x64 Docker image and needs a supported coding-agent provider. Contributors can also run it from source on macOS Apple Silicon, Linux x64 and Windows 10 or 11 with Node 24, npm and Git.

Code60 is being converted to desktop apps for macOS, Windows and Linux; see [ARCHITECTURE.md](ARCHITECTURE.md). Unsigned previews for every target are attached to each [GitHub pre-release](https://github.com/CodeManufactoryLLC/code60/releases). They are not signed yet, so your operating system warns before opening them, and they do not update themselves. On Windows, see [Code60 on Windows](knowledge/operations/distribution/windows.md) to install the unsigned per-user installer or run from source.

For common questions, see the [FAQ](knowledge/reference/faq/INDEX.md).

## Install and open

Run the Docker image, bound to your machine's loopback interface on port `6060`:

```sh
docker run --rm -it \
  --name code60 \
  -p 127.0.0.1:6060:6060 \
  -v code60-home:/home/node \
  -v "$HOME/projects:/workspaces" \
  mjholliday/code60:latest
```

Open `http://127.0.0.1:6060` in your browser, connect a provider (the built-in **Code60 Agent** needs only an OpenRouter API key) and open a project. See [COMPATIBILITY.md](COMPATIBILITY.md) for supported platforms, protocol versions, pinned provider releases and their support tiers.

## Getting started guides

- [Install, open and update](knowledge/operations/getting-started/install-and-open.md): Docker and desktop previews, `code60 open`, pairing codes, browser control, stopping the backend and updating.
- [First provider and project](knowledge/operations/getting-started/first-provider-and-project.md): connecting and managing providers, finding your way around, workspace roots, the project chooser, and applying or undoing a chat's changes.
- [Remote Access (Beta)](knowledge/operations/getting-started/remote-access.md): using Code60 from another device on a trusted private network.
- [Provider authentication FAQ](knowledge/reference/faq/provider-authentication.md): sign-in steps and credential boundaries for each provider.
- [Docker guide](docker/README.md): Compose, environment variables and security options.

## Development

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run prepare:models
npm run dev
```

Development uses isolated configuration/state under ignored `test-results/dev`, a foreground Node backend and Vite React Fast Refresh. It prints a browser address, plus a code only when pairing is enabled. UI edits preserve running agents; backend edits restart gracefully. Your normal Code60 data is untouched.

An optional [Linux development container](.devcontainer/README.md) provides an
isolated non-root x64 environment for development and headless browser tests.
Docker Desktop is optional; the container uses a local Linux Docker engine with
Compose v2. After installing the host dependencies above, run `npm run devcontainer -- start`
to prepare the container and open the printed browser URL without VS Code.
Ctrl+C stops it and cleans up its containers/images, retaining caches and each
worktree's private provider home. Provider tools and file-based logins persist
across container recreation; see the guide for installation and sign-in.
Development from source does not require Docker. On Windows, run the same commands in PowerShell with plain `npm ci`; building the host helper needs Microsoft C++ Build Tools and a Windows SDK ([Code60 on Windows](knowledge/operations/distribution/windows.md)).

```sh
npm run check
npm run test:browser
npm run build
npm start
npm run shell
```

Browser tests run headlessly with fake providers and isolated state. `npm start` runs the built backend in the foreground; use `node dist/management/main.js open` in another terminal to open it. `npm run shell` runs the desktop shell from source; see [desktop packages](knowledge/operations/distribution/desktop.md).

See [FAQ](knowledge/reference/faq/INDEX.md), [architecture](ARCHITECTURE.md), [capabilities](knowledge/reference/capabilities/INDEX.md), [MCP integration](MCP.md), [security](SECURITY.md), [releases](knowledge/operations/releasing.md) and [recovery runbooks](knowledge/operations/runbooks/INDEX.md).

### Workflows

**Automations → Workflows** creates ordered coding workflows manually or with **Create with
prompt**, runs them natively inside Code60 Gateway with any verified ACP provider
in dedicated saved-file worktrees, and shows implementation, verification, repair
and decision status. Work continues after closing the browser while the backend
stays running. See [Scheduled Jobs and Workflows](knowledge/reference/capabilities/automation.md) for
prerequisites, approval defaults, pause/resume behavior and recovery details.


MCP servers can be configured under **Integrations → MCP Servers** with guided forms or
validated JSON, scoped to User or an open project. The page includes activation,
project approval, connection tests, secure credentials/OAuth, backup/reset, reviewed
transaction recovery and safe troubleshooting reports. Configuration validity,
authentication and observed connection health are separate. See
[MCP configuration](MCP.md) and the [MCP recovery runbooks](knowledge/operations/runbooks/mcp-storage.md).

### Chat

Relay, project chats, custom assistants and interactive workers share one chat window: the conversation in order, one "Worked for" summary per turn that expands to the agent's steps, and the live status as the last row. Errors, warnings and approvals appear in the conversation, and the composer stays at the bottom. Enter sends and Shift+Enter adds a line. Stop acts on the current conversation. While a turn runs you can keep typing: Enter queues the message (Queue) and Cmd+Enter, or Ctrl+Enter on Windows and Linux, stops the turn and sends it (Send now). Queued messages wait above the draft, send one per turn and can be edited, removed, sent now or cleared. After Stop or a restart the queue is held until you resume it or send a new message. You can switch chats while a turn is running and return to its messages, draft and pending approvals.

In a project chat, type `/` or `$` to browse commands. Select a suggestion and add arguments, or type the full `$name` directly. Use the adjacent Files and Changes panels to attach code. Workflows → Create with prompt uses the same composer to draft editable fields.

### Scheduled Jobs

**Automations → Scheduled Jobs** opens on Schedules. Scan schedule status, next run and live run status. Expand a row to read the saved prompt and settings. Use Run or Stop directly, or open the row menu to edit, pause, enable, inspect history or delete the job. New scheduled job opens a dedicated form.

Execution history shows all schedules by default. View history on a job applies an explicit filter. Search the loaded page, sort its columns, or select an execution for Transcript and Changes. Older and Latest page through retained records. The Code60 header offers Commands and Workspace, including connection and appearance controls.

### Appearance

Code60 uses upstream IBM Carbon controls and White/G100 themes across its browser UI. Under **Settings → Appearance**, use **Accent color** to change the default verdigris. The browser remembers your choice across themes. Home, Apps, Settings and project/provider homes
use destination rows with direct creation buttons.
