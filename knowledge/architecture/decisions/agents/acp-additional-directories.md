---
id: KB-ARCH-020
title: "ADR: ACP additionalDirectories Not Adopted"
domain: architecture
kind: adr
status: active
rule_prefix: XDIR
summary: Code60 does not pass ACP additionalDirectories to agents today; this record lists the run types considered and the contract any later adoption follows.
updated: 2026-12-14
code_refs:
  - src/agents/acp-client.ts
  - src/agents/index.ts
  - src/agents/acp-client.test.ts
  - SECURITY.md
related:
  - KB-ARCH-013
  - KB-ARCH-017
tags:
  - adr
  - acp
  - agents
  - isolation
  - security
---

# ADR: ACP additionalDirectories Not Adopted

Status: active, decided 2026-12-14. Nothing is implemented; section 3 is a contract for a later adoption, not live code.

## 1. Context and motivation

The ACP schema in `@agentclientprotocol/sdk` (v1 stable) lets a client pass `additionalDirectories` (extra filesystem roots beyond the working folder) on `session/new`, `session/load` and `session/resume`. An agent advertises support with `sessionCapabilities.additionalDirectories` in its `initialize` answer. No SDK upgrade is needed to use it.

Code60 runs are single-worktree by design: each run gets one working folder and every isolation, checkpoint, merge and Undo rule is built around that folder. The question is whether any run type needs a second root.

## 2. Decision

### 2.1 Run types considered

| Run type | Roots today | Needs a second root? |
| --- | --- | --- |
| Worker runs | One worktree each | No |
| Workflow agent runs | One worktree per lane | No |
| Spec and orchestration chats | Read-only, private shell folder | No |
| One-shot kernel calls | One empty helper folder (`KB-ARCH-014`) | No |
| Multi-repository projects | Not a Code60 project type | Not today |
| Shared knowledge folders | The knowledge base lives inside the worktree | No |

### 2.2 Not adopted now

Code60 does not send `additionalDirectories` on any session request. Reasons:

- No run type has a configured second root today.
- The knowledge base is already inside the worktree, so agents see it without an extra root.
- Workers auto-approve their own tool calls (`SEC-2.1.4`), so any extra root would be writable outside worktree isolation.
- Merges, checkpoints and Undo cover only the worktree, so edits in an extra root would bypass all three.

### 2.3 Revisit trigger

Revisit this decision when a run type needs access to a second repository or a shared folder. At that point the change names the run type and the setting that supplies its roots, and section 3 becomes live code with its tests.

## 3. Adoption contract

The rules below bind any future adoption. Until a run type opts in they describe intent only.

### 3.1 Sending extra roots

- `XDIR-3.1.1` The ACP client MUST include `additionalDirectories` in `session/new`, `session/load` and `session/resume` only when the agent advertised `sessionCapabilities.additionalDirectories` and the filtered list from section 3.3 is non-empty.
- `XDIR-3.1.2` In every other case the ACP client MUST omit the `additionalDirectories` field entirely and send the request otherwise unchanged.
- `XDIR-3.1.3` The option SHOULD be `OpenSessionOptions.additionalDirectories?: readonly string[]`, inherited by `RestoreSessionOptions`.

### 3.2 Same roots on restore

- `XDIR-3.2.1` The run record MUST store the setting key that produced a session's extra roots, not the resolved paths.
- `XDIR-3.2.2` When a session is restored, Code60 MUST resolve the same setting key again for the current run and pass the result through the filter in section 3.3.

### 3.3 Allowed roots

- `XDIR-3.3.1` A pure function `allowedExtraRoots(candidates, { worktree, projectFolder, dataFolder, otherWorktrees })` in `src/agents/` MUST decide which roots are passed.
- `XDIR-3.3.2` The filter MUST keep a root only if it is an absolute path that exists as a directory after `realpath`.
- `XDIR-3.3.3` The filter MUST reject a root that is equal to, inside, or a parent of the run's own worktree.
- `XDIR-3.3.4` The filter MUST reject a root that is equal to, inside, or a parent of the main project folder of a worktree run.
- `XDIR-3.3.5` The filter MUST reject a root that is equal to, inside, or a parent of Code60's data folder.
- `XDIR-3.3.6` The filter MUST reject a root that is equal to, inside, or a parent of any other run's worktree.
- `XDIR-3.3.7` Roots that pass the filter MUST still satisfy the existing worktree isolation and `SEC-*` rules in `SECURITY.md`.

### 3.4 Rejected roots

- `XDIR-3.4.1` A rejected root MUST be left out of the request without failing the session.
- `XDIR-3.4.2` Each rejection MUST record one diagnostic naming the setting key and a reason code: `not-absolute`, `missing` or `not-allowed`.
- `XDIR-3.4.3` A diagnostic MUST NOT contain the contents of the folder.

### 3.5 Tests

- `XDIR-3.5.1` Unit tests for `allowedExtraRoots` MUST cover each reason code and each rejected location in section 3.3.
- `XDIR-3.5.2` `fakeAgent` cases in `src/agents/acp-client.test.ts` MUST show that allowed roots reach an agent that advertises support on new, load and resume.
- `XDIR-3.5.3` `fakeAgent` cases MUST show that an agent without the capability receives no `additionalDirectories` field.
- `XDIR-3.5.4` `fakeAgent` cases MUST show that a rejected root is never sent.

## 4. Tradeoffs

### 4.1 Pros

- Worktree isolation, checkpoints, merges and Undo keep covering everything an agent can change.
- No new setting, record field or filter code to maintain while nothing uses it.
- The contract in section 3 is fixed now, so a later adoption does not reopen the security questions.

### 4.2 Cons

- A user who wants an agent to see a second repository or a shared folder has no supported way to do it.
- Agents that support extra roots get no benefit from that support in Code60.

## 5. Verification and code boundaries

- Today: `src/agents/acp-client.ts` sends no `additionalDirectories` field on any session request.
- On adoption: the tests in section 3.5, and a `SECURITY.md` amendment landing with them (`CON-4.1.3`).
