---
id: KB-ARCH-009
title: Conversation Mailboxes
domain: architecture
kind: reference
status: active
summary: The lasting mailbox each conversation has, how waiting mail is delivered between turns, retried and passed on, and how a chat's and Relay's own automatic mail is ordered.
updated: 2026-12-22
code_refs:
  - src/contracts/mailbox.ts
  - src/application/mailbox-store.ts
  - src/application/mailbox.ts
  - src/application/host-mailbox.ts
  - src/application/mailbox-chat-receiver.ts
  - src/application/mailbox-relay-receiver.ts
  - src/application/mail/relay-mail.ts
  - src/application/mail/chat-mail.ts
  - src/application/mail/held-mail.ts
  - src/application/agent-messages.ts
  - src/application/mailbox-worker-receiver.ts
  - src/contracts/mail-routes.ts
related:
  - KB-ARCH-008
  - KB-GOV-006
tags:
  - agents
  - mailbox
  - escalation
---

# Conversation Mailboxes

Every conversation has one lasting mailbox. A part of Code60 posts a message to it; the mailbox delivers the message at the conversation's next free turn and keeps it until a turn that carried it has ended. Every automatic message goes through it (`MAIL_ROUTES` in `src/contracts/mail-routes.ts`), and so do messages one agent sends another.

## 1. Addresses and messages

| Address | Conversation |
| --- | --- |
| `relay` | Relay |
| `assistant:<id>` | A Custom Assistant |
| `chat:<runId>` | A project chat, including a campaign's Work Owner |
| `worker:<runId>` | A worker |

`code60` sends mail but has no mailbox. `spec:<id>` and `workflow:<id>` are only read, in rows an earlier version saved, and take no new mail. A message (`src/contracts/mailbox.ts`) has a sender, a receiver, a kind (`request`, `question`, `notice` or `result`), a trust mark and a text. The code path that posts sets the trust mark; `data` text is shown to the receiver as untrusted data and is never an instruction. A sender key makes a post repeatable: the same sender and key give the first row back.

## 2. The store

`src/application/mailbox-store.ts` keeps all mailboxes in one SQLite file, `$XDG_STATE_HOME/code60/mailbox.sqlite`, stamped with `MAILBOX_STORE_FORMAT` and registered as `mailbox-store` in `src/contracts/versions.ts`. A file with a newer format is left unchanged: mail is off and one Inbox alert says so. One backend process writes the file.

A post is refused when its receiver has no mailbox here, its text is longer than 32,000 characters, or the mailbox already holds 500 undelivered messages or 4 MiB of text. Finished messages are kept 7 days, at most 1,000 per mailbox.

A worker result or stall notice the mailbox refuses for now (not started, off or full) is held, however many wait: `HeldMail` (`src/application/mail/held-mail.ts`) keeps it per receiver, in order, in `held-mail.json` beside `mailbox.sqlite` (`held-mail` in `src/contracts/versions.ts`). The sender posts it at its next pass, after what was held before, and `HostMailbox` posts what an earlier process held when it starts. A held result is dropped on purpose only in these cases. A rewind makes it stale. Relay or an assistant withdraws worker mail on a Stop, Undo or reconnect: results of tasks this process began, and, once it has connected, those of an earlier process's tasks too (its first connection after a restart keeps them). Closing one assistant (a pause, resume or edit) withdraws its worker mail the same way; Code60 quitting withdraws none, so it waits for the next start. A task this process began has ended. Its receiver was closed or deleted and the running mailbox would not take it (with a warning that counts them). It reaches the file a few milliseconds after it is held (a process crash in that window loses it) and is flushed to the drive when the next agent turn ends or Code60 quits cleanly (a power loss before then can lose it). If the file could not be read, or a bad file could not be moved aside, it is left as it is and nothing is saved to it: results held from then on last only until Code60 stops.

## 3. Delivery

`Mailbox` in `src/application/mailbox.ts` is the delivery scheduler. `HostMailbox` builds it and tells it what stands behind each address.

1. A post, a receiver's turn end, a due retry and a start each look at one mailbox.
2. A receiver in a turn is left alone. Waiting mail is never sent into a running turn, and a busy receiver counts no try.
3. A free receiver gets up to 20 waiting messages, oldest first, as one automatic turn (`mailbox.batch` prompt, labelled "Mail from" with the senders).
4. The rows are `in_turn` until that turn ends, and only then `delivered`.
5. A turn that a person cut short, with a message or with Stop, marks the rows `delivered` like a turn that ended: the agent has the mail in its conversation, so it is never sent again. A message that cut the turn short carries a note for the agent only (`context.mail-cut-short`) that says so. A turn the shutdown cut short leaves its rows `in_turn` for item 8.
6. A turn that fails, a turn that does not start, or a receiver that cannot be reached returns the rows to `waiting` with one try recorded and its reason. A receiver that holds a batch back before its turn starts (Relay's own mail under a Stop) returns it with no try; a receiver that picks its batches (`MailReceiver.pick`) may also name which rows an unreachable try counts for.
7. Tries are spaced 5 seconds apart at first, then twice as long each time, at most 5 minutes. After 6 tries the message is passed on (section 4).
8. At a start, rows a turn was carrying when Code60 stopped wait again, and their next delivery is marked `(repeat)`. Delivery is therefore at least once.

A project chat whose project is not open cannot be reached. A Work Owner takes no automatic mail while its campaign is at its daily limit; the mail waits and no try is counted. Relay or a Custom Assistant cannot be reached while a person's Stop or Cancel holds it, or while it is not connected.

## 4. Passing mail on

A message whose tries are spent, or whose conversation ended for good, is first offered to the `spent` port. Relay's own mail and a message between agents end there: the row is settled and nothing is passed on. An agent's message stays undelivered in its record, so `AgentMessages.requeue` posts it again later.

Any other message moves one step (`HostMailbox.next`). The earlier row becomes `escalated`, and the next holder gets a `code60` notice (`mailbox.escalation` prompt) that quotes the first message as data. One holder has it at a time.

| From | Next |
| --- | --- |
| A worker | The conversation that dispatched it |
| Relay, a Custom Assistant, a project chat | The person |

The person's step is one Inbox alert per first message ("Message not delivered"), which opens the conversation when it still exists.

## 5. A project chat's own mail

Each automatic message is posted to `chat:<runId>` from `code60` with `postAutomatic`. The sender key names the route and what it is about, so both last a restart with the row. The chat's receiver picks each turn (`src/application/mail/chat-mail.ts`), after the person's queued messages:

1. The person's answer on a rule proposal's card (`decision.answer`): Code60 sends it for the person.
2. Review feedback, and a conflict request Code60 wrote (`review.conflict`, sent as Code60's).
3. Messages and replies from other agents, and campaign events, one a turn.
4. Mail from other conversations, as one batch.
5. Worker results and stall notices, together by task, at most 20.
6. Schedule runs.

A Work Owner gets everything that only reports (campaign events, mail from other conversations, worker results and stall notices, of any task) in one turn, at most 20 in the order they were accepted, as one batch when there is more than one route in it. Its turns can be long, so mail would otherwise pile up behind them. Requests (feedback, messages from other agents, schedule runs) still go one a turn.

Each route's turn has its own text and sender. Of the chats, only a Work Owner gets campaign events and messages from other agents. An assistant in a campaign gets the events of what it asked for, one a turn. `postToOwner` in `src/application/host-campaigns.ts` finds its chat from the campaign's id.

## 6. Relay's and Custom Assistants' own mail

Relay and each Custom Assistant have their automatic messages in their own mailbox (`relay`, `assistant:<id>`), also from `code60` (`src/application/mail/relay-mail.ts`). Their receiver (`RelayService.mailChoice`) first settles its own messages that no longer hold: a worker result whose task ended in this process, a brief whose cases closed, or feedback that no longer waits. It then takes, in this order:

1. A Debugger brief (Relay only).
2. Its own review feedback.
3. Other conversations' mail, as one batch.
4. Worker results of one task.
5. Schedule runs.
6. Messages and replies from Work Owners (Relay only).

It skips what a pause, a Stop or the scheduler's hold keeps waiting. A schedule run is read again when its turn starts. While a Stop holds the conversation, only mail from other conversations takes a try. Relay's own message whose tries are spent ends with it, never in the Inbox.

## 7. In the interface

A chat, Relay, a Custom Assistant or a worker with waiting mail shows **N waiting** above its message field. Selecting it lists each message: sender, kind, accepted time, tries, next try and the first 200 characters. The list is read-only.

## 8. Tests

- `src/application/mailbox-store.test.ts` and `src/application/mailbox.test.ts`: order, limits, batches, turn-end delivery, retries, the chain and restart.
- `src/application/host-mailbox.test.ts`, `src/application/mailbox-chat-receiver.test.ts` and `src/application/mailbox-worker-receiver.test.ts`: what stands behind each address.
- `src/application/agent-messages.test.ts` and `src/application/host-agent-messages.test.ts`: messages between Relay and Work Owners.
- `src/application/mail/chat-mail.test.ts`, `src/application/mail/relay-mail.test.ts` and `test/mailbox-relay-receiver.test.ts`: each receiver's own mail and its order.
- `test/mail-routes-integration.test.ts` and `test/mail-route-goldens.test.ts`: every route's text and sender, and a restart.
