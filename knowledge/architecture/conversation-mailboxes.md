---
id: KB-ARCH-009
title: Conversation Mailboxes
domain: architecture
kind: reference
status: active
summary: The lasting mailbox each conversation has, how waiting mail is delivered between turns, retried and passed on, and how a workflow's waiting question reaches its owner through it.
updated: 2026-12-18
code_refs:
  - src/contracts/mailbox.ts
  - src/application/mailbox-store.ts
  - src/application/mailbox.ts
  - src/application/host-mailbox.ts
  - src/application/mailbox-questions.ts
  - src/application/mailbox-chat-receiver.ts
  - src/application/mailbox-relay-receiver.ts
  - src/application/mailbox-worker-receiver.ts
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

A message whose tries are spent, or whose conversation ended for good, moves one step along a chain. The earlier row becomes `escalated`, and the next holder gets a `code60` notice (`mailbox.escalation` prompt) that quotes the first message as data. One holder has it at a time.

| From | Next |
| --- | --- |
| A spec's Work Owner | Relay |
| A worker | The conversation that dispatched it |
| Relay, a Custom Assistant, a project chat | The person |

The person's step is one Inbox alert per first message ("Message not delivered"), which opens the conversation when it still exists.

This chain is a local stand-in in `HostMailbox.next`. Agent Comms Part 2 (`OwnerAddress`, `nextStep`, `EscalationRouter`) is not merged. When it lands, its router answers the `spent` port and its chain replaces the stand-in.

## 5. A workflow's waiting question

1. `DesktopWorkflows.handOverQuestions` sees a question the workflow waits on and calls `controller.workflowQuestion`.
2. That opens a Factory build's Work Owner when needed, then `postWorkflowQuestion` (`src/application/mailbox-questions.ts`) posts the question from `workflow:<id>` to `spec:<specId>` or `chat:<runId>`, kind `question`, trust `data`, with the key `question:<questionId>:<holder>`.
3. The owner chat gets it at its next free turn and answers with `code60_answer_workflow`, or asks the person.
4. When the workflow no longer waits on the question (answered, withdrawn, or the workflow ended), `settleWorkflowQuestions` settles its mail wherever it stands. Mail still waiting is not sent, and its Inbox alert is removed. This reads the store, so it also covers mail posted before a restart.

After a restart the workflow's sweep posts each open question again; the sender key keeps that to one row. A repeat is harmless: `code60_answer_workflow` refuses an answer to a question that no longer waits. When the owner chat has no mailbox here (its chat is gone or its project is not open), nothing is posted and the workflow keeps waiting. Part 2's router will call `postWorkflowQuestion` with the holder it picked once it lands.

## 6. In the interface

A chat, Relay, a Custom Assistant or a worker with waiting mail shows **N waiting** above its message field. Selecting it lists each message: sender, kind, accepted time, tries, next try and the first 200 characters. The list is read-only.

## 7. Tests

- `src/application/mailbox-store.test.ts` and `src/application/mailbox.test.ts`: order, limits, batches, turn-end delivery, retries, the chain and restart.
- `src/application/mailbox-questions.test.ts` and `src/application/workflows.test.ts`: the question route and its settling.
- `test/mailbox-workflow-question.test.ts`: the route end to end on a real store file: delivered, delivered again after a restart mid-turn, then passed from a Work Owner to Relay and to the Inbox.
