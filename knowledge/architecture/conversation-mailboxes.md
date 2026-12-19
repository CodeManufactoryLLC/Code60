---
id: KB-ARCH-009
title: Conversation Mailboxes
domain: architecture
kind: reference
status: active
summary: The lasting mailbox each conversation has, how waiting mail is delivered between turns, retried and passed on, and how a workflow's waiting question reaches its owner through it.
updated: 2026-12-19
code_refs:
  - src/contracts/mailbox.ts
  - src/application/mailbox-store.ts
  - src/application/mailbox.ts
  - src/application/host-mailbox.ts
  - src/application/mailbox-questions.ts
  - src/application/mailbox-chat-receiver.ts
  - src/application/spec-chats.ts
  - src/application/mailbox-relay-receiver.ts
  - src/application/mailbox-worker-receiver.ts
  - src/application/escalation-router.ts
  - src/application/workflows.ts
  - test/mailbox-workflow-question.test.ts
related:
  - KB-ARCH-008
  - KB-GOV-006
tags:
  - agents
  - mailbox
  - workflows
  - escalation
---

# Conversation Mailboxes

Every conversation has one lasting mailbox. A part of Code60 posts a message to it; the mailbox delivers the message at the conversation's next free turn and keeps it until a turn that carried it has ended. One route uses it today: the question a workflow waits on. Every other route (worker updates, timer wakes, incident briefs, Factory line requests, a build's decision points) is unchanged, and no agent tool posts mail.

## 1. Addresses and messages

| Address | Conversation |
| --- | --- |
| `relay` | Relay |
| `assistant:<id>` | A Custom Assistant |
| `chat:<runId>` | A project chat |
| `spec:<specId>` | A spec's Work Owner |
| `worker:<runId>` | A worker |

`workflow:<id>` and `code60` send mail but have no mailbox. A message (`src/contracts/mailbox.ts`) has a sender, a receiver, a kind (`request`, `question`, `notice` or `result`), a trust mark and a text. The code path that posts sets the trust mark; `data` text is shown to the receiver as untrusted data and is never an instruction. A sender key makes a post repeatable: the same sender and key give the first row back.

## 2. The store

`src/application/mailbox-store.ts` keeps all mailboxes in one SQLite file, `$XDG_STATE_HOME/code60/mailbox.sqlite`, stamped with `MAILBOX_STORE_FORMAT` and registered as `mailbox-store` in `src/contracts/versions.ts`. A file with a newer format is left unchanged: mail is off and one Inbox alert says so. One backend process writes the file.

A post is refused when its receiver has no mailbox here, its text is longer than 32,000 characters, or the mailbox already holds 500 undelivered messages or 4 MiB of text. Finished messages are kept 7 days, at most 1,000 per mailbox.

## 3. Delivery

`Mailbox` in `src/application/mailbox.ts` is the delivery scheduler. `HostMailbox` builds it and tells it what stands behind each address.

1. A post, a receiver's turn end, a due retry and a start each look at one mailbox.
2. A receiver in a turn is left alone. Waiting mail is never sent into a running turn, and a busy receiver counts no try.
3. A free receiver gets up to 20 waiting messages, oldest first, as one automatic turn (`mailbox.batch` prompt, labelled "Mail from" with the senders).
4. The rows are `in_turn` until that turn ends, and only then `delivered`.
5. A turn that fails, a turn that does not start, or a receiver that cannot be reached returns the rows to `waiting` with one try recorded and its reason.
6. Tries are spaced 5 seconds apart at first, then twice as long each time, at most 5 minutes. After 6 tries the message is passed on (section 4).
7. At a start, rows a turn was carrying when Code60 stopped wait again, and their next delivery is marked `(repeat)`. Delivery is therefore at least once.

A project chat or Work Owner whose project is not open cannot be reached. Relay or a Custom Assistant cannot be reached while a person's Stop or Cancel holds it, or while it is not connected. Mail turns in Relay are not counted against a daily limit: no such count exists yet.

## 4. Passing mail on

A message whose tries are spent, or whose conversation ended for good, is first offered to the `spent` port. For a workflow's question the EscalationRouter (`src/application/escalation-router.ts`) takes it back: `release` moves the question to the next step of its owner chain, the row is settled, and the router posts to the next holder itself.

Any other message moves one step along the chain in `HostMailbox.next`: the owner chain's `nextStep` (`src/contracts/owner.ts`), and for a worker the conversation that dispatched it. The earlier row becomes `escalated`, and the next holder gets a `code60` notice (`mailbox.escalation` prompt) that quotes the first message as data. One holder has it at a time.

| From | Next |
| --- | --- |
| A spec's Work Owner | Relay |
| A worker | The conversation that dispatched it |
| Relay, a Custom Assistant, a project chat | The person |

The person's step is one Inbox alert per first message ("Message not delivered"), which opens the conversation when it still exists.

## 5. A workflow's waiting question

1. `DesktopWorkflows.escalationRecords` lists each question a workflow waits on with its recorded owner. The EscalationRouter picks its holder and sends it to that holder once.
2. For a Work Owner or a project chat, `controller.workflowQuestion` opens a Factory build's Work Owner when needed, checks the chat is not held, then `postWorkflowQuestion` (`src/application/mailbox-questions.ts`) posts the question from `workflow:<id>` to `spec:<specId>` or `chat:<runId>`, kind `question`, trust `data`, with the key `question:<questionId>:<holder>`. A chat with no mailbox here (gone, or its project is not open) is unreachable, so the router moves the question on at once. Relay and Custom Assistants are reached through the router's other ports, not mail.
3. The owner chat gets it at its next free turn and answers with `code60_answer_workflow`, or asks the person.
4. After every move of the router, `settleMovedQuestionMail` keeps each question's mail only at its current holder: mail of a question that moved on, was answered or withdrawn, or whose workflow ended is settled wherever it stands, and its Inbox alert is removed. This reads the store, so it also covers mail posted before a restart.

After a restart the router resumes from the holder saved on the workflow record; the sender key keeps a second post to one row. A repeat is harmless: `code60_answer_workflow` refuses an answer to a question that no longer waits.

## 6. A Work Owner's own items

`SpecChats` opens the spec's Work Owner, then posts its build decisions (`spec.decision`), Factory notes, Relay's messages and a line gate's step requests (`spec.gate-request`) to `spec:<specId>` from `code60` with `postAutomatic`. A decision's key `decision:<id>` withdraws it once it is answered, timed out or stopped. A gate request's key `gate:<specId>:<stage>:<revision>` is its saved re-check: just before a batch is taken, `ConversationCoordinator.mailFree` asks `FactoryLineGates.current` and settles a request whose gate is no longer the system's or whose spec changed. The mailbox sends what waits in acceptance order, so an item that waits behind a running turn shares the next turn with the mail waiting with it.

## 7. In the interface

A chat, Relay, a Custom Assistant or a worker with waiting mail shows **N waiting** above its message field. Selecting it lists each message: sender, kind, accepted time, tries, next try and the first 200 characters. The list is read-only.

## 8. Tests

- `src/application/mailbox-store.test.ts` and `src/application/mailbox.test.ts`: order, limits, batches, turn-end delivery, retries, the chain and restart.
- `src/application/mailbox-questions.test.ts` and `src/application/workflows.test.ts`: the question route and its settling.
- `src/application/spec-chats.test.ts` and `test/factory-gate-work-owner.test.ts`: a Work Owner's items through its mailbox.
- `test/mailbox-workflow-question.test.ts`: the route end to end on a real store file: delivered, delivered again after a restart mid-turn, then passed from a Work Owner to Relay and to the Inbox.
