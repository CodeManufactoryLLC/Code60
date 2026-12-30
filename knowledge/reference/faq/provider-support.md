---
id: KB-REF-018
title: "FAQ: Provider Support, Local Models, and Skills"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on Code60's standard Agent Provider catalog, local model harnesses, and repository or user-level skills.
updated: 2026-12-30
code_refs:
  - src/application/provider-catalog.ts
  - src/application/provider-runtime.ts
  - src/application/codex-provider.ts
  - src/application/code60-provider.ts
  - src/application/provider-setup-policy.ts
  - src/application/provider-handoff.ts
related:
  - KB-REF-019
  - KB-REF-006
tags:
  - faq
  - providers
  - skills
---

# FAQ: Provider Support, Local Models, and Skills

> **Applies to:** Code60 `v1.0.0-alpha.29` · **Last update:** `2026-12-30`
> Open **Settings → About** or run `code60 status` to check the local Code60 version.

## Provider Support

Code60 connects both layers of its Two-Layer Architecture to coding-agent providers through ACP. It never asks for provider passwords. Providers keep their own credentials, except **Code60 Agent**, whose OpenRouter key Code60 keeps in the system keychain.

The standard provider catalog covers **Code60 Agent, Antigravity, Claude, Codex, Copilot, Droid, Kiro, and OpenCode**. Under **Settings → Providers**, a user can verify a CLI that already holds an active login. A user can also run Code60's in-app installation and browser sign-in flow.

In-app setup verifies release integrity before placing exact versions into private backend-user storage. It leaves existing CLIs and configuration intact. Users manage other providers' API keys, account switching, logout, enterprise endpoints, and custom launch commands outside Code60.

**Code60 Agent** is built in and is the default provider. It embeds the open-source pi coding agent and needs only an OpenRouter API key.

See [FAQ: Provider Authentication](provider-authentication.md) for per-provider login steps covering Code60 Agent, Antigravity, Claude, Codex, Copilot, Droid, Kiro, OpenCode, and Cursor.

### Do I need to reinstall a provider after updating Code60?

If you installed the CLI through Code60, it updates automatically. Code60 checks connected providers at startup and checks again before launching a provider. It installs the newer pinned version alongside the previous copy.

If a download fails, Code60 keeps the previous files and retries the next time you launch that provider.

If you installed the CLI yourself, keep using your usual update method. Code60 leaves system CLIs, custom commands and explicit executable overrides alone.

### Does Code60 work with local models?

Yes, through any agent that supports local models. Code60 does not run local language models directly and connects to coding-agent harnesses through ACP.

- **Through a harness:** A user can run local models when an ACP harness, such as **OpenCode**, points to a local model server. Code60's **Model** picker shows the models that active harness reports.
- **External setup:** Code60's in-app setup flows cover official cloud sign-ins only. Configuring a harness to call a local model server happens outside Code60 in that harness's own configuration.
- **Local embeddings:** Separately from coding agents, Code60 runs its own embedding model offline on the CPU without a graphics card or external service.

### Does Code60 use my Agent Provider's existing repository skills?

Yes in the worker layer and **Scheduled Jobs**, where each **Agent Provider** discovers skills from the repository working directory.

- **Worker layer and Scheduled Jobs:** Code60 starts project workers and **Scheduled Jobs** inside the repository's Git worktree (or direct target folder). Each **Agent Provider** discovers repository skills and instruction files there according to its own rules.
- **Orchestration layer:** In Code60's Two-Layer Architecture, **Relay**, **Custom Assistants**, and project orchestrators run in private Code60 workspace folders outside the Git checkout. Provider harnesses generally do not auto-discover repository skills for the orchestrator.

### Does Code60 use my Agent Provider's existing user-level skills?

Yes, through each **Agent Provider**, with one exception for **Code60 Agent**. Code60 does not read provider skill files directly.

- **Host environment:** Code60 launches **Agent Providers** with the backend user's normal home directory (`HOME`). Both orchestrators and workers receive whatever user-level skills and configuration that provider normally loads from the user's home directory.
- **Code60 Agent exception:** **Code60 Agent** skips the shared `~/.agents/skills` folder, which several coding tools use for user skills. It still loads skills from pi's own agent folder and from a project the user trusts.
- **Containers and custom paths:** The optional Linux development container gives each worktree its own private provider home volume separate from the host home directory. **Scheduled Jobs** use the same provider environment as interactive sessions.

### Can a user switch Agent Providers mid-chat?

Yes, in **Relay**, **Custom Assistants**, and project chats when two or more providers stay active under **Settings → Providers**. Worker chats keep their original provider.

- **How to switch:** Click the provider logo in the chat composer between turns and pick another active provider from the menu.
- **Continuity and safety:** Code60 starts and checks the new provider first, transfers active workers, and posts an inline handoff notice in the transcript. On the next turn, Code60 sends a summary of up to 12,000 characters that keeps the newest turns. The global primary provider stays the same.

### Can I change the primary provider while agents work?

Yes. Open **Settings → Providers** and choose **Set as Primary** for a provider that passed verification. You can also move that provider to the top of the list.

New chats use the new default. Work in progress continues with its current provider.

### What happens when a provider cannot start a session?

**Settings → Providers** keeps an active provider list in priority order, with the primary provider first. Users can reorder that list at any time.

When a session cannot start, Code60 tries the next active provider in that order and posts a switch notice in the chat. Code60 never switches mid-session and never switches back on its own.

### What happens when a provider reaches its usage limit?

The chat says the provider has hit a usage limit, and when to try again if Codex gives a time. Providers usually refuse the first message rather than the session start, so Code60 does not switch by itself. Wait for the reset or pick another provider in the composer.

### Can another provider prepare a conversation summary?

Yes. Code60 tries the next provider in priority order if the first cannot start, requires sign-in or reports a usage limit. Each provider gets one attempt per page.

For each page, Code60 allows two minutes without output and five minutes in total. If a page times out, Code60 retries with smaller parts when possible.

This applies to context handoffs and memory updates. The chat keeps its provider and the primary setting stays the same.
