# Two-way Slack chat implementation plan

Let a person use Code60 from Slack when they are away from the computer that runs
it: talk to Relay and project chats, start and stop work, and answer approvals.

The decision lives in `KB-ARCH-012`
[ADR: Two-way Slack chat channel](../knowledge/architecture/decisions/slack-chat-channel.md).
This plan sequences the work.

No phase is authorized for implementation by this document. Each phase is its own
pull request or short series, and each must pass `npm run check:pr`.

## Agreed decisions (2026-12-03)

- Chat is two-way.
- Slack is the only platform in the first release.
- A linked Slack user has full control, including permission approvals and plan
  acceptance.

## Proposed decisions (to confirm before Phase 1)

- Transport is Slack Socket Mode only. Code60 opens no inbound listener, tunnel or
  relay, so `SEC-1.1.1` and `SEC-1.4.3` stay unchanged.
- One workspace and at most one linked Slack user per installation.
- Only the direct message between the linked user and the bot is accepted.
- Slack takes the single-controller lease explicitly (`SEC-1.2.2`), with a
  **Take control** button.
- A link expires after 30 days with no Slack activity, and the operator links again.
- No step-up confirmation for approvals in the first release. This follows the
  owner's choice of full control; it can be added later per request kind.
- Files, attachments and unfurls sent from Slack are ignored.

## Phase 0: spike (not merged)

Goal: choose the library with evidence.

- Run `chat` and `@chat-adapter/slack` in Socket Mode in a long-running Node 24 ESM
  process. Confirm that no inbound HTTP route is needed and that no external state
  store (Redis) is needed.
- Confirm streaming by post-then-edit, Block Kit buttons, and interaction payloads
  over the socket.
- Record licenses, install size, transitive dependencies and release cadence.
- Confirm the Slack app manifest: app-level token with `connections:write`; bot
  scopes `chat:write`, `im:history`, `im:read` and `im:write`; event `message.im`;
  interactivity on. Request no other scope.
- Outcome: Chat SDK, or `@slack/socket-mode` with `@slack/web-api`, behind the
  `ChatChannel` port. Record the result in `KB-ARCH-012`.

## Phase 1: channel foundation and linking

- New module `src/channels` with the `ChatChannel` port, the Slack adapter and an
  in-memory fake. Update `test/boundaries.test.ts`, the Structurizr model,
  `KB-ARCH-002`, `KB-ARCH-003` and `ARCHITECTURE.md` (`CON-3.1.2`).
- A fake Socket Mode server under `test/support/` for hermetic tests.
- Token storage in the credential store at fixed services, write-only from the
  browser, following the GitHub pattern (`SEC-4.5.1`, `SEC-4.5.2`).
- **Integrations → Slack** page: download the app manifest, set or remove tokens,
  turn the channel on or off, show connection state, show a link code, and unlink.
  Follow `KB-GOV-003`.
- Linking: a single-use 60-second code, entered in the bot direct message.
- In this phase the bot only confirms the link and reports status.
- Add `SEC-4.6.1` to `SEC-4.6.9` (below) with their tests.

## Phase 2: conversations

- A top-level direct message goes to Relay. A command picks a project chat.
- Each Slack thread maps to one Code60 chat. The map is kept in a private file.
- Replies stream by post-then-edit, bounded in length and rate.
- **Stop** in Slack stops the current turn.
- Slack-originated messages show "via Slack" in the Code60 conversation.
- Control takeover from Slack, and `control-lost` handling in both directions.
- Add `SEC-4.6.10` to `SEC-4.6.12` with their tests.

## Phase 3: approvals and plan acceptance

- ACP permission requests and plan acceptance appear as Block Kit buttons
  (**Allow once**, **Deny**, **Accept plan**).
- Each button carries an opaque single-use decision ID bound to the request, the
  linked user and the link generation.
- A decision made on any surface updates every copy, and stale buttons reply with a
  fixed message.
- Add `SEC-4.6.13` to `SEC-4.6.15` with their tests.

## Phase 4: notifications and hardening

- Send alerts from `src/application/alerts.ts` to the direct message, with the
  same severity filter as the UI.
- Rate limits for incoming events and outgoing messages.
- Link expiry after 30 days without activity.
- `COMPATIBILITY.md` and `src/contracts/compatibility.ts` Slack row with exact pins.
- Capabilities in `src/contracts/knowledge.ts`, then
  `npm run generate:capabilities` and `npm run kb:check`.
- User documentation and a recovery runbook (token rotation, unlink, lost device).

## Draft `SEC-4.6` stipulations

These land in `SECURITY.md` with their tests, in the phase named above. Wording can
change in review.

1. The Slack channel MUST default to off, and only the controlling localhost page
   MAY turn it on, change its policy, show a link code, or unlink.
2. The backend MUST reach Slack only by outbound Socket Mode and HTTPS to fixed
   Slack origins, and MUST NOT open a listener, tunnel or relay for Slack.
3. Slack tokens MUST be stored only in the operating-system credential store at
   fixed services, MUST be write-only from the browser, and MUST NOT be passed to
   any agent, provider, terminal, helper, Git command or MCP connector.
4. No gateway response, snapshot, diagnostic, transcript or Slack message MAY carry
   a Slack token, a link code or a pairing code.
5. Link codes MUST be single-use, MUST expire after 60 seconds, MUST be bound to one
   link activation, and MUST be invalidated on disable or backend restart.
6. The channel MUST link at most one Slack user and MUST bind the workspace team ID.
7. The backend MUST discard every event whose team ID or user ID does not match the
   link, every event from a bot, app or external user, every edited or deleted
   message, and every event outside the direct message with the bot.
8. Unlink, disable, token removal or link expiry MUST end Slack control at once and
   MUST invalidate all outstanding decision IDs.
9. Slack-originated requests MUST pass the same operation map, scope and ownership
   checks as browser requests (`SEC-1.2.1`, `SEC-1.3.3`).
10. Slack-originated mutations MUST hold the single-controller lease, and takeover
    from Slack MUST be explicit (`SEC-1.2.2`, `SEC-1.2.3`).
11. Text sent to Slack MUST be bounded and MUST escape Slack markup, mentions and
    links.
12. The backend MUST ignore files, attachments and unfurls sent from Slack.
13. Each approval button MUST carry an opaque single-use decision ID bound to the
    request, the linked user and the link generation, and the backend MUST refuse a
    reused, stale or foreign ID with a fixed message.
14. Approvals from Slack MUST use once-only options (`SEC-2.2.1`, `SEC-2.2.2`).
15. A pending request MUST still need an explicit decision after a Slack
    disconnect, and a decision MUST NOT be applied twice when two surfaces answer.

Scope text for the new section: a linked Slack account has full Code60 authority,
which includes running code as the local user through agents. A compromised Slack
account, session or token is therefore a compromise of this computer.

## Open questions

- Should high-risk approval kinds (for example, `execute` outside the worktree)
  stay local-only, even with full control?
- Should the bot post a short "Code60 stopped" message when the backend shuts down
  normally?
- Should a second linked user ever be allowed, for example a second device that
  uses another Slack account?
