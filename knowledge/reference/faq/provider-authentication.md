---
id: KB-REF-019
title: "FAQ: Provider Authentication"
domain: reference
kind: reference
status: active
summary: Short answers on how Code60 signs in to Code60 Agent, Antigravity, Claude, Codex, Copilot, Droid, Kiro, OpenCode, and Cursor, linking to the Agent Providers guide.
updated: 2026-12-13
code_refs:
  - src/application/provider-catalog.ts
  - src/application/code60-provider.ts
  - src/application/provider-setup-policy.ts
  - src/application/provider-artifacts.ts
  - src/application/codex-provider.ts
related:
  - KB-OPS-023
  - KB-REF-018
  - KB-REF-012
tags:
  - faq
  - providers
  - authentication
---

# FAQ: Provider Authentication

> **Applies to:** Code60 `v1.0.0-alpha.17` · **Last update:** `2026-12-13`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

Code60 connects to every provider through ACP and never asks for a provider password. [Agent Providers](../../operations/getting-started/agent-providers.md) (`KB-OPS-023`) has the full sign-in steps, credential storage, and provider management.

## Code60 Agent

### How does Code60 authenticate with Code60 Agent?

Code60 Agent is built in and is the default provider. It needs no installation or sign-in, only an OpenRouter API key that Code60 keeps write-only in the system keychain.

Under **Integrations → Providers**, choose **Code60 Agent**, then **Enter OpenRouter API key**. See [Code60 Agent](../../operations/getting-started/agent-providers.md#31-code60-agent) for key storage, the backend environment variable, and the default model.

## Antigravity

### How does Code60 authenticate with Antigravity?

Code60 connects to Antigravity through ACP (`agy acp`) and never stores its credentials. Connect an existing `agy` login, or install a private copy and complete Google sign-in with code paste-back.

See [Other providers](../../operations/getting-started/agent-providers.md#33-other-providers). Code60 does not install Antigravity on Windows.

## Claude

### How does Code60 authenticate with Claude?

Code60 connects to Claude through its pinned ACP adapter and never stores its credentials. Connect an existing Claude login, or install a private copy and sign in with **Claude subscription** or **Anthropic Console**.

See [Claude and Codex](../../operations/getting-started/agent-providers.md#32-claude-and-codex).

## Codex

### How does Code60 authenticate with Codex?

Code60 connects to Codex through its pinned ACP adapter and never stores its credentials. Connect an existing Codex login, or choose **Install Codex and sign in** and complete ChatGPT device-code login.

ChatGPT security settings must allow device-code login. See [Claude and Codex](../../operations/getting-started/agent-providers.md#32-claude-and-codex).

## Copilot

### How does Code60 authenticate with Copilot?

Code60 connects to Copilot through ACP (`copilot --acp --stdio`) and never stores its credentials. Connect an existing `copilot` login, or install a private copy and enter a GitHub device code.

See [Other providers](../../operations/getting-started/agent-providers.md#33-other-providers).

## Droid

### How does Code60 authenticate with Droid?

Code60 connects to Droid through ACP (`droid exec --output-format acp`) and never stores its credentials. Connect an existing Droid login, or install a private copy and complete Factory's browser device pairing.

See [Other providers](../../operations/getting-started/agent-providers.md#33-other-providers).

## Kiro

### How does Code60 authenticate with Kiro?

Code60 connects to Kiro through ACP (`kiro-cli acp`) and never stores its credentials. Connect an existing `kiro-cli` login, or install a private copy and complete its browser device-code flow.

Organization policies may block device-code sign-in. See [Other providers](../../operations/getting-started/agent-providers.md#33-other-providers).

## OpenCode

### How does Code60 authenticate with OpenCode?

Code60 connects to OpenCode through ACP (`opencode acp`) and never stores its credentials. Code60 reuses the model-provider credentials an existing OpenCode already holds.

You can also install a private copy and sign in to **ChatGPT** or **GitHub Copilot** with a device code. See [Other providers](../../operations/getting-started/agent-providers.md#33-other-providers).

## Cursor

### How does Code60 authenticate with Cursor?

Cursor is not in Code60's standard provider catalog. See [The provider catalog](../../operations/getting-started/agent-providers.md#1-the-provider-catalog) for the providers it covers.

Tools outside the catalog need a custom launch command. Install and sign in to them outside Code60, through each tool's own CLI.

## Signing In Again

### How do I sign in to a provider again?

Open **Integrations → Providers**, open **More actions** beside the provider, and choose **Sign in again**. Setup opens at that provider's sign-in step, and Code60 needs no restart.

See [Manage providers](../../operations/getting-started/agent-providers.md#5-manage-providers) for what a failed attempt does and when the action is available.
