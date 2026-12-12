---
id: KB-REF-020
title: "Capabilities: Plugins"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Settings → Plugins, which switches first-party plugins on and off (KB-ARCH-016), and the Project Tasks and OpenSpec plugins. Specs and Factory are in KB-REF-021.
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
- Purpose: Track tasks for each project the database knows, loaded or not, with a name, description, custom tags and a column (Backlog, Ready, In-Progress and Done by default, or columns you add, rename, reorder or delete) in a kanban board or a list.
- Access: Sidebar → Projects; Project picks the board's project or filters the list; New task (asks for the project when listing all); click a task card or row (or Enter on a card) for details; task card or row → More actions → Edit, Move up, down, to top or to bottom (board only), Move to <status> or Delete; drag a card to a position in any column; Alt+Arrow keys on a focused card; Tags field in the editor (Enter or comma adds a tag); New column at the end of the board; column heading → More actions → Rename, Move left, Move right or Delete
- Prerequisite: database
- Agent access: human-only
- Confirmation: Deleting a task or a column requires browser confirmation.
- Limits: Stored in the connected database by project path, so tasks outlast closing a project. Up to 500 tasks per project, 200-character single-line names, 10,000-character descriptions and 10 tags of up to 32 characters per task. Up to 12 columns per project with 40-character unique names; the last column cannot be deleted; deleting a column moves its tasks to the bottom of the column before it (after it, for the first). The board shows one project, the active one by default. The list starts on all projects' tasks with a Project column, newest project first, up to 5,000 tasks; whole projects past that are left out and counted. Tasks are editable without opening their project; a forgotten project's tasks are hidden until it is added again. This browser remembers Kanban or List. Column order is saved; new tasks, and tasks moved to another column, go to the top. The list sorts by project, column, then that order. Details are read-only; Edit opens the editor. Stale edits are refused. While a project's Factory is on, only the Factory changes or fills its columns. No agent or MCP access.
- Pages: `projects`
- Settings sections: none
- Tools: none

## OpenSpec

- ID: `openspec`
- Status: shipped
- Purpose: Browse a project's OpenSpec folder: active changes with task progress, each change's proposal, design, tasks and spec deltas, the main specs with their requirements and scenarios, and archived changes. Validate, archive and create changes with your own openspec command.
- Access: Sidebar → Apps → OpenSpec; Project shows every project's folder or one; choose Changes, Specs or Archive; select a change or spec for its details; New change (asks for the project when every project is shown); a change's Validate or Archive; More actions → Refresh or Validate all (one project)
- Prerequisite: database
- Agent access: human-only
- Confirmation: Archiving a change requires browser confirmation.
- Limits: Reads the openspec folder of any project the database knows, the same projects Projects lists; a worktree opened as a project shows that worktree's copy. With every project shown, it reads four folders at a time, lists each project's items under its name and leaves out projects without a folder. Browsing never changes files. Symbolic links are not followed. Files over 256 KB are skipped and each list stops at 500 entries. Markdown is shown without raw HTML or remote images, and links open only after browser confirmation. The view does not watch files; use Refresh after editing them. Validate, Archive and New change run the openspec command found on PATH in the project folder (tested with 1.14.2; Code60 never installs it), one at a time, for up to 60 seconds each, with telemetry turned off; without it they stay disabled with install instructions. Archive moves the change to changes/archive and applies its spec changes to the main specs. No agent or MCP access.
- Pages: `openspec`
- Settings sections: none
- Tools: none
