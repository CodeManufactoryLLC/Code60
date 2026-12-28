---
id: KB-ARCH-010
title: Agent Comms Sequence
domain: architecture
kind: reference
status: active
summary: A sequence diagram of one message between agents, from Relay's code60_send to the Work Owner's reply arriving as Relay's next turn, with the retry, restart and spent paths.
updated: 2026-12-28
code_refs:
  - src/contracts/agent-routes.ts
  - src/application/host-chat-tools.ts
  - src/application/agent-messages.ts
  - src/application/mail/post.ts
  - src/application/host-campaigns.ts
  - src/application/mailbox.ts
  - src/application/mailbox-store.ts
  - src/application/host-mailbox.ts
  - src/application/conversation-coordinator.ts
  - src/gateway/server.ts
related:
  - KB-ARCH-008
  - KB-ARCH-009
  - KB-ARCH-011
tags:
  - agents
  - mailbox
  - sequence
---

# Agent Comms Sequence

This example shows Relay contacting a Work Owner. Work Owners can also start messages to Relay, to other Work Owners, and to their own assistants (`assistant:<id>`) and side chats (`side:<id>`), which can message only their Work Owner. Every automatic route (`MAIL_ROUTES`) uses the same lower half: `postAutomatic`, then the `Mailbox` delivers at the next free turn. KB-ARCH-008 covers the envelope and KB-ARCH-009 the mailbox rules; this page shows the order. Steps 10 to 16 and 26 to 28 are explained in plain words in [How a Mail Turn Is Chosen](mail-turns.md) (KB-ARCH-011).

```mermaid
sequenceDiagram
    autonumber
    participant R as Relay (agent)
    participant T as HostChatTools
    participant A as AgentMessages
    participant D as Message records (DB)
    participant S as Work Owner's chat (host)
    participant M as Mailbox
    participant Q as Mailbox store (SQLite)
    participant W as Work Owner (agent)

    R->>T: code60_send(campaign:id, request, text)
    T->>A: send(caller from Code60 state, project, args)
    A->>A: routeAllows(relay, campaign, request), open limit
    A->>S: open the project, find the started Work Owner
    A->>D: insert record (from relay, to campaign:id)
    A->>S: postToOwner(campaign, post)
    S->>M: postAutomatic(agent.message, key agent-message:rec:relay)
    M->>Q: insert row, state waiting, trust data
    A-->>R: delivered now or queued, "do not wait or poll"
    Note over R: Relay ends its turn or goes on

    M->>M: pump(chat:runId)
    M->>S: receiver(chat:runId)
    alt Work Owner in a turn
        S-->>M: not free, no try counted
        Note over M,W: the turn end kicks the mailbox again
    else free
        S->>M: pick: the rows for this turn (an agent message goes alone)
        M->>Q: takeBatch, rows in_turn
        M->>S: deliver(batch)
        S->>W: automatic turn: the agent.message text, sent as Relay
    end

    W->>T: code60_reply(messageId, text)
    T->>A: reply(caller campaign:id, args)
    A->>D: replyAllowed, insert reply, markAnswered (one reply only)
    A->>M: postAutomatic(agent.reply, to relay, key agent-reply:rec:campaign:id)
    M->>Q: insert row for relay, waiting
    W-->>S: turn ends
    S-->>M: turn ended
    M->>Q: markDelivered(batch)
    A->>D: refresh: mail delivered, record delivered

    M->>M: pump(relay)
    M->>M: receiver(relay): RelayService.mailChoice picks the reply
    M->>R: automatic turn: the agent.reply text, naming messageId
    R-->>M: turn ends, reply row delivered

    opt turn fails, does not start, or receiver unreachable
        M->>Q: returnBatch: rows waiting, one try and its reason
        Note over M: next try after 5 s, doubling, at most 5 min
        alt 6 tries spent, message between agents
            M->>M: spent port: handled, row settled
            Note over A,D: record stays undelivered and requeue posts it again later
        else 6 tries spent, other mail
            M->>Q: escalate one step (worker to its dispatcher)
            M-->>M: next holder gets a mailbox.escalation notice
            Note over M: at the end of the chain, one Inbox alert
        end
    end

    opt Code60 restarts mid-turn
        Q-->>M: in_turn rows wait again, marked (repeat)
        A->>A: requeue: post records no mailbox holds
    end
```

## Steps

Trigger: what causes the step. Content: what is sent. Recovery: what happens on an error or fault.

| # | Trigger | Content | Recovery |
| --- | --- | --- | --- |
| 1 | In its turn, Relay wants a Work Owner to do, answer or know something | Address `campaign:<id>`, kind, text | A refused call returns an error; nothing is recorded |
| 2 | Relay's tool call reaches Code60's MCP gateway | Caller from Code60's state, open project, parsed args | No open project, or bad args (text over 8,000 chars): error, nothing sent |
| 3 | First check on every `code60_send` | Sender type, receiver type, kind; open requests and questions (limit 50) | Closed route or limit reached: error, nothing sent |
| 4 | The route is open and the receiver is a Work Owner | Campaign id, its project | Unknown or archived campaign, or a Work Owner that has not started: error, nothing recorded |
| 5 | The campaign is active and its Work Owner has started | Record: id, project, from, to, kind, text, time | No database: error. Written before any mail, so mail never lacks a record |
| 6 | The record is saved; Code60 now delivers it | Campaign, post callback | Any failure in 6 to 8 reads as `queued`; `requeue` posts the record later |
| 7 | The Work Owner's mail address (`chat:<runId>`) is found | From `code60`, kind and trust `data` from `MAIL_ROUTES`, rendered text, sender key | Wrong receiver kind or refused post: caught as `queued` |
| 8 | The mailbox stores the post | One mail row, state `waiting` | Over 32,000 chars, 500 waiting or 4 MiB: refused. Same key returns the first row |
| 9 | The post returned, or its failure was caught | Message id, `now` or `queued`, untrusted notice, "do not poll" | Also starts `requeue` for records left behind |
| 10 | New mail, a turn end, a retry wait running out, or a start | Address | One look per address at a time; a call during a look runs one more |
| 11 | The oldest waiting message may be tried now | Address | Unreachable: one try. Gone: mail is passed on (31 to 33) |
| 12 | The Work Owner is mid-turn, a person's message waits, or its campaign is at its daily limit | Nothing | No try counted; the turn end or a new day starts step 10 again |
| 13 | The Work Owner is idle with nothing queued ahead | Due rows; it answers with the ids for this turn | Nothing chosen: wait for the next due row |
| 14 | The Work Owner chose this message | The chosen rows (at most 20), now `in_turn` | Code60 stops mid-turn: rows recovered at start (34) |
| 15 | The rows are marked for this turn | The rows, joined into one prompt | Turn held: rows released, no try. Refused or thrown: 30 |
| 16 | The Work Owner's chat accepts the prompt | The `agent.message` text, sent as Relay, as an automatic turn | Saved chat is resumed first; turn not taken: 30 |
| 17 | In that turn, the Work Owner answers | Message id, reply text | Error returned to the Work Owner; nothing sent |
| 18 | The Work Owner's tool call reaches the gateway | Caller `campaign:<id>` from Code60's state, args | As 2 |
| 19 | First check on every `code60_reply` | Reply record; original marked answered | Not its message or already answered: error, nothing sent |
| 20 | The reply is saved and the original closed | `agent.reply` to `relay`, sender key with reply id | Refused post reads as `queued`; `requeue` posts later |
| 21 | The mailbox stores the post | One row in Relay's mailbox, `waiting` | As 8; delivered at Relay's next free turn |
| 22 | The Work Owner's turn finishes | Run goes idle | A failed turn ends as a failure (30) |
| 23 | Code60 learns the turn is over | `ended`, or the failure reason | Failure: 30 |
| 24 | The turn carrying the mail ended without error | Batch id | Only now are rows `delivered`: at least once |
| 25 | The next send, reply, open-message list or `requeue` | Records whose mail was delivered | Unreadable mailbox marks nothing; tried again next call |
| 26 | The reply was stored, or Relay's turn ended | Address `relay` | As 10 to 12 |
| 27 | Relay is idle, not paused or stopped | Due rows; Relay drops its own stale mail, ranks the rest | Pause, Stop or scheduler hold: mail waits, no try |
| 28 | Relay chose the reply for this turn | The `agent.reply` text naming the message id | As 15 and 16 |
| 29 | Relay's turn finishes | Batch id | As 22 to 24 |
| 30 | A failed, refused or unreachable delivery | Rows back to `waiting`, one try and reason | Next try 5 s later, doubling, at most 5 min |
| 31 | Sixth try spent, or the receiver is gone for good | The row, to the `spent` check | A message between agents settles; `requeue` offers it again |
| 32 | Other mail | Row marked `escalated` to the next owner | Owner without room: skip to the next one |
| 33 | The row moved to the next owner | `mailbox.escalation` notice quoting the first message as data | End of chain: one "Message not delivered" Inbox alert |
| 34 | Code60 starts | Rows left `in_turn` | Back to `waiting`, marked `(repeat)`, each mailbox looked at |
| 35 | Restart, a project opening, any send or reply | Undelivered records with no live mail | No database: records wait for the next call |
