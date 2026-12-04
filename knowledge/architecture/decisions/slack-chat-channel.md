---
id: KB-ARCH-012
title: "ADR: Two-Way Slack Chat Channel"
domain: architecture
kind: adr
status: draft
summary: Code60 adds a two-way Slack channel over outbound Socket Mode that gives one linked Slack user full control, approvals included, in a direct message.
updated: 2026-12-03
code_refs:
  - SECURITY.md
  - COMPATIBILITY.md
  - src/gateway
  - src/application/alerts.ts
  - test/boundaries.test.ts
  - ad-hoc-plans/slack-chat-plan.md
related:
  - KB-ARCH-002
  - KB-ARCH-003
  - KB-ARCH-008
  - KB-ARCH-009
tags:
  - adr
  - slack
  - chat
  - integration
  - security
---

# ADR: Two-Way Slack Chat Channel

Status: draft, proposed 2026-12-03. Not implemented. The work is sequenced in [slack-chat-plan.md](../../../ad-hoc-plans/slack-chat-plan.md).

## 1. Context and motivation

People want to use Code60 when they are away from the computer that runs it: talk to Relay and project chats, start and stop work, and answer approvals.

Constraints:

- The backend binds only to `127.0.0.1` (`SEC-1.1.1`) and MUST NOT bind public addresses (`SEC-1.4.3`). Code60 cannot receive webhooks.
- The backend runs only while its own process or the desktop shell runs (`SEC-1.2.7`).
- Agents are not sandboxed (`SEC-1.3`). Whoever controls Code60 can run code as the local user.

The project owner decided on 2026-12-03 that:

- chat is two-way
- Slack is the only platform in the first release
- a linked Slack user has full control, approvals included

## 2. Decision

### 2.1 Transport

- Slack Socket Mode only: one outbound WebSocket to Slack and HTTPS calls to the Slack Web API. No inbound listener, tunnel or hosted relay.
- One Slack workspace per installation. The operator creates their own Slack app from a manifest that Code60 supplies; Socket Mode does not support multi-workspace OAuth.
- The connection exists only while the backend runs and the channel is on.

### 2.2 Library

- Vercel Chat SDK (`chat`, `@chat-adapter/slack`) in Socket Mode, pinned to exact versions.
- The SDK is in public beta, so Code60 hides it behind its own `ChatChannel` port. If the Phase 0 spike shows that Socket Mode needs an inbound HTTP route or an external state store, the adapter uses `@slack/socket-mode` and `@slack/web-api` directly behind the same port.
- No Redis or other external store. Thread state lives in backend memory and private files.

### 2.3 Module placement

- New module `src/channels` (the 14th). Allowed dependencies: `contracts`, `platform`. It exclusively owns the chat and Slack packages.
- `gateway` composes the Slack adapter and injects it into `application`, as it does for MCP transports (`KB-ARCH-003`). `application` sees only the port.
- Slack is a third ingress, next to local and LAN. Its requests pass the same operation map and ownership checks as browser requests (`SEC-1.2.1`).

### 2.4 Identity and authority

Full control means that a Slack account can run code on this computer. Identity checks are therefore strict:

- Off by default. Only the controlling localhost page can turn it on, link or unlink, or change policy.
- At most one linked Slack user. The localhost page shows a single-use 60-second link code; the Slack user sends it to the bot in a direct message. This binds that user ID and the workspace (team) ID.
- Every event MUST match the bound team ID and the linked user ID. Code60 ignores bots, apps, Slack Connect (external) users, edits, and every conversation other than the direct message with the bot.
- Mutations from Slack follow the single-controller rule (`SEC-1.2.2`). Slack takes control explicitly with a button, and the browser gets `control-lost`.
- Approvals and plan acceptance are Block Kit buttons. Each button carries an opaque single-use decision ID bound to the request, the linked user and the link generation. Code60 answers with the once-only option (`SEC-2.2.1`) and updates every copy of the button when a decision is made on any surface.
- Unlink, disable or token removal ends Slack control at once and invalidates all outstanding buttons.
- Every action from Slack is marked "via Slack" in the Code60 conversation.

### 2.5 Data that leaves the computer

- Messages, summaries and approval text sent to Slack become Slack data under that workspace's retention.
- Code60 sends bounded text, escapes Slack mrkdwn, mentions and links, and never sends tokens, link or pairing codes, or credentials.
- Files, attachments and link unfurls from Slack are ignored in the first release.

### 2.6 Secrets

- The bot token (`xoxb-`) and app token (`xapp-`) are stored only in the operating-system credential store through `platform`, as for GitHub (`SEC-4.5.1`), and are write-only from the browser.
- No agent, provider, terminal, helper or MCP connector receives them.

## 3. Tradeoffs

### 3.1 Pros

- Works behind NAT and firewalls with no public endpoint, so `SEC-1.1.1` and `SEC-1.4.3` stay unchanged.
- One TypeScript runtime; no new language, service or deployment.
- The port lets a later release add Discord (Gateway) or Telegram (long polling) with the same core.

### 3.2 Cons

- A stolen Slack session or token gives full control of Code60 and so code execution as the local user. The controls above reduce this risk; they do not remove it.
- One workspace per installation, and each operator must create a Slack app.
- Code60 is unreachable while the computer sleeps or the backend is stopped, and Slack gives no offline reply.
- Chat SDK is in beta; upgrades can break the adapter.
- Microsoft Teams stays out of scope because it needs a public endpoint.

## 4. Verification and code boundaries

- `test/boundaries.test.ts` adds `channels`, its edges and its exclusive packages; `npm run c4:check` maps it to the C4 model (`CON-3.1.2`).
- A fake Socket Mode server drives hermetic tests (`TEST-1.5` to `TEST-1.7`); no test reaches Slack.
- Security tests cover: wrong team, unlinked user, bot or app sender, external user, message outside the direct message, replayed or stale decision ID, decision after unlink, mutation without takeover, and tokens absent from every response, snapshot and log.
- New `SEC-4.6` stipulations land with their tests in the same pull request as the code (`CON-4.1.3`). Draft text is in the plan.
- `COMPATIBILITY.md` and `src/contracts/compatibility.ts` get a Slack row with exact pins (`CON-7.1.*`).
