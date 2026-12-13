---
id: KB-OPS-023
title: Agent Providers
domain: operations
kind: runbook
status: active
summary: Connect and sign in to each catalog coding-agent provider, see where its credentials live, manage or switch providers, and learn what stays outside Code60.
updated: 2026-12-13
code_refs:
  - src/application/provider-catalog.ts
  - src/application/provider-setup-policy.ts
  - src/application/provider-artifacts.ts
  - src/application/code60-provider.ts
  - src/application/codex-provider.ts
  - src/contracts/provider-login.ts
  - src/renderer/providers-page.tsx
related:
  - KB-OPS-020
  - KB-REF-006
  - KB-REF-018
  - KB-REF-019
tags:
  - getting-started
  - providers
  - authentication
---

# Agent Providers

Code60 runs coding agents from Agent Providers and talks to every provider through the Agent Client Protocol (ACP). It never asks for a provider password. If Code60 is not open yet, start with [First Provider and Project](first-provider-and-project.md) (`KB-OPS-020`).

## 1. The provider catalog

| Provider | Launch command | Sign-in method | Official sign-in site |
| --- | --- | --- | --- |
| **Code60 Agent** | Built in | OpenRouter API key | `openrouter.ai/keys` |
| **Antigravity** | `agy acp` | Google sign-in, then paste the authorization code | `accounts.google.com` |
| **Claude** | Pinned Claude ACP adapter | **Claude subscription** or **Anthropic Console** sign-in, then paste the authorization code | `claude.ai`, `platform.claude.com`, `console.anthropic.com` |
| **Codex** | Pinned Codex ACP adapter | ChatGPT device code | `auth.openai.com/codex/device` |
| **Copilot** | `copilot --acp --stdio` | GitHub device code | `github.com/login/device` |
| **Droid** | `droid exec --output-format acp` | Factory browser device pairing | `app.factory.ai` |
| **Kiro** | `kiro-cli acp` | Browser device code | `app.kiro.dev`, `view.awsapps.com` |
| **OpenCode** | `opencode acp` | **ChatGPT** or **GitHub Copilot** device code | `auth.openai.com/codex/device`, `github.com/login/device` |

Code60 installs and launches exact pinned releases. [COMPATIBILITY.md](../../../COMPATIBILITY.md) lists each pin and its support tier.

Cursor and other tools outside this catalog need a custom launch command. You install and sign in to those tools outside Code60.

## 2. Connect a provider

Open **Integrations → Providers** and choose a provider. There are two ways to connect it.

- **Use a CLI you already have:** If the provider's CLI is installed with an active login, Code60 verifies it and connects. OpenCode also reuses the model-provider credentials it already holds.
- **Install and sign in from Code60:** Choose the install and sign-in action. Code60 installs a private copy and opens the sign-in step from section 1. Your existing CLI and its configuration stay as they are.

Keep setup open until it shows **Connected**, which means verification and saving both finished. Closing or cancelling setup, reloading, taking control in another tab or stopping the backend cancels that setup's own install or login. It does not log out an account or remove issued credentials, and **Retry** starts a new attempt.

On Windows, Code60 does not install Antigravity or Kiro. Install them yourself, and Code60 uses the copy on your `PATH`.

## 3. Provider-specific notes

### 3.1 Code60 Agent

Code60 Agent is built in and is the default provider. It embeds the open-source pi coding agent and needs no installation or sign-in, only an OpenRouter API key.

- **Add the key:** Choose **Code60 Agent**, then **Enter OpenRouter API key**. Paste a key from `openrouter.ai/keys` and select **Save key**. Code60 checks the connection with a fresh ACP probe.
- **Key storage:** Code60 keeps the key write-only in the system keychain and passes it as `OPENROUTER_API_KEY` only to Code60 Agent. The browser can set, replace or remove the key but never reads it back.
- **No keychain:** Without a usable keychain, such as in the Linux development container, Code60 offers to keep the key in memory until the backend restarts.
- **Backend environment:** An `OPENROUTER_API_KEY` set for the backend takes precedence and shows as read-only. To change it, recreate the container or restart the backend.
- **Models:** New sessions start on `openrouter/anthropic/claude-haiku-5.5`. Choose another model from the composer **Model** picker or save a role default.

### 3.2 Claude and Codex

- **Claude:** Setup installs Claude and its ACP adapter. Choose **Claude subscription** or **Anthropic Console**, sign in, then paste the authorization code into the setup dialog.
- **Codex:** Choose **Install Codex and sign in** or **Sign in to Codex**. Enter the device code with a ChatGPT account whose security settings allow device-code login.
- **npm:** Installing Codex or the Claude ACP adapter needs `npm` on the backend machine.

### 3.3 Other providers

- **Antigravity:** Complete Google sign-in in the browser, then paste the authorization code into the setup dialog.
- **Copilot:** Enter the device code at `github.com/login/device` and confirm saving the login. Without a usable keychain, Code60 asks before Copilot keeps its login in a private file.
- **Droid:** Code60 runs a sign-in-only handshake that grants no file, terminal or tool permissions. It shows Factory's verification link, plus a code when Factory sends one.
- **Kiro:** Organization policies may block device-code sign-in. Custom enterprise settings need external setup.
- **OpenCode:** During sign-in, Code60 runs a temporary OpenCode server on loopback with a password and with external plugins off. Code60 stops it when sign-in ends.

## 4. Credentials and installation safety

- **Provider logins:** Each provider keeps its login in its own storage under the backend user's home directory. Code60 stores no provider credentials, except the Code60 Agent key in section 3.1.
- **Sign-in links:** Only the controlling setup dialog receives temporary device codes and sign-in links. Code60 accepts sign-in links only from the official sites in section 1.
- **Fixed releases:** Code60 checks each release's integrity before placing it in a private versioned folder. That folder is `~/.local/share/code60/providers/`, or `%LOCALAPPDATA%\code60\providers\` on Windows.
- **No install scripts:** Native archives run without vendor install scripts. The npm-based installs (Codex and the Claude ACP adapter) turn off npm lifecycle scripts.
- **Backend user:** Provider setup needs a non-root backend user. Logins survive normal dev-container recreation.

## 5. Manage providers

Manage connected providers under **Integrations → Providers**. The primary provider shows **(Primary)** beside its name.

- **More actions:** Open **More actions** beside a provider to choose **Set as Primary**, **Sign in again** or **Disconnect**. These actions need stopped interactive agent work and no setup in progress.
- **Sign in again:** Setup opens at that provider's sign-in step, for a login that expired or failed. Success checks the provider again and keeps the primary, every connection and their order.
- **Failed sign-in:** A failed or cancelled attempt returns to the same sign-in step. Custom launch commands do not offer **Sign in again**, and Code60 Agent uses its key row instead.
- **Disconnect:** Disconnecting removes the provider from Code60 only. It keeps model defaults, history and the provider's own login.
- **Primary provider:** The primary cannot disconnect until another provider is primary, unless it is the only one. Disconnecting your only provider returns Code60 to setup, and **Add Provider** reconnects it.
- **Model defaults:** Saved orchestrator and worker model defaults can be cleared in the same list.

## 6. Switch providers in a chat

In **Relay**, **Custom Assistants** and project chats, click the provider logo in the composer between turns. Pick another connected provider from the menu. Worker chats keep their original provider.

Code60 starts and checks the new provider first, moves active workers and posts a handoff notice in the transcript. On the next turn, it sends a short summary of earlier turns. The global primary provider does not change.

## 7. What stays outside Code60

Set these up in each provider's own CLI or configuration.

- **API keys:** Keys for every provider except Code60 Agent.
- **Accounts and endpoints:** Account switching, logout, custom hosts and enterprise endpoints.
- **Custom launch commands:** Commands for catalog providers, and for tools outside the catalog such as Cursor.
- **Local models:** Point a harness such as OpenCode at a local model server. The composer **Model** picker then shows the models that harness reports.
