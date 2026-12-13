---
id: KB-REF-021
title: "Capabilities: Specs and Factory Plugins"
domain: reference
kind: reference
status: active
summary: Generated capability specs for the Specs plugin (steps, context and Run plan) and the Factory plugin that builds approved specs. Other plugins are in KB-REF-020.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - plugins
  - specs
  - factory
  - reference
---

# Capabilities: Specs and Factory Plugins

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Specs

- ID: `specs`
- Status: experimental
- Purpose: Write a spec with a spec assistant chat in four steps: intent (the goal), requirements in EARS form, the technical design, and a plan of tasks in stages and lanes. The chat sits beside the spec on the Specs page and writes each step; you approve it on the Specs page before the chat writes the next one.
- Access: Sidebar → Apps → Specs; New, then describe the idea in the form or in the spec assistant chat on the left; Spec picker to open a spec and its chat; Start spec chat for a spec without one; choose Intent, Requirements, Design or Plan in the step tracker; Write <step> or Ask for changes sends a request to the chat; Approve on a draft step; Resync asks the chat to write every step marked out of date again; Delete, beside New, removes the open spec; Context (N) beside the step tracker lists the spec's context, Add → Note, File (a path relative to the project folder) or Link, and each row's menu has Edit (notes and links), Refresh (files), Open (links) and Remove. Any project chat can also write a spec when asked.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Deleting a spec requires browser confirmation; Remove on a context item asks for confirmation first.
- Limits: Stored in the connected database and keyed by project path. Up to 200 specs per project, 120-character titles and a 2,000-character intent. Up to 100 requirements, 40 design sections, and 100 plan tasks in up to 12 stages and 12 lanes, named Lane A to Lane L so a line of work keeps its lane across stages; a task can only need tasks from earlier stages, because tasks in one stage run at the same time. Design sections and plan tasks can only name requirements the spec has. A requirement is active unless the chat marks it as an open question or retired, and can depend on up to 20 other requirements; a save is refused when a dependency is missing, retired or part of a circle. The Requirements step warns about open questions, and the Design and Plan steps warn about active requirements they do not cover and retired ones they still name; the warnings never block Approve. Project chats can create, list, read and update specs in their own project; Relay, Custom Assistants and workers cannot. A chat can write a step only after every earlier step is approved, except that a resync writes the out-of-date steps again in order while earlier steps are drafts; no agent can approve a step, and the person approves steps in order. Each spec has one spec assistant chat in the project open in Code60; it cannot create a second spec or change another spec. The step controls wait while the chat is working. Changing a step returns it to draft, and returns every later step that has content to draft with a warning on its tab until it is written again or approved. When all four steps are approved, Run plan on the Plan tab opens the Workflows wizard with one task per plan task, in the plan's stages and lanes; the person chooses the repository, reviews the workflow and starts it there, and no agent can start it. A task's instructions come from its details, its requirements and the design sections that name them, and its acceptance criteria come from its requirements. The spec keeps the workflow it started; while the page is shown the Plan tab reads it every few seconds, shows each task's state on its card, and links to the workflow. When that workflow has ended or no longer exists, the plan can be run again. The wizard's Tasks page shows the stages and lanes and can change them, and its assistant keeps them unless asked to change them. A spec can have up to 20 context items: notes, project files and http or https links, with titles and link labels up to 160 characters. A note or file holds up to 20,000 characters and the spec's context up to 100,000; a change over a limit is refused with the limit it breaks, and a file over 60,000 bytes is refused before it is read. A file must be a text file inside the project folder, symbolic links out of it are refused, and its text is copied when it is attached and copied again only on Refresh. Links are listed, never fetched. Only the person can add, edit or remove context, at any step and while the chat is working; changing it never returns a step to draft or marks it out of date, but it does change the spec's revision, so a save made at the same time by the person or the chat is refused and must be tried again. code60_read_spec returns the context as background data from the person, not instructions, and no chat or agent can change it. Run plan adds the context after each task's own text in every task's instructions, up to 30,000 characters and the room left in the task's 60,000, cut with a note pointing to the spec, or left out when the task's own text leaves no room; a workflow already running keeps the instructions it started with.
- Pages: `specs`
- Settings sections: none
- Tools: `code60_create_spec`, `code60_list_specs`, `code60_read_spec`, `code60_update_spec`

## Factory

- ID: `factory`
- Status: experimental
- Purpose: Build a project's approved specs unattended. It adds six board columns. Write spec on a task creates its spec; approving the last step queues the task. On its schedule it builds the first queued task, one at a time, pushes it, opens a pull request and has a reviewer read it and repairs its findings. With merging on, it merges an approved pull request once its checks pass and follows the merge commit's checks to Done. Failures go to Needs attention.
- Access: Settings → Plugins → Factory to show the page; Sidebar → Apps → Factory; choose the project, then Turn on, Turn off or Save settings; Sidebar → Projects → a task's More actions → Write spec
- Prerequisite: database
- Agent access: human-only
- Confirmation: None.
- Limits: One Factory per project, off by default. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in. Merging is off by default, never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person. Nobody answers a build: permissions are denied unless a setting allows all, and a question stops it. At most 1,440 minutes between builds, 10,080 per build, 10 builds per spec. While on, a person cannot rename, delete or fill its columns; moving a task out stops its work. A changed spec needs approval again. No agent can turn it on, change its settings, queue a task or approve a spec step.
- Pages: `factory`
- Settings sections: none
- Tools: none
