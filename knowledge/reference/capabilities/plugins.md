---
id: KB-REF-020
title: "Capabilities: Plugins"
domain: reference
kind: reference
status: active
summary: Workstreams with their Work Owner, tasks and files, and Projects and New spec with pending context. Specs are in KB-REF-021 and Factory in KB-REF-024.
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

## Workstreams

- ID: `workstreams`
- Status: shipped
- Purpose: A lasting body of work in one project, run by one Work Owner agent. The Work Owner decides how work is split, starts subagents, and keeps tasks and files in a private workspace folder. The person can edit a task or a file directly, message any subagent, and approve, disagree with or ask for changes to a file the Work Owner shows. The Work Owner can have a branch reviewed independently, push it, open and update its pull request, and merge it. The person sets how far agents go without asking and how many hours they may work per day.
- Access: Chats → Create Workstream; a workstream's row in Chat History opens its agents, tasks, pull requests and workspace; Actions → Limits; its Work Owner → code60_tasks, code60_workspace, code60_ask_person, code60_deliver, code60_review and code60_dispatch_agent with workstreamTask
- Prerequisite: git
- Agent access: existing-tools
- Confirmation: Creating, renaming and editing need no confirmation. Delivery past the limit asks first. Archive closes the Work Owner and stops its subagents; files, tasks and branches are kept, and the workstream can be opened again.
- Limits: Only a workstream's own Work Owner has these tools. Relay, Custom Assistants, workers and other chats are refused. Subagents work on their own branches and Code60 never merges them into the project folder. Delivery needs the GitHub sign-in and a github.com origin, sends only code60/ branches and never forces a push. Actions past the limit wait for the person, one confirmation each; the default is up to a pull request. A pull request the workstream did not make always needs confirmation. After a restart or a missing answer Code60 reads GitHub before it sends anything again. The daily limit counts turns and reviews since local midnight, for the Work Owner and its subagents together; at the limit no turn starts by itself, and the person is still answered. An agent with a shell could still use the person's own GitHub sign-in, so branch protection on GitHub is the firm way to stop a merge. The workspace is outside the project's repository, beside the Code60 database, so the database must be outside the project. An edit based on an older version of a task or file is refused. At most 1,000 tasks of a workstream are read, and a task has at most 100 steps.
- Pages: none
- Settings sections: none
- Tools: `code60_tasks`, `code60_workspace`, `code60_ask_person`, `code60_deliver`, `code60_review`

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
