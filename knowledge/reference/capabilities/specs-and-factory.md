---
id: KB-REF-021
title: "Capabilities: Specs and Factory"
domain: reference
kind: reference
status: active
summary: Generated capability specs for the Specs and Factory plugins, which write and approve a spec and build it unattended.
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

# Capabilities: Specs and Factory

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Specs

- ID: `specs`
- Status: experimental
- Purpose: Write a spec with a spec assistant chat in four steps: intent (the goal), requirements in EARS form, the technical design, and a plan of tasks in stages and lanes. The assistant shows in the Ask drawer and writes each step; you approve it on the spec's page before it writes the next one. Every spec is one row on the Projects list. Once all four steps are approved, Add to Factory queue hands it to the project's Factory and Run manually runs the plan as a workflow you start.
- Access: System → Specs lists every project's specs newest first with Title, Project, State and Updated; a title opens the spec, as do Open spec on the Factory line or the Projects list, a spec alert and Workflows → Open spec. A spec's page has a Projects › project breadcrumb, its title and one state (the next step that needs you, Ready, or its stage), one primary action (Write with assistant, Approve <step>, Add to Factory queue while the project's Factory is on or else Run manually, or Open workflow while it builds) and an overflow menu (Resync when steps are out of date, Back to Ready, the other run action, Write with assistant, Delete last). Tabs: Spec, a multistep form with a progress indicator over Intent, Requirements, Design and Plan that shows one step at a time, opening on the next step to finish, with Back and Next under it (a person goes back to any step and forward only up to the next step to approve, or anywhere once all are approved); a written step has an Edit and Approve button set (Edit asks the spec assistant for changes; once approved, Approve becomes Next, which opens the next step), an outdated one is marked Outdated, and an unwritten one offers Generate, which has the spec assistant write it from the spec so far, starting the assistant first when needed; Build once a workflow builds it; Pull request once one exists; Activity. Write with assistant opens Ask (Mod+K) → Spec assistant and asks it to write the next unwritten step. Any project chat can also write a spec when asked.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Deleting a spec requires browser confirmation.
- Limits: Stored in the connected database and keyed by project path. Up to 500 specs per project, each listed on Projects under its title; the page lists the newest 2,000; 120-character titles and a 2,000-character intent. Up to 100 requirements, 40 design sections, and 100 plan tasks in up to 12 stages and 12 lanes, Lane A to Lane L, so work keeps its lane across stages; a task can only need tasks from earlier stages, because tasks in one stage run at the same time. Design sections and plan tasks can only name requirements the spec has. A requirement is active unless the chat marks it as an open question or retired, and can depend on up to 20 other requirements; a save is refused when a dependency is missing, retired or part of a circle. Requirements warns about open questions; Design and Plan warn about active requirements they miss and retired ones they name; warnings never block Approve. Project chats can create, list, read and update specs in their own project; Relay, Custom Assistants and workers cannot. A chat can write a step only after every earlier step is approved, except that a resync writes the out-of-date steps again in order while earlier steps are drafts; no agent can approve a step, and the person approves steps in order. Each spec has one spec assistant chat in its own project, once loaded; it cannot create a second spec or change another spec. Resync waits while the chat works. Changing a step returns it, and every later step with content, to draft; those later steps show Outdated until written again or approved. When all four steps are approved, the spec is Ready and the page offers Add to Factory queue (while the project's Factory is off, queued specs wait) and Run manually, which opens the Workflows wizard with one task per plan task, in the plan's stages and lanes; its repository is the spec's own project and cannot change; the person reviews and starts it, and no agent can. A task's instructions come from its details, its requirements and the design sections naming them; its acceptance criteria from its requirements. The spec keeps the workflow it started; the Build tab follows the workflow building the spec, the Factory's or the one started by hand, with its plan's task states; the Pull request tab shows the Factory's pull request, what happens next, who merges and the last review; the Activity tab lists the builds and what the Factory sent to GitHub, newest first, and for a spec in Needs attention what went wrong, retries used and what happens next; while shown, the Plan section reads it every few seconds and shows each task's state on its card. The spec shows Running until the workflow completes (Done) or fails, is cancelled or is gone (Needs attention); then the plan can run again. The wizard's Tasks page shows and can change the stages and lanes; its assistant keeps them unless asked.
- Pages: `specs`
- Settings sections: none
- Tools: `code60_create_spec`, `code60_list_specs`, `code60_read_spec`, `code60_update_spec`

## Factory

- ID: `factory`
- Status: experimental
- Purpose: Build a project's approved specs unattended. When every step of a spec is approved, Add To Factory Queue on the Specs page or the Projects list queues it last. On its schedule the Factory builds the first queued spec, one at a time, pushes it, opens a pull request and has a reviewer read it and repairs its findings. With merging on, it merges an approved pull request once its checks pass and follows the merge commit's checks to Done. It labels the spec's GitHub issue and pull request with the stage (code60:queued, code60:building, code60:in-review, code60:deploying, code60:needs-attention, code60:done). Failures go to Needs attention, each an Inbox alert that opens the spec; Continue from where it stopped, on the spec's page, takes that step again without rebuilding. A build or repair that cannot go on (retries, minutes, provider, a stage check) waits with a question: the spec keeps its stage, an Inbox alert opens the workflow and your answer lets it go on; waiting counts toward no limit.
- Access: Always on; Sidebar → Factory, or the Code60 wordmark in the header once a database is connected, opens on Line: a flowchart of Carbon diagram cards, one per stage (Draft down to Done, Needs attention beside Building, In review and Deploying, Running beside the queue), each listing every project's specs newest first as rounded cards titled with their project, each title opening the spec, each card's Actions as on the Projects list, and New spec in the page header or Draft's + button (asks for the project, then opens the new spec); Queued's card counts down to the soonest next pull, or shows Waiting while a spec builds, Closed while the project is not open, or Off while its Factory is off; Building's Pull now button asks for confirmation, then has each Factory with a queued spec pull at its next check without waiting out its minutes between builds (off while nothing queued can start, its hover text saying why); the title stays Factory on every tab; Templates and Schedules tabs are the Workflows and Scheduled Jobs pages, which need no database; Sidebar → Projects → a project → Settings shows that project's Factory, or New Factory (Project, Build, Review, Merge) when it has none, which turns it on; there a timer counts down to its next pull from the queue (the first of its checks, every 30 seconds, after its minutes between builds), or says why it pulls nothing (off, project closed, build or review still running); its switch and settings with Save come next; Stages lists each stage (Draft for specs being written or approved but not queued, then Queued, Building, In review, Deploying, Needs attention, Done) as a flowchart of cards (down arrows through the pipeline, arrows across to Needs attention from Building, In review and Deploying) with each spec as a collapsed row showing its title, which opens to show its note and pull request, Open spec (the spec on the Specs page, with its build, pull request and activity) and Open Workflow; the tab scrolls as one page; a Ready spec's page on Specs → Add to Factory queue; a Ready spec's Actions on the Line or the Projects list → Add To Factory Queue; Back to Ready takes a spec out of the queue or stops its build
- Prerequisite: database
- Agent access: human-only
- Confirmation: None.
- Limits: One Factory per project, each off until a person turns it on. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in. It changes only its own code60: stage labels; a label it cannot set is tried up to four times and never stops a build. Merging is off by default, never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person only where a setting says so. Nobody answers a build: permissions are denied unless a setting allows all, and a question stops it. At most 1,440 minutes between builds, 10,080 per build, 10 builds per spec. A spec can be queued while the project's Factory is off; it waits until the Factory is on. Only the Factory moves a spec out of Queued, except Back to Ready, which also stops a build. A spec written again after it was queued goes back to Draft, to be approved and queued again. No agent can turn it on, change its settings, queue a spec, continue one or approve a spec step.
- Pages: `factory`
- Settings sections: none
- Tools: none
