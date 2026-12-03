# Code60

Code60 runs coding agents in isolated Git worktrees, with a browser interface and a local Node backend. It is distributed as a Linux x64 Docker image and needs a supported coding-agent provider. Contributors can also run it from source on macOS Apple Silicon, Linux x64 and Windows 10 or 11 with Node 24, npm and Git.

Code60 is being converted to desktop apps for macOS, Windows and Linux; see [ARCHITECTURE.md](ARCHITECTURE.md). Unsigned previews for every target are attached to each [GitHub pre-release](https://github.com/CodeManufactoryLLC/code60/releases). They are not signed yet, so your operating system warns before opening them, and they do not update themselves. On Windows, see [Code60 on Windows](knowledge/operations/distribution/windows.md) to install the unsigned per-user installer or run from source.

Closing the browser keeps approved agents and scheduled jobs running. Stop all in Chat stops interactive work; Stop Code60 Backend stops interactive and scheduled work together. Scheduled jobs run only while Code60 is running, and your computer must be awake.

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

Open `http://127.0.0.1:6060` in your browser. See the [Docker guide](docker/README.md) for Compose, environment variables and security options.

Provider CLIs keep their own authentication; Code60 never asks for their passwords. Standard Codex setup can install a pinned compatible CLI after you explicitly choose **Install Codex and sign in**. The other catalog harnesses also support explicit in-app installation and browser sign-in.

See [COMPATIBILITY.md](COMPATIBILITY.md) for supported platforms, protocol versions, pinned provider releases and their support tiers.

Inside the container, or in a source checkout, `code60 open` prints the address of the running backend and opens it. It never starts a backend. Pairing codes are skipped by default. Each
browser still gets its own session, and **Take control** explicitly replaces the
current controlling window. Refresh reconnects the same tab.

To require a code, run `code60 pairing on`. Use `code60 pairing off` to skip it
again, or `code60 pairing status` to inspect the setting. Changes ask for local
confirmation; add `--yes` for an explicitly intended noninteractive change. The
setting takes effect immediately when the backend is running. Browser sessions reconnect; approved agents keep running.

When pairing is enabled, `code60 open` prints a single-use code valid for sixty
seconds. Enter it in the browser. Restarting the backend requires a new code in
that mode. With pairing off, any browser on this computer can connect; enable
pairing when you want an explicit local authorization step.

Complete provider verification in the browser. **Code60 Agent** is built in and is the default provider: select it, choose **Enter OpenRouter API key**, paste a key from openrouter.ai/keys and select **Save key**. Code60 keeps the key in your system keychain, passes it only to Code60 Agent and starts new sessions on `openrouter/anthropic/claude-haiku-5.5` (change models from the composer). Replace or remove the key later under **Integrations → Providers**. To use Codex instead, select **Codex** to connect an existing authenticated installation. If missing, choose **Install Codex and sign in**; otherwise choose **Sign in to Codex** when prompted. Copy the displayed device code, open the sign-in page in its separate tab, and authorize with your ChatGPT account. Device-code login must be enabled in your ChatGPT security settings. Keep setup open until the fresh connection check and automatic save finish. **Connected** confirms both succeeded.

Manage verified providers under **Integrations → Providers**. The primary provider has **(Primary)** beside its name. Use a provider’s **More actions** menu to change the primary provider or disconnect it. Disconnecting your only provider returns Code60 to setup, and **Add Provider** reconnects it with your saved key. Saved model defaults can be cleared in the same list.

The same dialog installs and signs in to **Antigravity, Claude, Copilot, Droid, Kiro and OpenCode**. Choose Claude subscription or Anthropic Console, or choose ChatGPT/GitHub Copilot for OpenCode. Some providers return an authorization code to paste into Code60; others display a device code to enter on their website. If Copilot cannot use a system keychain, Code60 asks before allowing its private-file credential fallback. Keep setup open until verification and saving finish.

Installations use fixed, integrity-verified releases in private versioned backend-user storage, preserving existing CLIs and configuration. Native archives and platform packages run without vendor install scripts; the Claude ACP adapter uses npm with lifecycle scripts disabled. Provider logins stay in each harness’s own backend-user storage and survive normal dev-container recreation. Custom launch commands, enterprise endpoint forms and API-key entry for providers other than Code60 Agent retain external setup.

Codex installation uses non-root npm with lifecycle scripts disabled and the official registry, pinned to `@openai/codex@0.171.0`. Code60 activates its private copy under `~/.local/share/code60/providers/codex/0.171.0` and prefers it for the standard Codex connector without changing configuration or replacing an existing CLI. Codex stores credentials in its normal backend-user home. Closing/cancelling setup, reloading, taking control in another tab or stopping the backend cancels the owned installation/login process; it does not log out an account or remove issued credentials. Retry requests a new attempt. Unsupported CLIs offer the compatible installation; custom launch commands retain manual setup. Account switching, logout and API-key entry are outside this setup flow.

After verification Code60 returns to your last available destination for that database and browser. If it is gone, Code60 opens Relay. Select the **relay animation** checkbox beside the Back and Forward buttons to show Relay activity above **Chat**. This setting starts off and is saved in your browser. Focus it or hover over it to read its state. An exclamation mark means Relay needs attention, and a brief checkmark marks a completed turn. Use **Workspace** in the header for database selection and theme. The sidebar starts with **Home**, **Search**, **Chat** (Relay and project chats) and **Assistants**, followed by groups such as **Automations** (Scheduled Jobs and Workflows), **Integrations** (GitHub, MCP Servers and Providers), **Knowledge**, **Prompts**, **System** and **Settings**. Home also links to the Apps index.

Create or select a database and open a project through the host-side chooser. Project workers require Git with an initial commit. Relay can explicitly target a direct folder. Accept the displayed plan to dispatch work, inspect the automatically integrated changes, and use message Undo to restore covered files and return the request unsent. Undo does not reverse external website effects.

## LAN access (beta)

Before setting up a provider, close provider setup and choose **Remote Access (Beta)**
on the start screen to open its settings directly. No database is required.

Open **Experiments → Remote Access (Beta)** from Code60's localhost browser
and enable the switch. The page shows the current LAN URL, for example
`http://192.168.0.16:47994`, and a single-use six-digit pairing code valid for sixty seconds.
Codes appear as `123-456`; enter them with or without the hyphen.
Open that URL on the other device and enter the code. **New code** replaces the
previous code; **Take control** explicitly transfers control of the shared app.

Only the controlling localhost browser can enable/disable LAN access or generate
codes. LAN pairing is required even when localhost pairing is off. The enabled
preference survives restart; browser sessions and codes do not. The address follows
the current primary private IPv4 interface and uses the existing application port.
Missing networks or occupied ports show Unavailable; no alternate port is chosen.
Disabling access disconnects LAN views while approved agents and schedules continue.

Use a trusted LAN: HTTP traffic is unencrypted. File choosers show files on the
computer running Code60. There is no public hosting, TLS certificate setup or
router/firewall configuration. This works with Code60 run from source and the standalone
`npm run devcontainer -- start` launcher. Leave the localhost URL available for
server administration and recovery.

## Backend management

```sh
code60 status
```

Status is read-only: it reports the runtime and whether a backend is running, and never starts or repairs anything. There are no `service`, `setup`, `update` or `uninstall` commands. Stop the backend with **Stop Code60 Backend** in the interface, or by stopping its container or process; histories, databases, worktrees and settings are preserved. Only one backend can own application state, and uncertain work is never replayed.

Workspace chooser roots default to the user's home directory. Manage roots from your local terminal without stopping active runs:

```sh
code60 roots list
code60 roots add /absolute/workspace/root --yes
code60 roots remove /absolute/workspace/root --yes
```

This writes private `0600` `gateway/settings.json` atomically and hot-reloads a running gateway without interrupting active agents. If one configured root is temporarily unmounted or missing, healthy roots remain browsable. Use only directories you intend Code60 to access. The chooser lists the backend computer's files; it is not an upload dialog.

In the chooser, single-root setups open directly into the root folder and remember the last opened project's parent folder. Click a row to select or deselect it, double-click or press Enter (or tap the row chevron) to browse into a folder, use **Filter folders**, **Show hidden folders**, or **Load more** for large directories, and check **Will choose** plus the Git isolation, non-sandbox, and auto-approve summary before choosing. **Manage roots** shows configured roots read-only with CLI commands. Code60 internal state/data and `.git` directories are blocked, and sensitive system or credential folders require explicit confirmation. To create a database, navigate to its destination (starting in the default Code60 databases folder) and enter the filename. **New folder** creates a directory inside the current location.

In the chat File Explorer, click a row to select it. Use the chevron or Left and Right to collapse or expand folders. Double-click or press Enter on a file to open its read-only preview tab.


## Updates

Code60 does not update itself. Pull a newer image and recreate the container, keeping the `code60-home` volume:

```sh
docker pull mjholliday/code60:latest
docker stop code60 && docker rm code60
```

Then start the new container with the same volume. The desktop previews do not update themselves yet: install a newer package over the old one, and your data is kept. The `code60` command handles local status and settings only; it cannot submit prompts or run agents.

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

Relay, project chats, custom assistants and interactive workers share one chat window: the conversation in order, one "Worked for" summary per turn that expands to the agent's steps, and the live status as the last row. Errors, warnings and approvals appear in the conversation, and the composer stays at the bottom. Enter sends and Shift+Enter adds a line. Stop acts on the current conversation. You can switch chats while a turn is running and return to its messages, draft and pending approvals.

In a project chat, type `/` or `$` to browse commands. Select a suggestion and add arguments, or type the full `$name` directly. Use the adjacent Files and Changes panels to attach code. Workflows → Create with prompt uses the same composer to draft editable fields.

### Scheduled Jobs

**Automations → Scheduled Jobs** opens on Schedules. Scan schedule status, next run and live run status. Expand a row to read the saved prompt and settings. Use Run or Stop directly, or open the row menu to edit, pause, enable, inspect history or delete the job. New scheduled job opens a dedicated form.

Execution history shows all schedules by default. View history on a job applies an explicit filter. Search the loaded page, sort its columns, or select an execution for Transcript and Changes. Older and Latest page through retained records. The Code60 header offers Commands and Workspace, including connection and appearance controls.

### Appearance

Code60 uses upstream IBM Carbon controls and White/G100 themes across its browser UI. Under **Settings → Appearance**, use **Accent color** to change the default verdigris. The browser remembers your choice across themes. Home, Apps, Settings and project/provider homes
use destination rows with direct creation buttons.
