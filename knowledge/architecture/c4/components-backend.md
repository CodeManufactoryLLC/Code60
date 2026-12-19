---
id: KB-ARCH-003
title: "C4 Level 3: Backend Components and Module Boundaries"
domain: architecture
kind: subsystem
status: active
summary: Gateway internal components and the 16-module import dependency rules enforced by test/boundaries.test.ts.
updated: 2026-12-19
code_refs:
  - architecture/structurizr/model/components-gateway.dsl
  - test/boundaries.test.ts
  - scripts/check-mail-seam.mjs
related:
  - KB-ARCH-002
  - KB-ARCH-004
tags:
  - c4
  - architecture
  - components
  - boundaries
---

# C4 Level 3: Backend Components and Module Boundaries

Structurizr view: `code60-gateway-components` ([components-gateway.dsl](../../../architecture/structurizr/model/components-gateway.dsl)).

## 1. Enforced 16-Module Dependency Graph

[test/boundaries.test.ts](../../../test/boundaries.test.ts) statically enforces that every file under `src/` belongs to one of 16 modules, imports sibling modules exclusively through `../<module>/index.js`, imports `electron` only from `shell`, keeps `renderer`/`bridge`/`contracts` free of `node:*` imports, and allows only the edges below:

| Module (`src/<name>`) | Allowed internal dependencies | Exclusive package ownership |
| --- | --- | --- |
| `shell` | `platform` | `electron` |
| `gateway` | `application`, `automation`, `bridge`, `contracts`, `core`, `platform`, `agents`, `usage` | — |
| `application` | `core`, `bridge`, `platform`, `automation`, `search`, `usage`, `debugger` | — |
| `management` | `gateway`, `platform`, `core`, `contracts`, `usage` | — |
| `automation` | `core`, `contracts`, `platform`, `search` | — |
| `renderer` | `bridge`, `core` *(type-only)* | `react`, `react-dom`, `react-markdown`, `remark-gfm`, `@carbon/react`, `monaco-editor`, `@xterm/*` |
| `bridge` | `core` *(type-only)*, `search` *(type-only)*, `contracts` | — |
| `search` | `core`, `agents`, `contracts` | — |
| `usage` | `contracts`, `platform` | — |
| `debugger` | `contracts` | — |
| `core` | `agents`, `git`, `contracts`, `platform` | — |
| `agents` | `contracts`, `platform` | `@agentclientprotocol/sdk` (shared with `commuter`), `@modelcontextprotocol/sdk` |
| `commuter` | *(none)* | `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`; reached only as an ACP child process |
| `git` | `platform` | — |
| `contracts` | *(none)* | `zod` only (browser-safe) |
| `platform` | *(none)* | `@napi-rs/keyring` |

## 2. Key Architectural Invariants

- **Transport isolation:** `application` never imports `agents` directly; `gateway` composes upstream MCP transport connectors from `agents` and injects them into `application`.
- **Browser-safe contracts:** `contracts`, `bridge`, and `renderer` cannot import `node:*` built-ins; `renderer` and `bridge` may import `core` types only.
- **Slim core:** embedding and codebase search (`search`), usage accounting (`usage`) and the debugger (`debugger`) sit beside `core` and `core` never imports them.
- **Kernel isolation:** `src/core/kernel/` imports only `agents`, `git`, `contracts`, `platform` and other kernel files; the rest of `core` imports it only through `core/kernel/index.js`.
- **Plugin isolation:** first-party plugin hosts in `src/application/plugins/` import only `bridge`, `platform`, Node.js built-ins and their own files, and reach the application only through `PluginHostPorts`; the rest of `application` imports them only through `application/plugins/index.js`. Plugin views in `src/renderer/plugins/` import only `bridge`, type-only `core`, React, Carbon and `renderer/kit.ts`.
- **Zero Electron:** Importing `electron` or `electron-updater` anywhere in `src/` fails `test/boundaries.test.ts`.
- **C4 model parity:** `npm run c4:check` verifies every directory in `src/` maps 1:1 to a `src_module` property in `architecture/structurizr/model/`.
- **One mailbox for automatic messages:** the `Conversation Mailbox` component (`src/application/mail`, `src/application/mailbox*.ts`, `KB-ARCH-009`) is the only path by which Code60 sends a conversation text it generated itself. Route sources (project chats' coordinator, the Relay service, the Debugger supervisor, plans, reviews, the Factory line and conversation schedules) post with `postAutomatic(route, to, payload)` using a route in `MAIL_ROUTES`; the deliverer alone turns mail into a turn. `npm run check:mail-seam` fails on any other automatic send.
