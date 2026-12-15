---
id: KB-REF-022
title: "Capabilities: Agent Timers"
domain: reference
kind: reference
status: active
summary: Generated capability spec for Agent Timers, which a project chat sets to wake itself later, once or on a repeating interval, such as to monitor a build or pull request.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - automation
  - timers
  - orchestration
  - reference
---

# Capabilities: Agent Timers

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Agent Timers

- ID: `agent-timers`
- Status: shipped
- Purpose: A project chat can set its own timers to come back to something later without being prompted: once after a delay, at an exact time, or on a repeating interval, such as to watch a build, a deploy or a pull request's checks. When a timer comes due Code60 sends the chat an automatic message, shown as activity in the chat, with the note the chat wrote for itself.
- Access: Project chat agents → code60_set_timer, code60_list_timers and code60_cancel_timer; project chat composer → a timer's Cancel
- Prerequisite: project
- Agent access: existing-tools
- Confirmation: No confirmation: a timer only sends the chat a message, and each turn it starts runs under the chat's usual permissions.
- Limits: Every orchestrator (Relay, Custom Assistants and project chats), never workers, workflows or scheduled jobs. At most 10 timers per chat; the first wake-up is 10 seconds to 7 days away, an interval is 1 minute to 7 days, and a repeating timer stops after at most 1,000 wake-ups or runs until the chat cancels it. A wake-up waits for the chat's next free turn, after queued messages and worker updates; while the person has stopped the chat it waits for their next message. A repeating timer that comes due again before its wake-up is delivered, or while the computer sleeps, is merged into one message, never queued. Timers live in backend memory: a chat restart keeps them, a rewind removes those set after the point it rewinds to, and they end when the backend stops. The chat's composer lists its timers, soonest first, with each one's note, next time and repeats, and a Cancel for each.
- Pages: none
- Settings sections: none
- Tools: `code60_set_timer`, `code60_list_timers`, `code60_cancel_timer`
