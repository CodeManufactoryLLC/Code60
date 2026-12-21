---
id: KB-REF-021
title: "Capabilities: Specs"
domain: reference
kind: reference
status: active
summary: Open specs in a dialog and search project files and Intent attachments. The Work Owner can propose active build amendments for a person to decide in chat. See KB-REF-024 for Factory.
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
- Access: Choose a capability in System → Specs to open its dialog. New spec in Projects and Add spec in Factory open the same dialog after creation. Close it to return to the list. Spec shows intent and requirements together. Type in the Work Owner panel and send your first message to start the conversation. Delivery shows the seven Factory stages. Under Intent, add notes, project text files and links. Open the same files in Files or reveal them in your file manager. Search by name or text across this project even with Memory off. Choose Continue search or Show more results to reach later matches. When you control queueing, choose Approve and queue to queue the build or select Approve now, queue later under Approval options to leave it in Ready. Files opens the shared folder for browsing, project search, editing and file manager access. Saving is silent. Notify Work Owner sends the file’s capability and relative path to its Work Owner.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Deleting a spec from its Actions on the Projects list requires browser confirmation; Remove on a context item asks for confirmation first.
- Limits: Files live beside the database in .code60_workspace/Capabilities outside Git. Agents can find, read and edit files in any capability in this project. Code60 opens and attaches UTF-8 text up to 512 KiB. Files that exceed the inline context limits stay available in Files. Larger or binary files need an external editor. Workers can read current supporting files, including changes after approval. These files grant no authority. The database retains the exact approved outcome, actor and time. An optional copy in a pull request is for review only.
- Pages: `openspec`, `specs`
- Settings sections: none
- Tools: `code60_capability_files`, `code60_create_spec`, `code60_list_specs`, `code60_read_spec`, `code60_update_spec`, `code60_write_full_spec`, `code60_list_spec_chats`, `code60_propose_amendment`, `code60_decide_workflow`, `code60_send`, `code60_reply`
