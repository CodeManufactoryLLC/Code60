---
id: KB-REF-018
title: "FAQ: Provider Support, Local Models, and Skills"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on Code60's standard Agent Provider catalog, local model harnesses, and repository or user-level skills.
updated: 2026-12-13
code_refs:
  - src/application/provider-catalog.ts
  - src/application/code60-provider.ts
  - src/application/provider-setup-policy.ts
related:
  - KB-OPS-023
  - KB-REF-019
  - KB-REF-006
tags:
  - faq
  - providers
  - skills
---

# FAQ: Provider Support, Local Models, and Skills

> **Applies to:** Code60 `v1.0.0-alpha.17` · **Last update:** `2026-12-13`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Provider Support

The standard provider catalog covers **Code60 Agent, Antigravity, Claude, Codex, Copilot, Droid, Kiro, and OpenCode**. Code60 connects to each one through ACP and never asks for provider passwords.

[Agent Providers](../../operations/getting-started/agent-providers.md) (`KB-OPS-023`) covers connecting, signing in, credential storage, and managing providers. [FAQ: Provider Authentication](provider-authentication.md) answers sign-in questions for each provider.

### Does Code60 work with local models?

Yes, through any agent that supports local models. Code60 does not run local language models directly and connects to coding-agent harnesses through ACP.

- **Through a harness:** Point a harness such as **OpenCode** at a local model server in that harness's own configuration. Code60's **Model** picker then shows the models it reports. See [What stays outside Code60](../../operations/getting-started/agent-providers.md#7-what-stays-outside-code60).
- **Workflows:** **Workflows** support any active **Agent Provider**, including harnesses that call local model servers.
- **Local embeddings:** Separately from coding agents, Code60 runs its own embedding model offline on the CPU without a graphics card or external service.

### Does Code60 use my Agent Provider's existing repository skills?

Yes in the worker layer, **Scheduled Jobs**, and **Workflows**, where each **Agent Provider** discovers skills from the repository working directory.

- **Worker layer, Scheduled Jobs, and Workflows:** Code60 starts project workers, **Scheduled Jobs**, and **Workflows** inside the repository's Git worktree (or direct target folder). Each **Agent Provider** discovers repository skills and instruction files there according to its own rules.
- **Orchestration layer:** In Code60's Two-Layer Architecture, **Relay**, **Custom Assistants**, and project orchestrators run in private Code60 workspace folders outside the Git checkout. Provider harnesses generally do not auto-discover repository skills for the orchestrator.

### Does Code60 use my Agent Provider's existing user-level skills?

Yes, through each **Agent Provider**, with one exception for **Code60 Agent**. Code60 does not read provider skill files directly.

- **Host environment:** Code60 launches **Agent Providers** with the backend user's normal home directory (`HOME`). Both orchestrators and workers receive whatever user-level skills and configuration that provider normally loads from the user's home directory.
- **Code60 Agent exception:** **Code60 Agent** skips the shared `~/.agents/skills` folder, which several coding tools use for user skills. It still loads skills from pi's own agent folder and from a project the user trusts.
- **Containers and custom paths:** The optional Linux development container gives each worktree its own private provider home volume separate from the host home directory. **Workflows** use the same provider environment as interactive sessions.

### Can a user switch Agent Providers mid-chat?

Yes, in **Relay**, **Custom Assistants**, and project chats when two or more providers stay active. Click the provider logo in the chat composer between turns and pick another provider.

Worker chats keep their original provider, and the global primary provider does not change. See [Switch providers in a chat](../../operations/getting-started/agent-providers.md#6-switch-providers-in-a-chat) for how Code60 hands off the conversation.
