---
id: KB-ARCH-018
title: "ADR: Cross-Harness Code Mode"
domain: architecture
kind: adr
status: draft
summary: Code60 offers one Code Mode to every harness as an MCP server whose scripts run in a fresh QuickJS WebAssembly sandbox in the backend, approved as a whole.
updated: 2026-12-09
code_refs:
  - src/core/kernel/session-resources.ts
  - src/gateway/mcp-broker.ts
  - src/agents/mcp-adapter.ts
  - src/commuter/mcp.ts
  - src/commuter/agent.ts
  - src/contracts/prompts.ts
  - ad-hoc-plans/code-mode-plan.md
  - ad-hoc-plans/code-mode-phase-0-findings.md
related:
  - KB-ARCH-008
  - KB-ARCH-009
  - KB-ARCH-013
tags:
  - adr
  - mcp
  - code-mode
  - sandbox
  - security
---

# ADR: Cross-Harness Code Mode

Status: draft, 2026-12-09. Sections 2.1 to 2.4 record decisions the project owner made on 2026-12-08. Sections 2.5 to 2.9 come from phase 0 and await the owner's acceptance. The work is sequenced in [code-mode-plan.md](../../../ad-hoc-plans/code-mode-plan.md); the evidence is in [code-mode-phase-0-findings.md](../../../ad-hoc-plans/code-mode-phase-0-findings.md).

## 1. Context and motivation

Code Mode lets a model call tools by writing a short script instead of one tool call per step. It keeps tool schemas and intermediate results out of the model's context.

Harnesses differ today. OpenCode wraps MCP tools in its own Code Mode. The built-in Code60 Agent can load pi's. Claude Code, Codex, GitHub Copilot CLI and the others call MCP tools directly. The operating contract carries an OpenCode-only clause to cover the difference, and every session loads every connector's full tool list.

All harnesses share one thing: they accept MCP servers over ACP. Code60 already gives each session its own tools that way, through a session resource factory, a capability broker and a fixed stdio adapter.

## 2. Decision

### 2.1 One MCP server, two tools

A session with Code Mode on receives one Code60 server, `code60_code`, in place of its connector servers. The server has a tool that finds tool signatures and a tool that runs a script. `execute` ships in the first release; there is no search-only stage.

### 2.2 On by default, for chats and workers

Code Mode is on by default, with a per-provider `off` override. Chats and workers both receive it. Scheduler and helper sessions, which receive no connectors, receive no Code Mode.

### 2.3 Approval covers the script

A script passes through ACP permission handling as one request that shows the whole script. Its inner tool calls are not checked one by one. A script still reaches only connectors that are enabled, approved and connected for that session.

### 2.4 Fresh sandbox; state-changing tools stay direct

Every script runs in a new sandbox that is destroyed when it returns. Code60 tools that change Code60 state (worker dispatch, command creation, Git setup) are never offered to scripts.

### 2.5 Delivery on the existing path

`code60_code` is one more server exposed through `SessionResourceFactory`, the broker and the adapter. `src/gateway` and `src/agents` do not change. Per-session capability, lease-based revocation, turn binding and size caps apply unchanged.

### 2.6 Sandbox: `pi-codemode` behind a Code60 port

Scripts run in QuickJS compiled to WebAssembly, one worker thread and one VM per call, in the backend process. The sandbox is `@earendil-works/pi-codemode`, which already ships with the built-in agent, used through a Code60-owned port in `src/application`. Code60 adds what the library lacks: a memory limit, a call budget, and a deadline taken from the turn.

The script has no filesystem, network, process, module or timer access. Its only capability is the tool bridge. `node:vm` was rejected because it is not a security boundary; `isolated-vm` because it is a native addon per platform.

### 2.7 Names

The tools are `code60_search_tools` and `code60_execute`. A script calls a tool as `tools.<server>__<tool>(args)`. The names follow Code60's other tools and avoid OpenCode's reserved tool name `execute`.

### 2.8 Harnesses with their own Code Mode

- **Built-in agent:** no change. Servers passed over ACP are already declared direct there. If a smoke test shows pi's own script tool beside Code60's, Code60 stops registering pi's extension while Code Mode is on.
- **OpenCode:** it always wraps servers passed over ACP, so Code60's tools would be nested inside its own. Proposed: Code60 Code Mode is off for OpenCode in the first release, because OpenCode's own Code Mode serves the same connectors. An injected `execute` deny, which makes tools direct, is tested in plan phase 2. The claim comes from reading the 2.4.2 binary, docs and release notes, not from a live run; a live OpenCode test must pass before per-provider enablement in plan phase 4. This is an exception to 2.2 and needs the owner's decision.

### 2.9 Security conditions

The review found 2.3 compatible with `SEC-*` under these conditions, drafted as `SEC-4.6.1` to `SEC-4.6.7` in the findings:

1. A script is offered only tools its session would receive directly; every Code60 tool is direct-only unless it opts in.
2. Ending, cancelling or timing out the owning turn, or revoking the capability, ends the script and its in-flight calls.
3. Code60 never re-runs a script, and returns the ordered call log even after a failure.
4. In a manual run, a script always needs a prompt, whatever kind the provider reports.
5. Limits apply to run time, memory, call count and returned size.
6. Scripts and results are stored only in the run transcript, never in diagnostic logs.
7. No credential, path or endpoint is passed into the sandbox.

The stipulations enter [SECURITY.md](../../../SECURITY.md) with tests in the pull request that first exposes connectors to scripts (`CON-4.1.3`).

## 3. Tradeoffs

### 3.1 Pros

- One behavior and one prompt text across harnesses, with no harness-specific code.
- Two small tools in context in place of every connector's schemas.
- Code60 runs the inner calls, so attribution and the call log are exact.
- No new package enters the dependency tree, and no native build.
- A fresh sandbox costs about 19 ms.

### 3.2 Cons

- With auto-approve off, one decision now covers a chain of connector calls that were separate decisions before.
- Auto-approval is on by default for chats and workers (`SEC-2.1.4`), so by default no person reads a script.
- A worker thread is not a process boundary; isolation rests on WebAssembly and the absence of imports. A child process is possible behind the same port.
- Code60 depends on a library versioned with the built-in agent. The port and a tested 100-line fallback on `quickjs-wasi` limit that risk.
- Weaker models may write worse scripts than tool calls. The per-provider override is the remedy.
- OpenCode differs from the other harnesses until the deny route is proven.

## 4. Verification and code boundaries

- Phase 1 tests, hermetic and with fake tools: success, tool error, script error, CPU loop, unanswered tool, memory limit, recursion, call budget, cancellation, truncation, and no state shared between two calls.
- A test asserts the tool catalog per session role, including that state-changing Code60 tools are absent from scripts and from search results.
- A test asserts that ending the owning turn aborts a running script and its inner calls.
- `test/boundaries.test.ts` keeps the sandbox port in `src/application`; `src/gateway` and `src/agents` gain no Code Mode code.
- Model-facing text (tool descriptions, declarations, the contract clause) is catalogued with evals under `EVAL-*`.
- A per-harness smoke matrix, chat and worker, is recorded in [COMPATIBILITY.md](../../../COMPATIBILITY.md).
