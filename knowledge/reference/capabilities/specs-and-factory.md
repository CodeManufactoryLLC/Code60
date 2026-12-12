---
id: KB-REF-021
title: "Capabilities: Specs and Factory"
domain: reference
kind: reference
status: active
summary: Generated capability specs for the Specs and Factory plugins, which write and approve a spec and build it unattended (KB-ARCH-019).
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
- Purpose: Write a spec with a spec assistant chat in four steps: intent (the goal), requirements in EARS form, the technical design, and a plan of tasks in stages and lanes. The chat sits beside the spec on the Specs page and writes each step; you approve it on the Specs page before the chat writes the next one.
- Access: Sidebar → Apps → Specs lists every project's specs by project; Project filters them; New (asking which project when several are shown), then describe the idea in the form or in the spec assistant chat on the left; Spec picker to open a spec and its chat; Start spec chat for a spec without one; choose Intent, Requirements, Design or Plan in the step tracker; Write <step> or Ask for changes sends a request to the chat; Approve on a draft step; Resync asks the chat to write every step marked out of date again; Delete, beside New, removes the open spec. Any project chat can also write a spec when asked.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Deleting a spec requires browser confirmation.
- Limits: Stored in the connected database and keyed by project path. Up to 200 specs per project; the page lists the newest 2,000; 120-character titles and a 2,000-character intent. Up to 100 requirements, 40 design sections, and 100 plan tasks in up to 12 stages and 12 lanes, Lane A to Lane L, so work keeps its lane across stages; a task can only need tasks from earlier stages, because tasks in one stage run at the same time. Design sections and plan tasks can only name requirements the spec has. A requirement is active unless the chat marks it as an open question or retired, and can depend on up to 20 other requirements; a save is refused when a dependency is missing, retired or part of a circle. Requirements warns about open questions; Design and Plan warn about active requirements they miss and retired ones they name; warnings never block Approve. Project chats can create, list, read and update specs in their own project; Relay, Custom Assistants and workers cannot. A chat can write a step only after every earlier step is approved, except that a resync writes the out-of-date steps again in order while earlier steps are drafts; no agent can approve a step, and the person approves steps in order. Each spec has one spec assistant chat in its own project, once loaded; it cannot create a second spec or change another spec. Step controls wait while the chat works. Changing a step returns it, and every later step with content, to draft; those later steps warn on their tab until written again or approved. When all four steps are approved, Run plan on the Plan tab opens the Workflows wizard with one task per plan task, in the plan's stages and lanes; its repository is the spec's own project and cannot change; the person reviews and starts it, and no agent can. A task's instructions come from its details, its requirements and the design sections naming them; its acceptance criteria from its requirements. The spec keeps the workflow it started; while shown, the Plan tab reads it every few seconds, shows each task's state on its card and links to it. Once that workflow ends or is gone, the plan can run again. The wizard's Tasks page shows and can change the stages and lanes; its assistant keeps them unless asked.
- Pages: `specs`
- Settings sections: none
- Tools: `code60_create_spec`, `code60_list_specs`, `code60_read_spec`, `code60_update_spec`

## Factory

- ID: `factory`
- Status: experimental
- Purpose: Build a project's approved specs unattended. Six of every board's fixed columns are its own (Spec to Needs attention). Write spec on a task creates its spec; approving the last step queues the task. On its schedule it builds the first queued task, one at a time, pushes it, opens a pull request and has a reviewer read it and repairs its findings. With merging on, it merges an approved pull request once its checks pass and follows the merge commit's checks to Done. Failures go to Needs attention.
- Access: Settings → Plugins → Factory to show the page; Sidebar → Apps → Factory; a card for each project's Factory shows whether it is on and how many tasks need attention; New Factory sets one up in four steps (Project, Build, Review, Merge) and turns it on; a card's gear opens its settings and Factory switch in a dialog; Help sits below the cards; Sidebar → Projects → a task's More actions → Write spec
- Prerequisite: database
- Agent access: human-only
- Confirmation: None.
- Limits: One Factory per project, off by default. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in. Merging is off by default, never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person. Nobody answers a build: permissions are denied unless a setting allows all, and a question stops it. At most 1,440 minutes between builds, 10,080 per build, 10 builds per spec. While on, a person cannot move or create a task in its columns; moving a task out stops its work. A changed spec needs approval again. No agent can turn it on, change its settings, queue a task or approve a spec step.
- Pages: `factory`
- Settings sections: none
- Tools: none
