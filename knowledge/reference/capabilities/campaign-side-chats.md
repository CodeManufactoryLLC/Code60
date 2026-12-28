---
id: KB-REF-022
title: "Capabilities: Campaign Side Chats"
domain: reference
kind: reference
status: active
summary: Generated capability spec for a campaign's side chats, ad hoc chats with the campaign's context and tools and no standing job or schedule, made by the person or on an agent's card.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - campaigns
  - side-chats
  - reference
---

# Capabilities: Campaign Side Chats

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Campaign side chats

- ID: `campaign-side-chats`
- Status: shipped
- Purpose: Talk with an agent of one campaign about ad hoc work of the person's own, with the campaign's context and tools but no standing job, special instructions or schedule.
- Access: Campaigns sidebar → a campaign → Side Chats + (New Side Chat) makes one at once and shows its chat; its row opens it; the side chat's header → Rename, Archive or Delete; Campaign Home → Agents lists it; Relay or the campaign's Work Owner → code60_change_assistant with create_side_chat → card in its chat → Create; Settings → Archive (kind Side chat) restores or deletes one
- Prerequisite: git
- Agent access: existing-tools
- Confirmation: The person's + makes one with no form and no confirmation. An agent's request creates nothing until the person presses Create on its card; Cancel is final for that request. Archive and delete ask first in the page, as for an assistant.
- Limits: A side chat is a record of the assistants' catalog (agents.json format 6, written only while one exists) and counts toward its 64 entries with assistants, archived ones included; it never becomes an assistant. It is named by a new adjective-animal handle that no chat, subagent or other side chat holds, until the agent reports a title or one fallback title run after its first exchange titles it; a title the person sets is never replaced. Each turn gets the Operating Contract, the global and campaign rules and the built-in side chat rules; the campaign's ASSISTANT-RULES.md is not used. It has an assistant's campaign tools without the schedule tools, cannot be edited, paused or resumed, and names a task for each subagent. It messages only its own Work Owner (side:<id>), which is told each turn of its open side chats; a message to or from an archived, deleted or other campaign's side chat is refused. Agents ask for one only when the person asks, giving only the campaign; a Work Owner only for its own. Agents cannot list, rename, archive or delete one.
- Pages: none
- Settings sections: none
- Tools: none
