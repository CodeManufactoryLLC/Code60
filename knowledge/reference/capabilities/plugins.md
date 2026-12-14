---
id: KB-REF-020
title: "Capabilities: Plugins"
domain: reference
kind: reference
status: active
summary: Generated capability specs for Settings → Plugins, which switches optional first-party plugins on and off, and the Projects and OpenSpec plugins. Specs and Factory are in KB-REF-021.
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
- Purpose: Turn optional first-party plugins on or off. Plugins are features built into Code60 that can be switched off as a unit; Projects, Specs and Factory are the core of Code60 and are always on.
- Access: Settings → Plugins → the switch beside each optional plugin
- Prerequisite: none
- Agent access: human-only
- Confirmation: Existing permissions apply.
- Limits: Lists every optional plugin that ships with this version of Code60 (OpenSpec); Code60 does not install plugins from anywhere else. Projects, Specs, Factory are always on: a choice saved to turn one off before it became part of the core is ignored, and turning one off is refused. Choices are saved in the desktop preferences, not the database, so they apply to every database. A switched-off plugin's page leaves the sidebar, Home and Commands, and its requests are refused; its saved data stays in the database and returns when it is switched on again. No agent or MCP access.
- Pages: none
- Settings sections: `plugins`
- Tools: none

## Projects

- ID: `project-tasks`
- Status: shipped
- Purpose: Track the work of each project the database knows, loaded or not, as a list of specs with a name, tags and a status. A spec is the unit of work; the tasks of its plan are its steps. New spec on the list creates a spec, as does a spec written on the Specs page or by a chat, and deleting it removes it everywhere. The status follows the spec and the work: Draft, Ready, Queued, Building, In review, Deploying, Running, Needs attention and Done.
<<<<<<< HEAD
- Access: Sidebar → Projects shows one project, the first known project until Project chooses another, in tabs that stay as the project changes: Specs lists its specs; Pull requests lists its open pull requests with checks, then merged ones newest first, and Issues its open issues, each title linking to GitHub, read only while shown; an issue's Actions → Make spec creates a spec from it and opens it, or Open spec once it has one; Chats lists its chats (open projects only), a row opening the chat; Settings holds its Factory, or New Factory when it has none; on Specs, New spec creates the spec and opens it; click a row for details; a row's Actions → Edit, Open spec, Add To Factory Queue (Ready), Run Manually (Ready, Needs attention, Done), Back to Ready, Mark done, Move up, down, to top or to bottom (Queued only) or Delete; Tags field in the editor (Enter or comma adds a tag); every project's specs, with the same Actions and New spec, are on Factory → Line
=======
- Access: Sidebar → Projects shows one project, the first known project until Project chooses another, in tabs that stay as the project changes: Specs lists its specs; Pull requests lists its open pull requests with checks, then merged ones newest first, and Issues its open issues, each title linking to GitHub, read only while shown; Chats lists its chats (open projects only), a row opening the chat; Settings holds its Factory, or New Factory when it has none; on Specs, New spec creates the spec and opens it; click a row for details; a row's Actions → Edit, Open spec, Add To Factory Queue (Ready), Run Manually (Ready, Needs attention, Done), Back to Ready, Mark done, Move up, down, to top or to bottom (Queued only) or Delete; Tags field in the editor (Enter or comma adds a tag); every project's specs, with the same Actions and New spec, are on Factory → Line
>>>>>>> fd27725bd39ec9bbf4e18d90baa692d59a212906
- Prerequisite: database
- Agent access: human-only
- Confirmation: Deleting a spec requires browser confirmation.
- Limits: Stored in the connected database by project path, so specs outlast closing a project. Up to 500 specs per project, 120-character single-line names (the spec's title), a 2,000-character description that becomes the new spec's intent, and 10 tags of up to 32 characters per spec. The Line reads every project's specs, newest project first, up to 5,000 specs; whole projects past that are left out and counted. Specs are editable without opening their project; a forgotten project's specs are hidden until it is added again. Make spec names the spec for the issue's title and starts its intent from the issue's body, cut to 2,000 characters, read from GitHub only while the project is open (otherwise the title alone); the spec keeps the issue's number, and an issue has one spec per project. A new spec starts in Draft. Approving every step moves it to Ready; a chat writing a step again moves a Ready, Queued, Needs attention or Done spec back to Draft. Add To Factory Queue puts it at the end of Queued; Run Manually opens the Workflows wizard and the spec shows Running until that workflow completes (Done) or fails, is cancelled or is gone (Needs attention). Back to Ready takes a spec out of the queue and stops the Factory's work on it. Only the Factory moves specs into Building, In review and Deploying. The list sorts by status, then queue order. Details are read-only; Edit opens the editor. Stale edits are refused. No agent or MCP access.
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
