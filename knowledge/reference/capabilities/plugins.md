---
id: KB-REF-020
title: "Capabilities: Plugins"
domain: reference
kind: reference
status: active
summary: Projects and New spec, including pending context. Specs are in KB-REF-021 and Factory in KB-REF-024.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - plugins
  - reference
---

# Capabilities: Plugins

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Projects

- ID: `project-tasks`
- Status: shipped
- Purpose: Track the work of each project the database knows, loaded or not, as a list of specs with a name, tags and a status. A spec is the unit of work; the tasks of its plan are its steps. Create specs from the list, Factory or a chat. Deleting a spec removes it everywhere. The status follows the spec and the work: Draft, Ready, Queued, Building, In review, Deploying, Running, Needs attention and Done.
- Access: Sidebar → Projects shows one project, the first known project until Project chooses another, in tabs that stay as the project changes: Specs lists its specs; Pull requests lists its open pull requests with checks, then merged ones newest first, and Issues its open issues, each title linking to GitHub, read only while shown; an issue's Actions → Make spec creates a spec from it and opens it, or Open spec once it has one; Chats lists its chats (open projects only), a row opening the chat; Settings holds its Factory, or New Factory when it has none; on Specs, New spec opens the draft in a dialog after creation. Close the dialog to return to Projects. Before Create, add optional notes, project files and web links alongside the description. Review, edit or remove pending items, or cancel to discard the draft. On the Factory line, changing projects requires confirming, replacing or removing each file. Click a row for details; a row's Actions → Edit, Open spec, Add to Factory queue (Ready), Back to Ready, Mark done, Move up, down, to top or to bottom (Queued only) or Delete; Tags field in the editor (Enter or comma adds a tag); every project's specs, with the same Actions and New spec, are on Factory → Line
- Prerequisite: database
- Agent access: human-only
- Confirmation: Deleting a spec requires browser confirmation.
- Limits: Stored in the connected database by project path, so specs outlast closing a project. Up to 500 specs per project, 120-character single-line names (the spec's title), a 2,000-character description that becomes the new spec's intent, and 10 tags of up to 32 characters per spec. The Line reads every project's specs, newest project first, up to 5,000 specs; whole projects past that are left out and counted. Specs are editable without opening their project; a forgotten project's specs are hidden until it is added again. Make spec names the spec for the issue's title and starts its intent from the issue's body, cut to 2,000 characters, read from GitHub only while the project is open (otherwise the title alone); the spec keeps the issue's number, and an issue has one spec per project. A new spec starts in Draft. Approving every step moves it to Ready; a chat writing a step again moves a Ready, Queued, Needs attention or Done spec back to Draft. Add to Factory queue puts it at the end of Queued; a spec whose plan an earlier version ran by hand shows Running until that workflow completes (Done) or fails, is cancelled or is gone (Needs attention). Back to Ready takes a spec out of the queue and stops the Factory's work on it. Only the Factory moves specs into Building, In review and Deploying. The list sorts by status, then queue order. Details are read-only; Edit opens the editor. Stale edits are refused. No agent or MCP access.
- Pages: `projects`
- Settings sections: none
- Tools: none
