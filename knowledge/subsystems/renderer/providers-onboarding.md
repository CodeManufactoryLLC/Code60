---
id: KB-SUB-016
title: Provider Setup and Sign-in
domain: subsystems
kind: subsystem
status: active
summary: Splash entry gates, provider detection, explicit sign-in, retry and human-only primary and disconnect operations.
updated: 2026-12-28
code_refs:
  - src/renderer/agent-setup.tsx
  - src/renderer/splash.tsx
  - src/renderer/agent-setup-lifecycle.test.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - providers-onboarding
---

# Provider Setup and Sign-in

## Entry and appearance

Keep the start screen a full-page landmark. Place a skip link before shell controls targeting the
active retained page. Provider setup owns its backdrop and focus. Require completed backend setup
before entry, including reloads and existing installations. Dismissing unverified setup leaves
entry blocked. Render the recoverable setup session and commit automatically through
`finishAgentSetup` after verification. Membership records configuration independently of live
connection state.

Share the saved Light, Dark or System appearance. Keep the upper-right Light/Dark group above
content, following System changes until explicit selection and saving that selection. Use solid
light or dark surfaces with contrasting text, fully opaque labels, transparent resting fills and
system colors for forced-color focus and branding. Never offer a background selector or access
`code60.splashBackground`.

Center the wordmark and keep the action below it, avoiding overlap with notices and retaining
short-window scrolling. After setup, show one Start button. Start and Escape enter without opening
or switching a project. Open projects after entry. Focus Start with a configured database,
otherwise retain database connection focus. Preserve setup and database gates, errors and theme
controls. Only in-flight operations disable Start. Active runs continue.

## Add Provider

Providers exposes the shared setup wizard through Add Provider. Present bundled logos and
alphabetical Antigravity, Claude, Codex, Copilot, Droid, Kiro and OpenCode choices as agent cards
that immediately start detection and connection on click or Enter/Space, never radio inputs or a
separate Continue step. Use compact wizard typography (16px headings, 13px body and controls),
independent of larger page-title settings. Keep arrow/Home/End focus navigation and Enter/Space
selection. Select primary first, detect, connect and save automatically through the existing
finish action, without further confirmation or review steps. Keep the result open with Close and
optional Add another agent. Failures offer Close and Retry, including save retry without another
probe. Each addition starts a new add transaction so dismissal cannot undo earlier successes. Show
only Detected and Connected as agent statuses. Use separate progress and error messages with
retry/cancel controls. Preserve native keyboard navigation, live progress announcements, shared
text-role and theme tokens, and reduced-motion support. Persist no verification in renderer
storage.

## Sign-in

Use the existing setup dialog for every catalog harness. Only the controlling dialog receives
temporary codes and official HTTPS sign-in URLs. When the person follows the backend-supplied
verification link, the dialog opens it directly without `openWebLink`. Use `target="_blank"` and
`rel="noopener noreferrer"` for opener isolation. Never add sensitive data to the URL or forward
it through another link. Keep secrets, codes and sign-in URLs out of browser storage and shared
snapshots. Never include authentication details, credentials or sign-in codes in links or logs.

Offer explicit human installation and browser sign-in for supported harnesses, with optional
provider-owned device codes or authorization-code paste-back. The built-in Code60 Agent uses a
write-only key instead.
Render only typed, fixed login steps, never raw terminal output. Request owner-bound progress once
per second while open through the polling mechanism. Clear challenge and input on step or owner change. Apply
the [browser and data boundaries](../../../src/renderer/AGENTS.md#browser-and-data-boundaries).
Show Connected only after a fresh ACP probe and automatic membership save. Reuse HTTP-safe
clipboard handling, keyboard controls, cancellation and save retry.

## Human-only changes

Follow the [provider access and confirmation rules](../../reference/capabilities/providers-and-access.md#providers).
Providers replaces Agents settings. Preserve v1 verified membership, model defaults, histories and
external logins. Setting the primary, reordering providers and disconnecting are strictly
human-only bridge actions. The backend blocks all three during provider setup or an overlapping
provider write.

Changing the primary by menu or reordering sets the default for new work. Running turns and
project chats keep their sessions. Disconnecting the only provider requires idle agents.
Active work blocks disconnecting a non-primary provider
only when that work uses that provider. Replace the primary before disconnecting it unless it
is the only connected provider. Disconnecting the last provider clears setup and returns to
first-run setup without touching credentials. Publish backend blocking reasons and keep the
sidebar, gallery, details and actions aligned.

## Approval policy

Show the shared Code60 auto-approval toggle beside the harness mode dropdown in orchestration
chats and their workers. Keep it available during a turn. Manual runs retain their own approval
policy.
