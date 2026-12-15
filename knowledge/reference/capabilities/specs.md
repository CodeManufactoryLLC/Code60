---
id: KB-REF-021
title: "Capabilities: Specs"
domain: reference
kind: reference
status: active
summary: Generated capability spec for the Specs plugin, which writes and approves a spec in four steps with the person's context. Factory is in KB-REF-024.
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
- Purpose: Write a spec with a spec assistant chat in four steps: intent (the goal), requirements in EARS form, the technical design, and a plan of tasks in stages and lanes. The assistant shows in the Ask drawer and writes each step; you approve it on the spec's page before it writes the next one. Every spec is one row on the Projects list. Once all four steps are approved, Add to Factory queue hands it to the project's Factory and Run manually runs the plan as a workflow you start.
- Access: System → Specs lists every project's specs newest first with Title, Project, State and Updated; a title opens the spec, as do Open spec on the Factory line or the Projects list, a spec alert and Workflows → Open spec. A spec's page has a Projects › project breadcrumb, its title and one state (the next step that needs you, Ready, or its stage), one primary action (Write with assistant, Approve <step>, Add to Factory queue while the project's Factory is on or else Run manually, or Open workflow while it builds) and an overflow menu (Resync when steps are out of date, Back to Ready, the other run action, Write with assistant, Delete last). Tabs: Spec, a multistep form with a progress indicator over Intent, Requirements, Design and Plan that shows one step at a time, opening on the next step to finish, with Back and Next under it (a person goes back to any step and forward only up to the next step to approve, or anywhere once all are approved); a written step has an Edit and Approve button set (Edit asks the spec assistant for changes; once approved, Approve becomes Next, which opens the next step), an outdated one is marked Outdated, and an unwritten one offers Generate, which has the spec assistant write it from the spec so far, starting the assistant first when needed; Build once a workflow builds it; Pull request once one exists; Activity. Write with assistant opens Ask (Mod+K) → Spec assistant and asks it to write the next unwritten step. On the Spec tab, Context (N) above the steps lists the spec's context, Add → Note, File (a path relative to the project folder) or Link, and each row's menu has Edit (notes and links), Refresh (files), Open (links) and Remove. Any project chat can also write a spec when asked.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Deleting a spec requires browser confirmation; Remove on a context item asks for confirmation first.
- Limits: Stored in the connected database and keyed by project path. Up to 500 specs per project, each listed on Projects under its title; the page lists the newest 2,000; 120-character titles and a 2,000-character intent. Up to 100 requirements, 40 design sections, and 100 plan tasks in up to 12 stages and 12 lanes, Lane A to Lane L, so work keeps its lane across stages; a task can only need tasks from earlier stages, because tasks in one stage run at the same time. Design sections and plan tasks can only name requirements the spec has. A requirement is active unless the chat marks it as an open question or retired, and can depend on up to 20 other requirements; a save is refused when a dependency is missing, retired or part of a circle. Requirements warns about open questions; Design and Plan warn about active requirements they miss and retired ones they name; warnings never block Approve. Project chats can create, list, read and update specs in their own project; Relay, Custom Assistants and workers cannot. A chat can write a step only after every earlier step is approved, except that a resync writes the out-of-date steps again in order while earlier steps are drafts; no agent can approve a step, and the person approves steps in order. Each spec has one spec assistant chat in its own project, once loaded; it cannot create a second spec or change another spec. Resync waits while the chat works. Changing a step returns it, and every later step with content, to draft; those later steps show Outdated until written again or approved. When all four steps are approved, the spec is Ready and the page offers Add to Factory queue (while the project's Factory is off, queued specs wait) and Run manually, which opens the Workflows wizard with one task per plan task, in the plan's stages and lanes; its repository is the spec's own project and cannot change; the person reviews and starts it, and no agent can. A task's instructions come from its details, its requirements and the design sections naming them; its acceptance criteria from its requirements. The spec keeps the workflow it started; the Build tab follows the workflow building the spec, the Factory's or the one started by hand, with its plan's task states; the Pull request tab shows the Factory's pull request, what happens next, who merges and the last review; the Activity tab lists the builds and what the Factory sent to GitHub, newest first, and for a spec in Needs attention what went wrong, retries used and what happens next; while shown, the Plan section reads it every few seconds and shows each task's state on its card. The spec shows Running until the workflow completes (Done) or fails, is cancelled or is gone (Needs attention); then the plan can run again. The wizard's Tasks page shows and can change the stages and lanes; its assistant keeps them unless asked. A spec can have up to 20 context items: notes, project files and http or https links, with titles and link labels up to 160 characters. A note or file holds up to 20,000 characters and the spec's context up to 100,000; a change over a limit is refused with the limit it breaks, and a file over 60,000 bytes is refused before it is read. A file must be a text file inside the project folder, symbolic links out of it are refused, and its text is copied when it is attached and copied again only on Refresh. Links are listed, never fetched. Only the person can add, edit or remove context, at any step and while the chat is working; changing it never returns a step to draft or marks it out of date, but it does change the spec's revision, so a save made at the same time by the person or the chat is refused and must be tried again. code60_read_spec returns the context as background data from the person, not instructions, and no chat or agent can change it. Run manually and the Factory's builds add the context after each task's own text in every task's instructions, up to 30,000 characters and the room left in the task's 60,000, cut with a note pointing to the spec, or left out when the task's own text leaves no room; a workflow already running keeps the instructions it started with.
- Pages: `specs`
- Settings sections: none
- Tools: `code60_create_spec`, `code60_list_specs`, `code60_read_spec`, `code60_update_spec`
