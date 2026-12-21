---
id: KB-REF-021
title: "Capabilities: Specs"
domain: reference
kind: reference
status: active
summary: Import project text files and search by name or content without Memory. Read large files in pages. Workers get current files alongside the approved outcome. See KB-REF-024 for Factory.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - plugins
  - specs
  - reference
---

# Capabilities: Specs

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Specs

- ID: `specs`
- Status: experimental
- Purpose: Describe a lasting capability in intent.md and requirements.md. Its Work Owner can refine them with you. Approve these two documents for delivery. Design and plan are optional guidance. Editing shared files never changes a queued or active target. Before merge submission, ask the Work Owner to amend the active build. Review both documents in chat and choose Approve and resume or Decline and resume.
- Access: Open Specs and choose a capability. Specification shows intent and requirements together. Type in the Work Owner panel and send your first message to start the conversation. Delivery shows the seven Factory stages. Add notes, project text files and links under Intent. Open the same files in Context or Files. Removing an attachment leaves the ordinary file in Files. Activity records the work. When you control queueing, choose Approve and queue to queue the build or select Approve now, queue later under Approval options to leave it in Ready. Files opens the shared folder for browsing, project search, editing and file manager access. Save stores the draft. Notify Work Owner sends a separate message.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Deleting a spec from its Actions on the Projects list requires browser confirmation; Remove on a context item asks for confirmation first.
- Limits: Files live beside the database in .code60_workspace/Capabilities outside Git. Agents can find, read and edit files in any capability in this project. Code60 copies project text files in full and reads UTF-8 text in 512 KiB pages. Search shows 100 results at a time, with filename and text matches first. When capability names repeat, the ID beside the name matches the start of the ID in its folder name. When attachments exceed the inline text limits, Intent and workers retain file references. Open those files in Files to read them. Use an external editor to edit files over 512 KiB or open binary files. The database retains the exact approved outcome, actor and time. An optional copy in a pull request is for review only.
- Pages: `openspec`, `specs`
- Settings sections: none
- Tools: `code60_capability_files`, `code60_create_spec`, `code60_list_specs`, `code60_read_spec`, `code60_update_spec`, `code60_write_full_spec`, `code60_list_spec_chats`, `code60_propose_amendment`, `code60_decide_workflow`, `code60_send`, `code60_reply`
