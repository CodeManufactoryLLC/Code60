# Code60 Architecture

Code60 is a local Node.js 24 backend and React 19 / IBM Carbon browser application for orchestrating coding agents in isolated Git worktrees on macOS (`darwin-arm64`), Linux (`linux-x64`) and Windows (`win32-x64`, from source). An Electron desktop shell (`src/shell`) wraps that backend as a window, tray and supervisor on macOS, Linux and Windows; it is built and smoke-tested, and unsigned previews are attached to GitHub pre-releases. There is no preload bridge and no external workflow-engine daemon.

## Capability files

The project database sidecar owns a Capabilities directory outside Git. A stable project directory contains one folder per capability. The application reads intent.md and requirements.md as the proposed outcome and stores the approved text, actor and time together in SQLite. A queued build refers to that approval even after someone edits the files. Optional design.md and plan.md provide guidance.

Project chats and Factory sessions use the same file operations. The host binds a build to its project from the saved worktree record. Its separate MCP endpoint checks the current turn, open project, database and active build on every call. Saving a file does not send a message or grant authority.

## Accepted Direction: Electron Desktop Apps

Code60 is being converted to Electron desktop apps for macOS, Windows and Linux. The direction:

- Electron is a thin shell around the unchanged Node backend, in a new `src/shell` module.
- All OS-native behavior sits behind one `HostPlatform` port in `src/platform`.
- Pull requests stay gated on Linux; other operating systems run a small contract layer.
- Five desktop targets; the Docker image, CLI installer and login services are retired.

The platform port and the shell are implemented for macOS, Linux and Windows, with unsigned packages for all five targets and an update mechanism that stays off until packages are signed; release signing and the retirement of the Docker image are not done. The C4 model and the module table describe the code as it is, and each is amended in the pull request that changes the code it describes (`CON-3.1.2`).

## C4 Architecture & Progressive Navigation

Code60's canonical architecture is modeled in modular Structurizr DSL at [architecture/structurizr/workspace.dsl](architecture/structurizr/workspace.dsl) and documented in bounded progressive-disclosure pages under [knowledge/architecture/c4/INDEX.md](knowledge/architecture/c4/INDEX.md):

- **Level 1 — System Context (`code60-context`):** [context.md](knowledge/architecture/c4/context.md) (`KB-ARCH-001`)
- **Level 2 — Containers & Data Stores (`code60-containers`):** [containers.md](knowledge/architecture/c4/containers.md) (`KB-ARCH-002`)
- **Level 3 — Backend Components & Module Boundaries (`code60-gateway-components`):** [components-backend.md](knowledge/architecture/c4/components-backend.md) (`KB-ARCH-003`)
- **Level 3 — Browser SPA Components (`code60-renderer-components`):** [components-renderer.md](knowledge/architecture/c4/components-renderer.md) (`KB-ARCH-004`)
- **Dynamic Views — Core Runtime Flows:** [runtime-flows.md](knowledge/architecture/c4/runtime-flows.md) (`KB-ARCH-005`)
- **Deployment Views — Source Host, Docker & Desktop:** [deployment.md](knowledge/architecture/c4/deployment.md) (`KB-ARCH-006`)
- **Structurizr Tooling & Local Viewer Guide:** [structurizr-guide.md](knowledge/architecture/structurizr-guide.md) (`KB-ARCH-007`)

## Module Boundaries (`src/`)

All 16 modules under `src/` are enforced statically by [test/boundaries.test.ts](test/boundaries.test.ts) (cross-module imports must use `../<module>/index.js`; `renderer`, `bridge`, and `contracts` cannot import `node:*`; only `shell` may import `electron`). Inside `core`, the execution kernel `src/core/kernel/` may import only `agents`, `git`, `contracts`, `platform` and other kernel files, and the rest of `core` reaches it only through `core/kernel/index.js`. First-party plugins follow the same pattern: hosts in `src/application/plugins/` import only `bridge`, `platform` and themselves, and views in `src/renderer/plugins/` import only `bridge`, type-only `core`, React, Carbon and `src/renderer/kit.ts`:

| Module | Allowed internal dependencies | Role |
| --- | --- | --- |
| `gateway` | `application`, `automation`, `bridge`, `contracts`, `core`, `platform`, `agents`, `usage` | HTTP/SSE server, pairing/sessions, LAN ingress, MCP broker, OAuth callback |
| `application` | `core`, `bridge`, `platform`, `automation`, `search`, `usage`, `debugger` | `ApplicationHost`, Relay, projects, MCP, workflows facade, terminals, Memory |
| `management` | `gateway`, `platform`, `core`, `contracts`, `usage` | `code60` CLI (`status`, `open`, `pairing`, `roots`, `usage`, `heartbeat`) |
| `automation` | `core`, `contracts`, `platform`, `search` | In-process 1s scheduler, lanes, per-repo locks, headless prompt executor |
| `renderer` | `bridge`, `core` *(type-only)* | React 19 + Carbon SPA, Monaco, xterm.js, `BrowserClient` |
| `bridge` | `core` *(type-only)*, `search` *(type-only)*, `contracts` | Typed `ApplicationClient` RPC contract |
| `search` | `core`, `agents`, `contracts` | Embedding chunking and ranking, codebase chunking, hybrid ranking and the built-in search permission match |
| `usage` | `contracts`, `platform` | `UsageStore`, token estimates and usage reports |
| `debugger` | `contracts` | Debug cases, observations and the escalation ladder (pure) |
| `core` | `agents`, `git`, `contracts`, `platform` | Execution kernel, Orchestrator, run lifecycle, policy, WorkflowEngine on run records, config |
| `agents` | `contracts`, `platform` | `@agentclientprotocol/sdk` & `@modelcontextprotocol/sdk` adapters/transports |
| `commuter` | *(none)* | Built-in Code60 Agent (default provider): pi coding agent served over ACP on stdio, launched as a child process (`@earendil-works/pi-*`, `@agentclientprotocol/sdk`) |
| `git` | `platform` | Worktrees (`code60/*`), diffs, disposable-index snapshots, repo setup |
| `contracts` | *(none)* | Browser-safe Zod v4 schemas, capabilities catalog, prompt catalog, navigation |
| `shell` | `platform` | Electron desktop shell: window confined to the backend origin, tray, login item, and supervisor that runs the backend on the packaged Node.js; no application logic |
| `platform` | *(none)* | Host platform port (`HostPlatform`) with macOS, Linux and Windows adapters and an in-memory fake; process groups, guarded writes, keyring helper, PTYs, payload archives |

## Automatic Messages

Code60 sends a conversation text it generated itself (worker results and stall notices, schedule runs, accepted plans, review feedback, Work Owner items, workflow questions, Debugger briefs) only through that conversation's mailbox: the `Conversation Mailbox` component in `src/application/mail` and `src/application/mailbox*.ts` ([conversation-mailboxes.md](knowledge/architecture/conversation-mailboxes.md), `KB-ARCH-009`). Each route is named in `MAIL_ROUTES` (`src/contracts/mail-routes.ts`) and posted with `postAutomatic`; `npm run check:mail-seam` fails on any other automatic send.

## Viewing & Validating the C4 Model

```sh
npm run c4:check      # Fast zero-Docker static check (DSL includes, braces, src/ parity, KB docs)
npm run c4:validate   # Full upstream Structurizr DSL validation via pinned Docker image
npm run c4:view       # Interactive Structurizr viewer on http://127.0.0.1:8080 (Ctrl+C cleans up)
npm run c4:export     # Export Mermaid/PlantUML/static diagrams to gitignored test-results/c4/
```

See [SECURITY.md](SECURITY.md) for trust boundaries (`SEC-*`) and [.factory/skills/c4-architecture/SKILL.md](.factory/skills/c4-architecture/SKILL.md) for updating the model.
