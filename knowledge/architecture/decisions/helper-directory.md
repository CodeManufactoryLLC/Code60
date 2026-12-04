---
id: KB-ARCH-013
title: "ADR: One Shared Empty Folder for Background Helper Calls"
domain: architecture
kind: adr
status: active
summary: Background helper calls run in one empty private temporary folder per application run, so a provider's system prompt stays identical between calls and its prompt cache can match.
updated: 2026-12-03
code_refs:
  - src/application/helper-directory.ts
  - src/application/helper-directory.test.ts
  - src/application/controller.ts
  - src/application/memory-service.ts
  - src/commuter/shared-skills.ts
  - test/desktop.test.ts
related:
  - KB-REF-007
  - KB-REF-013
tags:
  - adr
  - helpers
  - prompt-caching
  - usage
---

# ADR: One Shared Empty Folder for Background Helper Calls

Status: active, accepted 2026-12-03. Implemented in `src/application/helper-directory.ts`.

## 1. Context and motivation

Code60 makes background helper calls to the selected provider: chat titles, search overviews, workflow drafts, episodic memory extraction and memory checkpoint generation. Each is a single turn with every permission denied.

Until this decision each call created its own temporary folder, ran in it, and deleted it afterwards.

Token tracking added to the prompt evals on 2026-12-03 showed what that cost on Code60 Agent with Claude Haiku 5.5 through OpenRouter:

- Each helper call used about 20,000 tokens, of which the prompt under test was a few hundred.
- About 18,900 of those tokens were written to the provider's prompt cache on every call, and about 1,190 (the tool definitions) were read from it.
- Nothing written was ever read back.

The cause is that a provider writes the working folder into its system prompt. Building Code60 Agent's prompt for two folders gave text that was identical except for the folder path on the last line. A prompt cache matches only on an exact prefix, so a new folder name per call made every call a miss, billed at the cache write rate, which is above the plain input rate.

A second finding from the same investigation is recorded here because it explains the size: 95% of that prompt was a list of skills loaded from the cross-tool `~/.agents/skills` folder. Code60 Agent no longer loads that folder (`src/commuter/shared-skills.ts`), which reduced the prompt on the measured machine from 48,358 characters to 2,519. This decision covers what remains.

## 2. Decision

### 2.1 One folder per application run

- Every helper call runs in the same folder, provided by one `HelperDirectory` owned by the controller and shared with the memory service.
- The folder is created on the first helper call and removed on shutdown.
- If something removes it while the application is open, the next call creates a new one.

### 2.2 Still temporary, private and randomly named

- The folder is `private` inside a directory made with `mkdtemp` under the system temporary directory.
- It is not a fixed path under the user's home or the Code60 state folder. Providers load instruction files (for example `AGENTS.md`) from the working folder's ancestors, so a folder under home would put the user's personal instructions into every helper prompt.
- It does not have a predictable name. On a system with a shared temporary directory, another user could prepare a predictable path in advance.

### 2.3 Emptied before every use

- `HelperDirectory.use` deletes anything found in the folder before returning it.
- Helpers are denied every tool, so nothing is expected there. Emptying keeps the earlier guarantee that no call can read what another call left behind.

### 2.4 Alternatives not chosen

| Alternative | Why not |
| --- | --- |
| Keep a fresh folder per call | The cache never matches; every call pays the write rate. |
| Turn prompt caching off for helpers | Removes the write premium but also the chance of a hit; needs a per-session switch through the vendored agent. |
| Leave the folder out of the helper's system prompt | Keeps full isolation and allows hits, but changes how the vendored agent builds its prompt, and does nothing for other providers. |
| A fixed folder under the state directory | Survives restarts, but has ancestors under the user's home (see 2.2). |

## 3. Tradeoffs

### 3.1 Pros

- A provider's system prompt is identical across helper calls in one application run, so its prompt cache can match when calls fall within the cache lifetime.
- The change is in Code60, so it applies to every provider, not only Code60 Agent.
- Providers that key their own session storage by working folder keep one entry per run instead of one per call.

### 3.2 Cons

- Two helper calls running at the same moment share a folder. With every tool denied, neither can read or write it, but the separation is now by permission, not by path.
- The cache is cold after each restart, because the folder name changes. Provider caches last minutes, so little is lost.
- A hit also needs the same provider and model, and calls close enough together. A single chat title in a quiet session still misses.
- The folder exists for the whole run instead of only during a call.

## 4. Verification and code boundaries

- `src/application/helper-directory.test.ts`: the same folder for every call, including concurrent ones; located directly under the temporary directory; emptied before each use; recreated after removal.
- `test/desktop.test.ts` and `test/agent-setup-controller.test.ts`: each helper kind runs in the shared folder; cancellation, provider change, project change and stop-all leave it empty; shutdown removes it.
- `test/commuter/shared-skills.test.ts`: skills under `~/.agents/skills` are not loaded.
- New helper call sites take their folder from `HelperDirectory.use` and do not create their own.
- Not yet verified: a live cache hit. The measurements in section 1 came from the eval runner, which uses its own folders, so the effect of this decision has not been measured against a provider.
