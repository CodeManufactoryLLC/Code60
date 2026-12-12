---
id: KB-REF-019
title: "FAQ: Provider Authentication"
domain: reference
kind: reference
status: active
summary: Per-provider ACP authentication steps and credential boundaries for Code60 Agent, Antigravity, Claude, Codex, Copilot, Droid, Kiro, OpenCode, and Cursor.
updated: 2026-12-05
code_refs:
  - src/application/provider-catalog.ts
  - src/application/code60-provider.ts
  - src/application/provider-setup-policy.ts
  - src/application/provider-artifacts.ts
  - src/application/codex-provider.ts
related:
  - KB-REF-018
  - KB-REF-012
tags:
  - faq
  - providers
  - authentication
---

# FAQ: Provider Authentication

> **Applies to:** Code60 `v1.0.0-alpha.14` · **Last update:** `2026-12-05`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Code60 Agent

### How does Code60 authenticate with Code60 Agent?

Code60 Agent is built into Code60 and is the default provider. It needs no installation or sign-in, only an OpenRouter API key.

- **In-app setup:** Under **Integrations → Providers**, choose **Code60 Agent**, then **Enter OpenRouter API key**. Paste a key from `openrouter.ai/keys` and select **Save key**. Code60 verifies the connection with a fresh ACP probe.
- **Storage and limits:** Code60 stores the key in macOS Keychain or Linux Secret Service and passes it as `OPENROUTER_API_KEY` only to Code60 Agent. The browser can set, replace, or remove the key on the Providers page but never reads it back. An `OPENROUTER_API_KEY` already set in the backend environment takes precedence.
- **No keychain:** Without a usable keychain, such as in the Linux development container, Code60 offers to keep the key in memory until the backend restarts.
- **Reconnect:** Disconnecting Code60 Agent works even when it is your only provider. Choose **Add Provider** to connect it again. Code60 keeps your saved key and asks for a new one only if the check fails.
- **Models:** New sessions start on `openrouter/anthropic/claude-haiku-5.5`. Choose another model from the composer **Model** picker or save a role default.

## Antigravity

### How does Code60 authenticate with Antigravity?

Code60 connects to Antigravity through ACP (`agy acp`). It never asks for a Google password and never stores credentials.

- **Existing CLI:** If `agy` already exists on the machine with an active login, verify and connect it under **Integrations → Providers**.
- **In-app setup:** Install a private copy of Antigravity from **Integrations → Providers** and complete Google browser sign-in on `accounts.google.com`. Paste the authorization code into the setup dialog.
- **Storage and limits:** Antigravity keeps credentials in its own backend-user storage. Account switching, logout, and custom launch commands require external setup.

## Claude

### How does Code60 authenticate with Claude?

Code60 connects to Claude through ACP. It never asks for a password and never stores credentials.

- **Existing CLI:** If a Claude CLI with an active login already exists on the machine, verify and connect it under **Integrations → Providers**.
- **In-app setup:** From **Integrations → Providers**, install a private copy of Claude and its ACP adapter (`@agentclientprotocol/claude-agent-acp`) without overwriting existing tools. Choose **Claude subscription** or **Anthropic Console** sign-in, then complete login on `claude.ai`, `platform.claude.com`, or `console.anthropic.com`. Paste the authorization code from the browser into the setup dialog.
- **Storage and limits:** Claude keeps credentials in its own backend-user storage. Users manage API keys, account switching, logout, and custom launch commands outside Code60.

## Codex

### How does Code60 authenticate with Codex?

Code60 connects to Codex through ACP. It never asks for a ChatGPT password and never stores credentials.

- **Existing CLI:** If Codex already exists on the machine with an active login, select **Codex** under **Integrations → Providers** to verify and connect it.
- **In-app installation:** Choose **Install Codex and sign in** or **Sign in to Codex**. Installation puts `@openai/codex@0.171.0` in `~/.local/share/code60/providers/codex/0.171.0` without replacing an existing CLI.
- **Device-code sign-in:** Copy the device code on screen, open `https://auth.openai.com/codex/device`, and authorize with a ChatGPT account. ChatGPT security settings must allow device-code login. Keep setup open until ACP verification finishes and shows "Connected."
- **Storage and limits:** Codex keeps credentials in its normal backend-user storage. Users manage API keys, account switching, logout, and custom launch commands outside Code60.

## Copilot

### How does Code60 authenticate with Copilot?

Code60 connects to Copilot through ACP (`copilot --acp --stdio`). It never asks for a GitHub password and never stores credentials.

- **Existing CLI:** If `copilot` already exists on the machine with an active login, verify and connect it under **Integrations → Providers**.
- **In-app setup:** Install a private copy of Copilot from **Integrations → Providers**. Copy the device code on screen, open `https://github.com/login/device`, authorize with GitHub, and confirm saving the login.
- **Storage and limits:** Copilot keeps credentials in its own backend-user storage. Custom hosts, account switching, logout, and custom launch commands require external setup.

## Droid

### How does Code60 authenticate with Droid?

Code60 connects to Droid through ACP (`droid exec --output-format acp`). It never asks for a password and never stores credentials.

- **Existing CLI:** If Droid already exists on the machine with an active login, verify and connect it under **Integrations → Providers**.
- **In-app setup:** Install a private copy of Droid from **Integrations → Providers** and complete Factory's browser device-pairing flow on `app.factory.ai`. Code60 runs an authentication-only handshake that grants no file, terminal, or tool permissions. It shows the verification link, plus a code when Factory sends one, then runs a fresh ACP check after pairing finishes.
- **Storage and limits:** Droid keeps credentials in its own backend-user storage. Custom launch commands and account management outside initial sign-in require external setup.

## Kiro

### How does Code60 authenticate with Kiro?

Code60 connects to Kiro through ACP (`kiro-cli acp`). It never asks for a password and never stores credentials.

- **Existing CLI:** If `kiro-cli` already exists on the machine with an active login, verify and connect it under **Integrations → Providers**.
- **In-app setup:** Install a private copy of Kiro from **Integrations → Providers** and start its browser device-code flow on `app.kiro.dev` or `view.awsapps.com`. Copy the code on screen, authorize in a browser, and wait for ACP verification to finish.
- **Storage and limits:** Kiro keeps credentials in its own backend-user storage. Organization policies may block device-code sign-in. Custom enterprise settings and custom launch commands require external setup.

## OpenCode

### How does Code60 authenticate with OpenCode?

Code60 connects to OpenCode through ACP (`opencode acp`). It never asks for passwords and never stores credentials.

- **Existing CLI:** If OpenCode already exists on the machine with model-provider credentials, verify and connect it under **Integrations → Providers**. Code60 uses those credentials directly.
- **In-app setup:** Install a private copy of OpenCode from **Integrations → Providers**. Sign in to **ChatGPT** (`auth.openai.com/codex/device`) or **GitHub Copilot** (`github.com/login/device`) through browser device-code OAuth, an open authorization protocol.
- **Temporary login server:** During sign-in, Code60 runs a temporary local loopback OpenCode server with a password and with external plugins off. Code60 stops that server when login finishes or stops.
- **Storage and limits:** OpenCode keeps credentials in its own backend-user storage. API keys, other model integrations, and custom launch commands require external setup.

## Cursor

### How does Code60 authenticate with Cursor?

Cursor is currently absent from Code60's standard provider catalog. That catalog covers **Antigravity, Claude, Codex, Copilot, Droid, Kiro, and OpenCode**.

Code60 offers no in-app installation or sign-in flow for custom or external ACP launch commands. Users must authenticate those tools outside Code60 through each tool's own CLI.

## Signing In Again

### How do I sign in to a provider again?

Open **Integrations → Providers**, open **More actions** beside the provider, and choose **Sign in again**. Setup opens at that provider's sign-in step, and Code60 needs no restart.

- **Failure or cancel:** A sign-in that fails or stops returns to the same step.
- **Success:** Code60 checks the provider again and keeps the primary provider, every connection, and their order.
- **Limits:** **Sign in again** works only while no interactive agent work runs and no other setup is in progress. Custom launch commands do not offer it, and **Code60 Agent** uses its OpenRouter key row instead.
