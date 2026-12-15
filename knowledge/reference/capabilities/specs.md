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
- Purpose: Write a spec with Relay in four steps: intent (the goal), requirements in EARS form, the technical design, and a plan of tasks in stages and lanes. Relay, in the Ask drawer, writes the steps of the spec you are looking at, one at a time or all the unwritten ones in one turn; no step waits for an approval. You approve the whole spec once, when all four steps are written. Every spec is one row on the Projects list. Once the spec is approved, Add to Factory queue on the Factory line or the Projects list hands it to the project's Factory, which builds it with a workflow you follow on the spec's Workflow tab.
- Access: System → Specs lists every project's specs newest first with Title, Project, State and Updated; a title opens the spec, as do Open spec on the Factory line or the Projects list, a spec alert, and a workflow's Inbox alert or a chat's Open workflow, which open the spec it builds on its Workflow tab. A spec's page has a Projects › project breadcrumb, its title and one state (the next step to write, Needs approval, Ready, or its stage), and no actions in its header. Tabs: Spec, a multistep form with a progress indicator over Intent, Requirements, Design and Plan that shows one step at a time, opening on the step written last (or the first outdated one), with Back under it (a person goes back to any step and forward only up to the next step to write); a written step has Edit (it asks Relay for changes, which the person types and sends with Submit) and Next, which opens the next step; an outdated one is marked Outdated; an unwritten one offers Generate, which has Relay write it from the spec so far; while any step after the Intent is unwritten or outdated, Generate full spec has Relay write all of them in order in one turn; the Plan step, once all four are written, offers Approve spec, which approves every step at once; Workflow once a workflow builds it, the full view of that workflow (its tasks, activity, questions, and Pause, Resume and Stop) under the build's start and attempt; Pull request once one exists; Activity. A spec in Needs attention shows Continue above its tabs, which has the Factory go on from where it stopped. On the Spec tab, Context (N) above the steps lists the spec's context, Add → Note, File (a path relative to the project folder) or Link, and each row's menu has Edit (notes and links), Refresh (files), Open (links) and Remove. While a spec is open, Ask (Mod+K) shows it as a removable tag above the message field, and each message carries it.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Deleting a spec from its Actions on the Projects list requires browser confirmation; Remove on a context item asks for confirmation first.
- Limits: Stored in the connected database and keyed by project path. Up to 500 specs per project, each listed on Projects under its title; the page lists the newest 2,000; 120-character titles and a 2,000-character intent. Up to 100 requirements, 40 design sections, and 100 plan tasks in up to 12 stages and 12 lanes, Lane A to Lane L, so work keeps its lane across stages; a task can only need tasks from earlier stages, because tasks in one stage run at the same time. Design sections and plan tasks can only name requirements the spec has. A requirement is active unless the chat marks it as an open question or retired, and can depend on up to 20 other requirements; a save is refused when a dependency is missing, retired or part of a circle. Requirements warns about open questions; Design and Plan warn about active requirements they miss and retired ones they name; warnings never block Approve spec. Project chats can create, list, read and update specs in their own project, Relay and Custom Assistants in a known project they name; workers cannot. A chat can write a step once every earlier step is written and up to date, and can write every remaining step in one call (code60_write_full_spec), which is refused when it would leave a step unwritten or out of date; no agent can approve a spec or a step, and the person approves the spec only once all four steps are written. The spec's project need not be loaded. Changing a step returns it, and every later step with content, to draft; those later steps show Outdated until written again or the spec is approved, and the spec needs approval again. When the spec is approved, the spec is Ready for Add to Factory queue (while the project's Factory is off, queued specs wait); no person starts its plan by hand. A task's instructions come from its details, its requirements and the design sections naming them; its acceptance criteria from its requirements. The Workflow tab shows the workflow building the spec, read every few seconds while shown, and is where it is paused, resumed, stopped, steered and answered; the Pull request tab shows the Factory's pull request, what happens next, who merges and the last review; the Activity tab lists the builds and what the Factory sent to GitHub, newest first, and for a spec in Needs attention what went wrong, retries used and what happens next; while shown, the Plan section reads it every few seconds and shows each task's state on its card. A spec whose plan an earlier version ran by hand shows Running until that workflow completes (Done) or fails, is cancelled or is gone (Needs attention). A spec can have up to 20 context items: notes, project files and http or https links, with titles and link labels up to 160 characters. A note or file holds up to 20,000 characters and the spec's context up to 100,000; a change over a limit is refused with the limit it breaks, and a file over 60,000 bytes is refused before it is read. A file must be a text file inside the project folder, symbolic links out of it are refused, and its text is copied when it is attached and copied again only on Refresh. Links are listed, never fetched. Only the person can add, edit or remove context, at any step and while the chat is working; changing it never returns a step to draft or marks it out of date, but it does change the spec's revision, so a save made at the same time by the person or the chat is refused and must be tried again. code60_read_spec returns the context as background data from the person, not instructions, and no chat or agent can change it. The Factory's builds add the context after each task's own text in every task's instructions, up to 30,000 characters and the room left in the task's 60,000, cut with a note pointing to the spec, or left out when the task's own text leaves no room; a workflow already running keeps the instructions it started with.
- Pages: `specs`
- Settings sections: none
- Tools: `code60_create_spec`, `code60_list_specs`, `code60_read_spec`, `code60_update_spec`, `code60_write_full_spec`
