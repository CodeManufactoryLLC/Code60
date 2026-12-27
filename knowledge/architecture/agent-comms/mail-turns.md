---
id: KB-ARCH-011
title: How a Mail Turn Is Chosen
domain: architecture
kind: reference
status: active
summary: In plain words, how the mailbox decides when a conversation gets its waiting mail and which messages go into that turn.
updated: 2026-12-22
code_refs:
  - src/application/mailbox.ts
  - src/application/mail/chat-mail.ts
  - src/application/mail/relay-mail.ts
  - src/application/host-chat-mail.ts
  - src/application/conversation-coordinator.ts
  - src/contracts/mail-routes.ts
related:
  - KB-ARCH-009
  - KB-ARCH-010
tags:
  - agents
  - mailbox
---

# How a Mail Turn Is Chosen

Steps 10 to 16 (and 26 to 28 for Relay) of the [Agent Comms Sequence](sequence.md) are the mailbox deciding what a conversation reads next. Nothing here interrupts an agent.

1. **Look.** The mailbox looks at one conversation whenever something could change what it may send: new mail arrives, that conversation's turn ends, a retry wait runs out, or Code60 starts.
2. **Wait for idle.** If the agent is mid-turn, or a person's message is queued for it, the mailbox stops and waits for the next look. Waiting costs no try.
3. **Choose.** The conversation itself chooses which waiting messages go into its next turn, by rank. A Work Owner takes review feedback before a message from Relay, and that message before worker results and schedule runs. Worker results, campaign events and other conversations' mail go to a Work Owner together. An agent message or reply always goes alone, one per turn. Relay takes briefs, its own review feedback, other conversations' mail, worker results and schedule runs before a message or a reply.
4. **Mark.** The chosen rows (at most 20) are marked as in this turn, so no other turn takes them.
5. **Send.** The rows become one automatic prompt. An agent message keeps its own text and is shown as sent by the agent that wrote it; mail carried again after a restart goes as a plain batch marked `(repeat)`. In a long chat this can first wait minutes for a context handoff. Only that chat waits: other chats still open, and Stop returns the mail to the mailbox.
6. **Close.** Only when that turn ends are the rows marked delivered. A failed turn returns them with one try counted; a turn a person cut short marks them delivered too, and the message that cut it short tells the agent so. Only a shutdown leaves them to be sent again after the start.
