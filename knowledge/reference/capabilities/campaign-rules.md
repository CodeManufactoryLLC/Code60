---
id: KB-REF-021
title: "Capabilities: Campaign Rules"
domain: reference
kind: reference
status: active
summary: Generated capability spec for each campaign's own rules for its agents, edited on its Home and changed by agents only through the person's approval.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - campaigns
  - rules
  - reference
---

# Capabilities: Campaign Rules

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Campaign rules

- ID: `campaign-rules`
- Status: shipped
- Purpose: Write rules that Code60 sends to the agents of one campaign only, and approve or decline the rules its agents propose.
- Access: Campaign Home → Rules (Add, Edit, Delete, History); the proposing agent's chat → approval card → Approve, Edit or Decline; Work Owner and campaign assistant agents → code60_campaign_rules and code60_propose_campaign_rule
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: The person's own saves on the Rules card need no card. An agent's proposal changes nothing until the person approves its card, which shows a new rule's exact text, or a diff for an update or delete, with an optional note; the agent is told the outcome, the final text and the note.
- Limits: An ordered list of up to 50 rules, each 1 to 1,000 characters, 8,000 in all. Sent after the global rules at the start of each turn of the campaign's Work Owner, its assistants and their subagents, and at the start of each independent review of its changes; never to Relay, other chats, Scheduled Jobs, the headless CLI or one-turn helpers. Global rules win over campaign rules, and campaign rules over campaign.md. A change applies from the next turn. Rules do not show in transcripts. At most 10 proposals wait per campaign; a proposal whose rule changed first is out of date and can only be declined. Message Undo does not revert a rule. Archive keeps the rules; delete removes them and their history.
- Pages: none
- Settings sections: none
- Tools: `code60_campaign_rules`, `code60_propose_campaign_rule`
