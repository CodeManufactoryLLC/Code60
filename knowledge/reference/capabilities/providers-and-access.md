---
id: KB-REF-006
title: "Capabilities: Providers and Network Access"
domain: reference
kind: reference
status: active
summary: Generated capability specs for catalog coding-agent providers, Code60 auto-approval, Remote Access (Beta) private-LAN access and Container Preview.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - providers
  - models
  - lan
  - reference
---

# Capabilities: Providers and Network Access

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Providers

- ID: `providers`
- Status: shipped
- Purpose: Verify and choose coding-agent providers, starting with the built-in Code60 Agent (the default) connected by an OpenRouter API key; inspect and clear saved per-connector orchestrator and worker model defaults.
- Access: Settings → Providers → a row's drag handle, Move up or Move down, or Alt+Up Arrow and Alt+Down Arrow on a row; More actions beside a provider → Sign in again, Disconnect or Set as Primary; Settings → Providers → Code60 Agent → OpenRouter API key
- Prerequisite: none
- Agent access: read
- Confirmation: Installation and login are explicit human-only setup actions. Install [provider] and sign in authorizes the fixed release installation and continuation into browser login; authorization happens on the official provider website.
- Limits: Database-independent. Add Provider verifies catalog connectors. Code60 Agent is built in (no installation) and is listed first; Enter OpenRouter API key stores the key write-only in the OS keychain (or, with explicit consent when no keychain is usable, in backend memory until restart) and injects it as OPENROUTER_API_KEY only into that agent, whose default model is openrouter/anthropic/claude-haiku-5.5; the Providers page can replace or remove the key and shows only its status. A key supplied to the backend as OPENROUTER_API_KEY (the way to keep the agent ready across Docker container restarts) takes precedence: the backend removes it from its own environment at startup, keeps it only in memory, never stores it, the Providers page shows it as set in the backend environment and read-only, and changing it means recreating the container. After connection, choose Close or Add another provider. Standard Codex setup offers explicit installation of pinned @openai/codex@0.171.0 and device-code sign-in. The standard Claude and Codex commands launch exact ACP adapter releases (@agentclientprotocol/claude-agent-acp@0.110.1 and @agentclientprotocol/codex-acp@2.12.0); saved unpinned commands from earlier releases are migrated. A non-root backend user is required; Codex and the Claude ACP adapter require npm. The controlling setup dialog alone receives temporary codes and official HTTPS sign-in links; authorization-code paste-back and the fixed Copilot private-file storage confirmation are ephemeral. Login requires enabled ChatGPT device-code authentication, then a fresh ACP probe and automatic save. Closing, reload, takeover or shutdown cancels setup without logout. Other standard harnesses offer fixed pinned installations and browser sign-in: Antigravity with code paste-back, Claude subscription or Anthropic Console with code paste-back, Copilot and Kiro device codes, Droid device pairing, and OpenCode ChatGPT or GitHub Copilot OAuth. Custom launch commands and enterprise endpoints use manual setup. Credentials and managed tools persist in the backend user's home, including the container home volume. No account switching, logout, API-key entry for other providers, or management MCP tools. The list is a saved order numbered from 1, and position 1 is the primary. Each move saves at once; moving a provider to position 1, or Set as Primary, makes it the primary and the others keep their order. A new provider joins at the end. If a chat, Relay, assistant, new worker or review cannot start its provider (sign-in, quota, spawn failure, slow start), it moves to the next ready one in this order and stays, with a notice; a spawn failure or slow start is retried once, and fallback starts get 60 s. If all fail: one error. Never mid-turn or for scheduled jobs. Set as Primary uses saved command verification; Disconnect removes only Code60 membership and retains model defaults, history and external login. Sign in again opens setup at a connected provider's sign-in step, for when its login expired or failed: a failed or cancelled sign-in returns to that step, and success re-verifies the provider and keeps the primary, every connection and its order. It is offered for providers Code60 signs in to (not custom launch commands or the Code60 Agent, whose key has its own row). These actions require stopped interactive agent work and no setup transaction. The primary cannot disconnect until another provider is primary, except when it is the only connected provider: disconnecting it leaves no provider, keeps its saved key, and Add Provider reconnects it through first-run setup. Verified membership is not live connection health.
- Pages: `providers`
- Settings sections: none
- Tools: none

## Code60 auto-approval

- ID: `orchestration-permissions`
- Status: shipped
- Purpose: Choose whether to review each permission request from Relay, Custom Assistants, project chats and their workers, and separately agents' GitHub changes.
- Access: Settings → Auto-Approve
- Prerequisite: none
- Agent access: human-only
- Confirmation: When off, choose Allow once, Allow for this session (exact repeats only) or Deny in the requesting conversation. The Workspace approval count opens a waiting conversation, including archived project chats with a pending request.
- Limits: Defaults on. Changes apply to new ACP requests in live and future sessions. Pending requests still need an answer. Manual runs and scheduled automations have separate policies. A GitHub switch defaults off; the trust prompt's opt-out sets both off.
- Pages: none
- Settings sections: `auto-approve`
- Tools: none

## Code Mode

- ID: `code-mode`
- Status: shipped
- Purpose: Let agents reach connector tools by writing a short script, so only its result returns to the model; turn it off per provider.
- Access: Settings → Providers → Code Mode beside a provider
- Prerequisite: provider
- Agent access: human-only
- Confirmation: Approving a script approves every tool call in it. Only a person can change the switch.
- Limits: On by default for each provider marked On in COMPATIBILITY.md; other providers keep direct connector tools and show no switch. Chats and workers only, never scheduled jobs. A change applies to sessions that start after it. Scripts run in a sandbox with no network, files or environment and reach only the tools their session already held. Code60's own state-changing tools stay direct.
- Pages: none
- Settings sections: none
- Tools: none

## Remote Access (Beta)

- ID: `web-server`
- Status: shipped
- Purpose: Enable paired access to Code60 from another device on the same trusted LAN.
- Access: Settings → Remote Access (Beta)
- Prerequisite: none
- Agent access: human-only
- Confirmation: Turning the switch on explicitly enables trusted-LAN access. Pair each remote browser using six digits displayed as 123-456 (the hyphen is optional when entering it); take control explicitly. Server administration is localhost-only. Before provider setup, close the setup dialog and choose Remote Access (Beta) on the start screen.
- Limits: Off by default; remembers the enabled preference. Uses the current primary private IPv4 address and existing application port. Only the controlling localhost browser can toggle access or create single-use 60-second pairing codes; LAN always requires pairing, with ten attempts per minute. Paired devices use the full app with explicit single-browser control takeover, which moves waiting confirmations to the new window. Pairing with a code remembers the device at that LAN URL (only its credential's hash is saved), so new tabs, a backend restart and toggling access need no new code. Code60 reuses its last port when free; a taken port or a new address is a new URL that needs a new code. The localhost page lists paired devices with Forget and Forget all; forgetting ends the device's tabs at once, and devices unused for 30 days are forgotten. Disabling, address changes and backend restart end LAN tab sessions; approved work continues. HTTP is not encrypted. Native execution and the dev-container start launcher are supported; ordinary containers without the host controller report unavailable. LAN serves bundled assets without Vite/HMR or source maps. No custom ports, TLS, public hosting, router/firewall changes, passwords or separate service. Codes and device credentials are private responses, never URLs, cookies, snapshots or diagnostics.
- Pages: `web-server`
- Settings sections: none
- Tools: none

## Container Preview

- ID: `container-preview`
- Status: shipped
- Purpose: Open a web server that an agent or you started inside the Code60 Docker container, such as a development server, in its own browser tab.
- Access: Settings → Container Preview
- Prerequisite: none
- Agent access: human-only
- Confirmation: Click the address beside a listening port to open it in a new tab, or bookmark it. Only open servers that you or your agents started.
- Limits: Docker container on a loopback origin only; otherwise the page reports it is not available. Lists TCP ports 1024 and above that listen on container loopback (IPv4 or IPv6), excluding Code60's own sockets. Only the controlling browser can list ports, and previews are never served over the LAN. Each preview has its own address (http://<port>.localhost:<Code60 port>/) so the previewed page cannot reach Code60. Like a development server on localhost, a preview needs no sign-in: any page open in a browser on this computer can reach it, so do not rely on it being private. It works while the server runs, can be bookmarked or typed directly, and stops when the server stops. HTTP and WebSocket traffic (hot reload) are supported. Agents cannot list or open previews.
- Pages: `container-preview`
- Settings sections: none
- Tools: none
