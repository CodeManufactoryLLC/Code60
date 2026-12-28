---
id: KB-ARCH-008
title: Agent Message Envelope
domain: architecture
kind: reference
status: active
summary: The one envelope Code60 records for every prompt it sends to an agent, where it is stamped, where the delivered text is kept, and how a person reads it.
updated: 2026-12-28
code_refs:
  - src/contracts/agent-message.ts
  - src/core/kernel/message.ts
  - src/core/kernel/one-shot.ts
  - src/core/run.ts
  - src/core/records.ts
  - src/core/helper-ledger.ts
  - src/core/senders.ts
  - src/application/agent-messages.ts
  - src/application/mcp-gateway.ts
  - src/gateway/mcp-gateway.ts
  - src/renderer/sent-message.tsx
related:
  - KB-ARCH-006
  - KB-GOV-005
  - KB-GOV-006
tags:
  - agents
  - prompts
  - records
  - inspection
---

# Agent Message Envelope

Code60 sends text to agents on several paths: a person's request, an orchestrator's dispatch, automatic worker updates, schedule runs, incident briefs, messages from other agents, handoffs and one-turn helpers. Each path keeps its own mediator. What they share is one record of what was sent: the `AgentMessage` envelope in `src/contracts/agent-message.ts`.

## 1. What the envelope says

| Field | Meaning |
| --- | --- |
| `from`, `to` | An `Actor`: a person, a part of Code60 (`system`, with a role such as `supervisor`), or an agent with its role and run. |
| `onBehalfOf` | The person an agent acts for when it writes a prompt, as when Relay or a project chat dispatches a worker. |
| `channel`, `intent` | The path the message travelled and what it asks of the reader. |
| `trace` | Ids that tie the message to its chat, run and task. `traceId` is derived from those, not minted. A record of an earlier version may also name a workflow or a spec. |
| `parts` | Each layer of the prompt in delivery order: its kind, its author, whether it may instruct or is data only, the catalog prompt and fingerprint it came from, and whether a person edited that prompt. |
| `delivered` | The SHA-256 and length of the exact text the agent received. |

The parts are measured while the existing code assembles the prompt, so the envelope never changes a delivered byte. The part lengths add up to the delivered length.

## 2. Where it is stamped and stored

- **Chat, Relay and worker turns.** `Run` in `src/core/run.ts` seals the envelope just before `session/prompt` and writes it on the run's `prompt` event as `message`. The legacy `origin: "automatic"` field is still written for older readers.
- **One-turn helpers.** `oneShot` records a `HelperTurn` in the helper ledger (`src/core/helper-ledger.ts`, under the application state's `helper-turns` folder) when a ledger is attached to its agents. Memory extraction keeps the hash of its prompt, not a second copy of the transcript.
- **Delivered text.** `RecordStore.putBlob` keeps each text once under `_blobs/<aa>/<sha256>` beside the run directories. A failed write warns and never stops a turn. Texts are transcript data and have the retention of run records.
- **Code60 tool calls.** The MCP gateway reports each call an agent makes to its observer, and the caller's run records a `code60Tool` event: the tool's name, the digest and size of its input, the outcome and the duration. The input itself is never kept, because it may hold a Code Mode script.

A reader that does not know an envelope version drops the envelope and keeps the prompt. Older releases skip the `code60Tool` event type.

## 3. Who sent it

`src/core/senders.ts` names the sender of each automatic lane, so no lane is only "automatic":

- Worker updates carry workers' words and are data only. So does a campaign event, such as a finished review, for the Work Owner or the assistant that asked.
- A schedule run carries the agent's own earlier brief. Review feedback carries the person's words. An incident brief comes from the supervisor.
- A message or reply one agent sends another (`agentMessageSender`, from `AgentMessages` in `src/application/agent-messages.ts`) is sent as the address Code60 stamped for the calling conversation: `relay`, `campaign:<id>`, `assistant:<id>` or `side:<id>` for a campaign's side chat. The agent's words are data only, inside the catalogued `agent.message` or `agent.reply` wrapper.

That message is posted to the receiver's lasting mailbox (KB-ARCH-009): Relay's own, or the `chat:<runId>` of the campaign's Work Owner. Its sender key, `agent-message:<recordId>:<from>` (or `agent-reply:`), holds the stamped sender and keeps one row for each record. The record counts as delivered once its mail is. `AgentMessages.requeue` posts again a record whose mail was withdrawn or spent.

A worker's first prompt is stored on its run as `firstPromptSender`, so a dispatched prompt reads as the orchestrator's, for the person.

## 4. Text one agent wrote for another

The catalog prompt `context.authored` delimits text that one agent wrote and Code60 passes to another, such as an earlier session's messages in a handoff. A handoff also marks each earlier prompt the person did not type.

## 5. Reading it

In a chat, Relay or a worker's conversation, each prompt recorded with an envelope has a **Sent by** line. Opening it lists the parts with their author and standing; **Show the full text** reads the delivered text through the `delivered-text` bridge call, which asks every record store the backend has opened.

## 6. Not covered yet

- The Events page has no filter by `traceId`.
- A permission request does not record the tool's input: Code60 keeps that input in memory only.
- A worker's own prompt text does not name its orchestrator; the envelope does.
