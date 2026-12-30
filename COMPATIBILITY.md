# Compatibility Matrix

This page lists the protocols, coding-agent providers, platforms and tools Code60 works with, and how strongly each claim is backed. It describes Code60 `1.0.0-alpha.29`.

Last verified: 2026-12-30.

## Support tiers

Every row below has a tier. The tier says what we promise and what evidence stands behind the promise.

| Tier | Name | What it means | Evidence |
|---|---|---|---|
| **1** | Tested | Exercised by required CI jobs. A regression blocks the merge. Fixed first. | Required CI jobs in [`ci.yml`](.github/workflows/ci.yml) (selected by [`ci-impact.mjs`](scripts/ci-impact.mjs) from the files a change touches) and the release image validation in [`release.yml`](.github/workflows/release.yml). |
| **2** | Supported | Pinned or documented, and bugs are fixed, but CI does not exercise it end to end (for example, it needs a real provider sign-in or a platform CI does not run). | Unit or contract tests against fakes, plus manual checks at release time. |
| **3** | Best effort | Expected to work because it speaks an open protocol or uses a standard runtime. Not tested. Fixes and reports are welcome. | None. |
| **X** | Unsupported | Known not to work, or refused on purpose. | A documented reason. |

## Protocols

| Protocol | Versions | Code60's role | Tier | Evidence |
|---|---|---|---|---|
| [Agent Client Protocol](https://agentclientprotocol.com) (ACP) | `1` | Client: launches agents and drives their sessions | 1 | [`acp-client.test.ts`](src/agents/acp-client.test.ts) |
| [Model Context Protocol](https://modelcontextprotocol.io) (MCP), Code60's own server | `2025-11-25` (preferred), `2025-06-18`, `2025-03-26`, `2024-11-05` | Server: gives agents Code60's tools | 1 | [`mcp-server.test.ts`](src/application/mcp-server.test.ts), [`e2e.test.ts`](test/e2e.test.ts) |
| MCP, connectors and the browser tool | Negotiated by the MCP SDK 1.32.3 (up to `2025-11-25`) | Client: connects to MCP servers you add, and to Playwright MCP | 1 | [`mcp-connector-protocol.test.ts`](test/mcp-connector-protocol.test.ts), [`browser-client.test.ts`](src/application/browser-client.test.ts) |
| MCP transport: stdio | n/a | Server and client | 1 | Same as above |
| MCP transport: Streamable HTTP | n/a | Client (connectors) | 1 | [`mcp-authentication.test.ts`](test/mcp-authentication.test.ts), [`mcp-management.e2e.ts`](test/mcp-management.e2e.ts) |
| [GitHub REST API](https://docs.github.com/rest) | `2022-11-28` (`X-GitHub-Api-Version`), through Octokit core 7.0.8 | Client: reads pull requests, issues and checks of each open project's `github.com` repository for the GitHub page and agent tools, and makes the GitHub page's fixed changes (comment, merge, close or reopen, rerun failed workflow runs) and opens, edits and merges a campaign's pull requests | 1 | [`github-octokit.test.ts`](test/github-octokit.test.ts), [`github-service.test.ts`](test/github-service.test.ts) |
| [GitHub GraphQL API](https://docs.github.com/graphql) | One fixed read-only query (GitHub does not version its GraphQL schema) | Client: reads the GitHub page's pull requests, check counts and issues in one request | 1 | [`github-octokit.test.ts`](test/github-octokit.test.ts), [`github-service.test.ts`](test/github-service.test.ts) |

The supported protocol versions are defined in one place, [`src/contracts/compatibility.ts`](src/contracts/compatibility.ts). Tests read the same values, so this table and the code cannot silently drift apart.

**Protocol notes**

- **ACP version negotiation.** Code60 asks for ACP v1. Under the ACP spec, an agent that supports v1 answers v1 even if it also supports newer versions. An agent that answers with any other version is refused with an error naming the agent and the versions Code60 supports.
- **Code60's MCP server is tools-only.** It does not offer resources, prompts, sampling, elicitation or tasks. A call to an unknown tool gets the standard JSON-RPC `-32602` error; a tool that fails returns an `isError` result.

## Coding-agent providers

All providers connect over ACP. "Pinned" means Code60 installs or launches that exact release; a newer release is not used until Code60 updates the pin.

| Provider | Pinned release | ACP entry point | Tier | Code Mode | Notes |
|---|---|---|---|---|---|
| Code60 Agent (built in, the default) | Ships with Code60 | `code60-agent` | 1 | On | Needs an OpenRouter API key. |
| Claude Code | `2.1.331` with adapter `@agentclientprotocol/claude-agent-acp@0.110.1` | ACP adapter | 2 | Not yet verified | |
| Codex | `@openai/codex@0.171.0` with adapter `@agentclientprotocol/codex-acp@2.12.0` | ACP adapter | 2 | Not yet verified | Adapter 2.12.0 is the newest release built for Codex 0.171.x. |
| GitHub Copilot CLI | `1.0.129` | `copilot --acp --stdio` | 2 | Not yet verified | [Campaign Manager tool discovery](test/copilot-mcp.test.mjs) checks the first model request with the pinned CLI. |
| Factory Droid | `1.18.0` | `droid exec --output-format acp` | 2 | Not yet verified | |
| OpenCode | `1.19.6` | `opencode acp` | 2 | Its own | |
| Antigravity | `1.6.4` | `agy acp` | 2 | Not yet verified | |
| Kiro | `3.5.0` | `kiro-cli acp` | 2 | Not yet verified | |
| Any other ACP agent (custom launch command) | Not pinned | Your command | 3 | Off | Must answer ACP v1. |
| Enterprise or self-hosted provider endpoints | Not pinned | Manual setup | 3 | Off | |

**Why the catalog providers are Tier 2:** CI can't sign in to real provider accounts. The setup, install and sign-in flows are covered end to end against fake provider tools ([`provider-login.e2e.ts`](test/provider-login.e2e.ts), [`all-provider-login.e2e.ts`](test/all-provider-login.e2e.ts), [`provider-runtime.test.ts`](test/provider-runtime.test.ts)), but the real harnesses are checked by hand.

**Copilot release check.** Set `CODE60_COPILOT_ARCHIVE` to the downloaded npm tarball for your platform and run `npm test -- test/copilot-mcp.test.mjs`. The test verifies the archive, starts Copilot offline and checks the tools it sends to a local model endpoint. Without the archive, only the pin and archive URLs are checked. Copilot 1.0.114 could open a chat while rejecting Code60's stdio MCP server.

**Code Mode column:** whether a provider's chats and workers receive Code60's script server in place of their connectors ([MCP.md](MCP.md#code-mode)). **On** needs a passing run of `npm run test:code-mode:live -- --provider <id>` against the pinned release; the run uses that provider's account and is billed, so CI does not make it. **Not yet verified** and **Off** mean the provider keeps direct servers. **Its own** means the harness already puts every server behind a Code Mode of its own, so Code60 adds none. The values are `CODE_MODE_SUPPORT` in [`compatibility.ts`](src/contracts/compatibility.ts).

Code60 checks connected providers at startup and standard commands before launch. If a private Code60 installation is older than the pinned CLI, Code60 installs the new version alongside it. Failed upgrades leave the old files intact and retry on the next launch. System installations, custom commands and explicit overrides stay under your control.

Pins live in [`provider-artifacts.ts`](src/application/provider-artifacts.ts) (release archives with integrity hashes) and [`compatibility.ts`](src/contracts/compatibility.ts) (ACP adapters). Setups saved by earlier Code60 releases with unpinned adapter commands are migrated to the pinned commands automatically.

## Runtime and platforms

| Target | Details | Tier | Evidence |
|---|---|---|---|
| Docker image [`mjholliday/code60`](docker/README.md) | `linux/amd64`, Debian 12, Node `24.22.0`, port `6060` | 1 | Docker image acceptance in CI and at release |
| Linux x64 or macOS on Apple Silicon (arm64), from source | Contributor use only: Node `>=24.22.0 <25`, npm and Git; `npm run dev`, or `npm run build` then `npm start`. There is no installer, updater or background service | 3 | |
| [Desktop internet link](knowledge/operations/distribution/remote-setup.md) | Packaged cloudflared 2026.12.2, temporary HTTPS and WSS. Windows ARM uses x64 emulation | 3 | Local HTTPS browser rehearsal via `npm run test:desktop:link`. Live email and connectivity depend on Cloudflare. |
| [Linux VPS setup](knowledge/operations/distribution/remote-setup.md) | Dedicated Linux x64 with systemd, Docker Compose 2.24.4+ and OpenSSL 3 | 3 | `npm run test:server:vps` exercises the local edge, storage and backup. |
| [Cloud operator preview](knowledge/operations/distribution/server-cloud.md) | Private catalog and enrollment v1, Node 24 on macOS or Linux, isolated Linux Docker engines, x86-64 Server | 3 | `npm run test:server:cloud` with controlled agents and local Git. No public service. |
| [Server AWS preview](knowledge/operations/distribution/server-aws.md) | Template v2, us-east-1, x86-64 Amazon Linux 2023 and Docker | 3 | `npm run test:server:aws` covers local contracts and proxy. Live stack acceptance pending. |
| [Portable Server](knowledge/operations/distribution/server-portable.md) | Linux x64 Docker Compose, private NGINX or Caddy with mutual TLS, one owner. Control and bundle format 1. Import from the 1.0.0-alpha.28 remote beta or matching portable build | 2 | [Container tests](src/gateway/container.test.ts), `npm run test:server` and `npm run test:server:upgrade` |
| Docker on Apple Silicon | Runs the `linux/amd64` image under emulation | 3 | |
| Windows Subsystem for Linux 2 (x64) | Behaves as Linux x64 | 3 | |
| Windows 10 or 11 x64 (native), from source | Contributor use only, as above. Needs Microsoft C++ Build Tools and a Windows SDK (10.0.17763 or later) to build the host helper (`native/windows/code60-host.cpp`) | 3 | The platform module's tests run on a Windows runner in CI ([`ci.yml`](.github/workflows/ci.yml), `platform` job); the backend and browser UI were checked by hand. The application's own tests do not run on Windows yet. Managed provider installs are pinned for Windows x64 and arm64 for Claude Code, GitHub Copilot CLI, Factory Droid and OpenCode; Antigravity and Kiro are not installed by Code60 on Windows and say so in setup. |
| Windows on arm64, Linux arm64 | | X | Unsigned desktop packages are built and smoke-tested for them ([`desktop.yml`](.github/workflows/desktop.yml)), but nothing is released and running from source there is untested. |
| macOS on Intel | | X | Not a payload target ([`payload-descriptor.mjs`](src/platform/payload-descriptor.mjs)), so nothing is built or released for it. |
| Alpine or other musl-based Linux | | X | The bundled ONNX embedding runtime needs glibc. |
| Running the backend as root | | X | Provider setup requires a non-root backend user. |

### Planned desktop targets

Code60 is being converted to Electron desktop apps. The targets below are planned. Unsigned packages for macOS arm64, Linux x64 and arm64, and Windows x64 and arm64 are built by [`desktop.yml`](.github/workflows/desktop.yml) with Electron `45.8.2` and a bundled Node `24.22.0` ([desktop packages](knowledge/operations/distribution/desktop.md)); none is released, so none has a support tier. macOS on Intel is not planned; the table above remains the statement of what is supported today. Each target joins that table, at the tier its CI evidence backs, in the pull request that adds the evidence.

| Planned target | Package | Supported today |
|---|---|---|
| macOS arm64 | dmg and zip | From source only, see above |
| Windows x64 | Per-user installer | From source only, see above |
| Windows arm64 | Per-user installer | No |
| Linux x64 | AppImage and deb | Docker image, see above |
| Linux arm64 | AppImage and deb | No |

The native install (CLI installer, updater and login service) has been removed. The Docker image is retired later in this conversion: its row keeps Tier 1 until the Linux x64 desktop package has its own CI evidence.

**Git:** required, version `2.36.0` or newer (`MINIMUM_GIT_RELEASE`). Worktree cleanup uses `git worktree list -z`, which older releases lack. Health Check reports an older Git as Action needed; the Docker image ships Debian 12's Git, which is newer.

## Browsers (Code60 UI)

| Browser | Tier | Evidence |
|---|---|---|
| Chromium (headless, via Playwright) | 1 | Browser journeys in CI ([`playwright.config.ts`](playwright.config.ts)) |
| Current Chrome, Edge, Firefox and Safari | 3 | Not tested |

## Bundled MCP servers

These are configured in [`mcp.default.json`](mcp.default.json).

| Server | Pinned release | Tier |
|---|---|---|
| `@playwright/mcp` (browser tool) | `0.0.84` | 2 |
| `@upstash/context7-mcp` | `4.5.1` | 2 |
| Any MCP server you add | Not pinned | 3 |

## Version policy

- **Providers and adapters:** Code60 supports the exact pinned release, not a range. Updating a pin is a code change that goes through CI like any other.
- **Protocols:** Code60 keeps accepting older MCP revisions so that existing servers and clients keep working, and prefers the newest revision it supports.
- **Node:** running from source requires Node 24 (`>=24.22.0 <25`); the Docker image ships its own.

## Updating this page

Keeping this page current is required by section 7 of [CONSTITUTION.md](CONSTITUTION.md) (`CON-7.1.1` to `CON-7.1.5`). [`test/compatibility-matrix.test.ts`](test/compatibility-matrix.test.ts) fails `npm run check` when a version stated here differs from the code, or when a Tier 1 or Tier 2 row has no evidence.

Change the code first, then this page, in the same pull request. `npm run upkeep:bump -- <target>` does steps 1 to 3 and the tables for the pins it knows (`-- --list` names them):

1. Protocol versions, ACP adapter pins, bundled MCP servers (repeated in [`mcp.default.json`](mcp.default.json)) and tested plugin tools: [`src/contracts/compatibility.ts`](src/contracts/compatibility.ts).
2. Provider release pins: [`src/application/provider-artifacts.ts`](src/application/provider-artifacts.ts). Update each integrity hash together with its version.
3. Docker base image: [`docker/Dockerfile`](docker/Dockerfile).
4. Run `npm run generate:capabilities && npm run kb:check`, then `npm run check`.
5. Update the tables above and the "Last verified" date.

A row moves up a tier only when the evidence column names a test or CI job that backs it.
