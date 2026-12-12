---
id: KB-REF-020
title: "Capabilities: Plugins"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Settings → Plugins, which switches first-party plugins on and off (KB-ARCH-016), and the Project Tasks, OpenSpec, Specs and Factory plugins.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - plugins
  - settings
  - reference
---

# Capabilities: Plugins

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Plugins

- ID: `plugins`
- Status: shipped
- Purpose: Turn first-party plugins on or off. Plugins are features built into Code60 that can be switched off as a unit.
- Access: Settings → Plugins → the switch beside each plugin
- Prerequisite: none
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: Lists every plugin that ships with this version of Code60 (Project Tasks, OpenSpec, Specs, Factory); Code60 does not install plugins from anywhere else. Choices are saved in the desktop preferences, not the database, so they apply to every database. A switched-off plugin's page leaves the sidebar, Home and Commands, and its requests are refused; its saved data stays in the database and returns when it is switched on again. No agent or MCP access.
- Pages: none
- Settings sections: `plugins`
- Tools: none

## Project Tasks

- ID: `project-tasks`
- Status: shipped
- Purpose: Track tasks for each open or recent project with a name, description, custom tags and a column (Backlog, Ready, In-Progress and Done by default, or columns you add, rename, reorder or delete) in a kanban board or a list.
- Access: Sidebar → Projects; New task; click a task card or row (or press Enter on a card) for its details panel; task card or row → More actions → Edit, Move up, Move down, Move to top, Move to bottom (board only), Move to <status> or Delete; drag a card to a position in any column; Alt+Arrow keys on a focused card; Tags field in the task editor (Enter or comma adds a tag); New column at the end of the board; column heading → More actions → Rename, Move left, Move right or Delete
- Prerequisite: database
- Agent access: human-only
- Confirmation: Deleting a task or a column requires browser confirmation.
- Limits: Stored in the connected database and keyed by project path, so tasks remain when a project is closed or removed from recent projects. Up to 500 tasks per project, 200-character single-line names, 10,000-character descriptions and 10 tags of up to 32 characters per task. Up to 12 columns per project with 40-character unique names; the last column cannot be deleted, and deleting a column moves its tasks to the bottom of the column before it (or after it, for the first column). Shows the active project's tasks. When there is more than one project, a picker lists open projects, then recent projects that are not open; a recent project's tasks can be edited without opening it, and a project removed from recent projects is hidden until it is opened again. The Kanban or List choice is remembered in this browser. Each column's order is saved; new tasks and tasks moved to another column by menu, keyboard or edit go to the top. The List view sorts by column, then by that order. The details panel is read-only, with Edit for the editor. Stale edits are refused. While a project's Factory is on, only the Factory changes or fills its columns. No agent or MCP access.
- Pages: `projects`
- Settings sections: none
- Tools: none

## OpenSpec

- ID: `openspec`
- Status: shipped
- Purpose: Browse a project's OpenSpec folder: active changes with task progress, each change's proposal, design, tasks and spec deltas, the main specs with their requirements and scenarios, and archived changes. Validate, archive and create changes with your own openspec command.
- Access: Sidebar → Apps → OpenSpec; choose Changes, Specs or Archive; select a change or spec for its details; New change; a change's Validate or Archive; More actions → Refresh or Validate all
- Prerequisite: database
- Agent access: human-only
- Confirmation: Archiving a change requires browser confirmation.
- Limits: Reads the openspec folder of an open or recent project, the same projects Projects lists; a worktree opened as a project shows that worktree's copy. Browsing never changes files. Symbolic links are not followed. Files over 256 KB are skipped and each list stops at 500 entries. Markdown is shown without raw HTML or remote images, and links open only after browser confirmation. The view does not watch files; use Refresh after editing them. Validate, Archive and New change run the openspec command found on PATH in the project folder (tested with 1.14.2; Code60 never installs it), one at a time, for up to 60 seconds each, with telemetry turned off; without it they stay disabled with install instructions. Archive moves the change to changes/archive and applies its spec changes to the main specs. No agent or MCP access.
- Pages: `openspec`
- Settings sections: none
- Tools: none

## Specs

- ID: `specs`
- Status: experimental
- Purpose: Write a spec with a spec assistant chat in four steps: intent (the goal), requirements in EARS form, the technical design, and a plan of tasks in stages and lanes. The chat sits beside the spec on the Specs page and writes each step; you approve it on the Specs page before the chat writes the next one.
- Access: Sidebar → Apps → Specs; New, then describe the idea in the form or in the spec assistant chat on the left; Spec picker to open a spec and its chat; Start spec chat for a spec without one; choose Intent, Requirements, Design or Plan in the step tracker; Write <step> or Ask for changes sends a request to the chat; Approve on a draft step; Resync asks the chat to write every step marked out of date again; Delete, beside New, removes the open spec. Any project chat can also write a spec when asked.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: Deleting a spec requires browser confirmation.
- Limits: Stored in the connected database and keyed by project path. Up to 200 specs per project, 120-character titles and a 2,000-character intent. Up to 100 requirements, 40 design sections, and 100 plan tasks in up to 12 stages and 12 lanes, named Lane A to Lane L so a line of work keeps its lane across stages; a task can only need tasks from earlier stages, because tasks in one stage run at the same time. Design sections and plan tasks can only name requirements the spec has. A requirement is active unless the chat marks it as an open question or retired, and can depend on up to 20 other requirements; a save is refused when a dependency is missing, retired or part of a circle. The Requirements step warns about open questions, and the Design and Plan steps warn about active requirements they do not cover and retired ones they still name; the warnings never block Approve. Project chats can create, list, read and update specs in their own project; Relay, Custom Assistants and workers cannot. A chat can write a step only after every earlier step is approved, except that a resync writes the out-of-date steps again in order while earlier steps are drafts; no agent can approve a step, and the person approves steps in order. Each spec has one spec assistant chat in the project open in Code60; it cannot create a second spec or change another spec. The step controls wait while the chat is working. Changing a step returns it to draft, and returns every later step that has content to draft with a warning on its tab until it is written again or approved. When all four steps are approved, Run plan on the Plan tab opens the Workflows wizard with one task per plan task, in the plan's stages and lanes; its repository is the spec's own project and cannot change; the person reviews and starts it, and no agent can. A task's instructions come from its details, its requirements and the design sections that name them, and its acceptance criteria come from its requirements. The spec keeps the workflow it started; while the page is shown the Plan tab reads it every few seconds, shows each task's state on its card, and links to the workflow. When that workflow has ended or no longer exists, the plan can be run again. The wizard's Tasks page shows the stages and lanes and can change them, and its assistant keeps them unless asked to change them.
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
