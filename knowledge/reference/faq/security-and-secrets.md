---
id: KB-REF-012
title: "FAQ: Security Measures and Secrets"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on Code60's browser, API, process, MCP, and packaging safeguards and how Code60 handles secrets.
updated: 2026-12-30
code_refs:
  - src/gateway/server.ts
  - src/gateway/mcp-gateway.ts
  - src/platform/credential-store.ts
related:
  - KB-REF-011
  - KB-OPS-006
tags:
  - faq
  - security
  - secrets
---

# FAQ: Security Measures and Secrets

> **Applies to:** Code60 `v1.0.0-alpha.29` · **Last update:** `2026-12-30`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Security Measures

### What security measures does Code60 take?

Code60 protects the browser interface, local API, orchestration gateway, files, processes, and credentials, while agents still run with the user's operating-system permissions. See the [Security Policy](../../../SECURITY.md) for full details.

#### Browser, local network, and API boundaries

- **Localhost interface:** Code60 Gateway listens on `127.0.0.1` by default and enforces Host, Origin, and Content Security Policy (CSP) checks. Browser tabs use per-tab session tokens, explicit **Take control** transfers, and optional `code60 pairing on` codes. On **Take control**, waiting confirmations move to the new tab, and the previous tab stays visible but read-only.
- **Remote Access (Beta) limits:** Optional local-network access starts off and uses only the primary private IPv4 address. It enforces single-use 60-second pairing codes with rate limits, separates local and network sessions, serves only static release assets, and blocks management routes.
- **Desktop links:** Cloudflare handles HTTPS and the email PIN. Clear **Let the first browser pair with just the email PIN** to require Desktop approval or a one-time key. See [remote setup](../../operations/distribution/remote-setup.md).
- **Remembered devices:** Code60 remembers a paired device at that network address. You can forget it on the localhost page, and an unused device is forgotten after 30 days.
- **Narrow application API:** Code60 Gateway validates every request against a strict operation map and exposes no generic shell or filesystem interface. File choosers accept only opaque IDs inside local workspace roots, and human confirmations stay browser-only.

#### Process, filesystem, and storage safeguards

- **Process safety:** Code60 spawns subprocesses with argument arrays without a shell and checks process identity before stopping any process. Local management commands authenticate through private filesystem metadata outside browser origins.
- **Symlink and file guards:** Private configuration and state operations reject symlinks, hard links, and world-writable paths using `O_NOFOLLOW` and atomic staging. New run directories and files use private permissions (`0700` and `0600`).
- **Diagnostics and redaction:** Operational errors and `stderr` tails apply best-effort redaction for common tokens, headers, and private keys. People see the real error text after that redaction, up to 2 KiB. Diagnostic logs keep only strict event metadata and exclude prompts, transcripts, paths, and secrets.
- **Contributor telemetry:** Opt-in dev telemetry (`npm run dev -- --telemetry`) starts off and keeps prompts and transcripts on the local machine only. It removes common credential patterns and keeps at most 256 MiB for 3 days.
- **Desktop notifications:** The desktop app shows only the detail **Settings → Notifications** allows. Code60 Gateway removes the rest before the desktop shell reads an alert.

#### Orchestration, MCP, and browser-tool controls

- **Orchestration gateway:** Code60's orchestration MCP server runs behind a token check on `127.0.0.1` with size and time limits. Workers never receive Code60's orchestration tools. **Relay**, **Custom Assistants**, and project chats get the six `code60_incident` tools, which run only the **Debugger** catalog repair for a case.
- **Agent messages:** **Relay**, **Custom Assistants**, and project chats also get `code60_send` and `code60_reply`. Code60 checks each send against one route table. A message from another agent arrives as data and grants no permission.
- **MCP servers and network policy:** Project MCP definitions start off and require human approval for their exact revision. Stdio servers run without a shell in an allowlist environment. HTTP servers check Domain Name System (DNS) destinations, block cloud metadata addresses, and require HTTPS for credentials outside loopback.
- **MCP secrets and OAuth:** Secrets stay in macOS Keychain, Linux Secret Service, or explicit temporary memory and never reach the browser. OAuth, an open authorization protocol, enforces S256 Proof Key for Code Exchange (PKCE), exact issuer checks, and single-use five-minute callbacks.
- **Browser automation tool:** The `code60_browser` tool runs Playwright in a private context and blocks host-code execution, installation, file upload, and page WebMCP tools. Workers, helpers, and **Scheduled Jobs** do not receive it.

#### Package integrity and repository checks

- **Provider setup and updates:** In-app provider setup checks release integrity, disables npm lifecycle scripts, and accepts only exact official HTTPS login domains. Code60 does not update itself. You update the Docker image by pulling a newer tag.
- **Repository security scans:** Security workflows run CodeQL, lockfile dependency audits, and Gitleaks secret scans on pull requests, pushes to `main`, and a weekly schedule.

## Secret Handling

### How does Code60 handle secrets?

Code60 keeps secrets out of configuration files, diagnostic logs and agent tool payloads. Browser storage rules vary by connection type. Code60 Server uses a cookie when you choose **Remember this browser**.

- **Agent Provider credentials:** Code60 never asks for provider passwords, and each **Agent Provider** keeps credentials in its own backend-user storage. **Code60 Agent** is the exception: Code60 keeps its OpenRouter key write-only in the system keychain. Temporary device codes and OAuth links stay inside the active setup dialog and never enter snapshots, browser storage, or logs.
- **MCP secrets and OAuth:** `mcp.json` files hold credential references and contain no raw secret values. Users save secrets into macOS Keychain, Linux Secret Service, or explicit temporary **Code60 Gateway** memory (which clears on restart or sign-out). Unavailable keychains never fall back silently, and no browser endpoint can read secrets back.
- **Session and management tokens:** Browser session tokens stay in per-tab session storage outside URLs and cookies. Local CLI management tokens stay in private local files outside browser reach, and single-use pairing codes expire after 60 seconds.
- **Remembered device credentials:** A device on the local network keeps its credential in browser storage, outside URLs and cookies. The backend saves only a hash of it.
- **Redaction and transcript limits:** Diagnostic logs exclude prompts, transcripts, paths, and secrets, while error messages and `stderr` tails apply best-effort credential redaction. Code60 does not encrypt or automatically scrub conversation transcripts (`events.jsonl`), so users must keep secrets out of prompts and command arguments.
