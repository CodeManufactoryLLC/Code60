---
id: KB-SUB-021
title: Transcript, Status and Copy
domain: subsystems
kind: subsystem
status: active
summary: Turn summaries, worker prompts, live activity, recovery messages, timestamps, copying and archive outcomes.
updated: 2026-12-28
code_refs:
  - src/renderer/chat-transcript.tsx
  - src/renderer/chat-timeline.ts
  - src/renderer/chat-status-row.tsx
  - src/renderer/message-controls.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - chat
---

# Transcript, Status and Copy

## Transcript

Follow [`UX-2.1.1`, `UX-2.1.2`, `UX-2.1.3` and
`UX-2.1.4`](../../../governance/ui-ux-standards.md#21-transcript-layout-and-scroll-behavior) for
ordering and notices, [`UX-2.1.5` and
`UX-2.1.6`](../../../governance/ui-ux-standards.md#21-transcript-layout-and-scroll-behavior) for
motion and following the bottom, and [`UX-2.1.7` and
`UX-2.1.8`](../../../governance/ui-ux-standards.md#21-transcript-layout-and-scroll-behavior) for
shared rows and prompt replacement.

Fill the workspace between navigation and inspector from behind the title to the viewport bottom.
Show “Give Code60 a task.” in the empty conversation. Preserve preformatted, escaped prompts.
Follow the [safe rendering rules](../../../../src/renderer/AGENTS.md#browser-and-data-boundaries)
for agent Markdown, including code and tables. Keep automatic prompts and agent code blocks
square. Reset first and last child margins after general Markdown block spacing so paragraphs,
code and tables cannot add space at either end of a reply.
Present project readiness notices with the session notices below the chat header. Keep automatic
updates, tool activity and errors outside message bubbles. Keep errors outside collapsed activity.
Preserve attribution, streaming, per-turn expansion and reading position. Expand steps fully
without nested scrolling and support keyboard toggle and Escape. Label the summary by step count
while live and completed timing afterward.

Share message presentation and exact-source draft mechanics. Keep orchestrator and worker
action/recovery lifecycles separate.

Display automatic worker prompts as labelled activity, never as user messages. Omit the
paused-updates banner and Resume updates control in Chat. Sending a message resumes delivery.
Label orchestrator-owned worker chats by ownership and show the current shared approval policy.
MCP contract descriptions must distinguish read-only tools from tools that change worker state.

Worker headers place status as a subtitle beneath the agent name. Scale worker heading icons to
1em of the associated text. Composer harness logos retain their dedicated size.

## Saved chats and recovery

Saved chats remain stopped until Send. Omit New session, Continue task and the saved-chat-stopped
warning from Chat. Preserve database connection, Cancel, Relay Retry connection, connection errors
and current history-saving warnings.

Do not show the synthetic “the owning process (PID …) is gone” interruption reason as a chat
warning. Preserve recorded history, recovery checks and real provider, process, storage and
transcript-read errors in both chat interfaces.

## Live status and timing

Use shared dispatch-to-completion timing with outcomes. Preserve historical gaps in snapshots
without a chat warning. Warn on current history-saving failures. Put activity and its local timer
together without a duplicate Working for line. Keep completed Worked for timing on the step
summary. Hide idle activity. Align the normal-weight state label with reply text in a fixed area,
with a semantic icon in the left gutter and the timer after the ellipsis. Label
`waiting_for_workers` Monitoring subagents. Keep activity and connection icons static across
Relay, project, worker and assistant chats. Never use activity GIFs. Only the working indicator
can move. Use the spotlight on the active label. Never put a striped loader in the composer or
sidebar. Keep one polite live region for changes in words. No tick announcements, scroll or
focus changes.

## Message controls

Use accessible icon-only Carbon Copy for both chat interfaces. Copy exact source at activation,
await clipboard success and then show “Copied.” through the shared success toast. Keep inline
failure and Retry Copy out of flow so success, failure or toast dismissal never moves the icon.

Show relative age before Copy, measured from the prompt or first response chunk, never replay
time. Keep agent age at natural width aligned with the byline and human age right-aligned in
reserved space. Leave 8px to the button and 4px glyph padding around the 16px icon, with a 24px
hit target. Keep controls outside message text. Reveal on message or controls hover and keyboard
focus without fading or shifting layout. Use immediate glyph-only pressed feedback. Stop local
clocks in hidden chats and documents. Retain 24px minimum timing disclosure targets and let line
height grow with saved text.

## Archive

After successfully archiving the currently displayed chat, show “Chat archived.” through the
shared success toast. For the last unarchived project chat, open its project home with New
Session. Otherwise select Relay. Never create a replacement on archive. Archiving other chats
leaves the current page and conversation unchanged. Failures retain inline feedback.
