---
id: KB-ARCH-020
title: "ADR: No Selected Project"
domain: architecture
kind: adr
status: active
summary: Every known project has equal footing; Code60 has no selected or open project, loads a project's runtime on demand, keeps view state in the browser, and pages list all projects with a filter.
updated: 2026-12-12
code_refs:
  - src/application/project-host.ts
  - src/application/projects.ts
  - src/application/controller.ts
  - src/application/host-snapshots.ts
  - src/application/host-chats.ts
  - src/bridge/projects.ts
  - src/bridge/project-identity.ts
  - src/renderer/scoped-details.ts
  - src/renderer/plugins/projects.tsx
related:
  - KB-ARCH-013
  - KB-ARCH-016
  - KB-ARCH-019
tags:
  - adr
  - projects
  - multi-project
  - renderer
---

# ADR: No Selected Project

Status: active, accepted 2026-12-10. Implemented on `main` as of 2026-12-12, except for the items the plan lists as remaining; the phases are in [no-selected-project-plan.md](../../../ad-hoc-plans/no-selected-project-plan.md).

## 1. Context and motivation

Since PR #160 several projects can run at once: every backend operation names its project, and an unscoped read throws (`ProjectHost.current`). What Code60 shows and many defaults still revolve around one project:

- The whole UI snapshot is built inside the selected project (`host-snapshots.ts`, `snapshot()`); other projects appear as summaries in `openProjects`. The browser reads `projectInstanceId` in 17 renderer files.
- Opening a chat, a worker, a search result or a folder selects its project on the backend (`controller.ts` `selectProject`, `host-chats.ts` chat `select`/`new`). The chat's Files, Changes and Git panels follow that selection, not the chat's own project.
- Hidden defaults remain: `ProjectHost.implied()` and `scopeOrSelected`, run-id lookup that prefers the selected project, a file view limited to it, logs "current" scope, the GitHub default repository, and new reviews attributed to the project's current chat.
- A recent project must be opened before chats, workers or terminals work in it; plugins already reach recent projects by path.

So features inherit whichever project is selected. Issue #613, a workflow started from a spec that can run in another repository, is one symptom.

## 2. Decision

### 2.1 Known projects with a stable id

A known project is a row in `code60_projects` with a persisted opaque `id` (schema migration, existing rows backfilled). The browser names a project only by this id and `databaseEpoch`. Forget deletes the row, so adding the folder again mints a new id and never revives old work. Runtime instance ids become backend-only.

### 2.2 Runtimes load on demand

There is no open or recent state. `ensure(id)` loads a project's runtime when an action, detail subscription, terminal or Factory step needs it, and returns a lease. A runtime unloads, least recently used first within the existing cap of 64, only when it holds no leases and no live work: batches, chat processes, terminals, detail subscribers, git, review or memory work, or an enabled Factory. Unloading is a `remove()`, so instance and epoch fencing (`assertCurrent`) keep their meaning. The saved list of open projects restored at startup is retired.

### 2.3 Chats are listed without a runtime

A chat index reads saved chats with the read-only `ChatStore` load that Search already uses, so the chat list covers every known project without loading runtimes or spawning git. Startup indexes the most recent projects with limited concurrency and the rest when their group is expanded.

### 2.4 View state lives in the browser

Which chat is shown, and which projects a page filters on, are browser state. The backend serves per-project and per-chat detail subscriptions, which already exist, and a project's pollers run while it has subscribers. Chat panels take their project from `chat.projectId`. A chat `open` action loads history and records recency with no view effect. The snapshot loses `chat`, `directory`, `projectInstanceId` and every field scoped to the selected project; `relaySelected` and `conversations.current` stop being view state. Every command names its project and, where it acts on one, its chat.

### 2.5 Pages list every project

Pages that showed one project (Specs, Factory, Project Tasks, OpenSpec, Sessions, Worktrees, Logs, Events, Messages, Polling, Configurations, Episodic Memory) list all projects with a project column and a filter. Creating an item asks for its project and the item keeps it. A workflow started from a spec is pinned to the spec's repository.

### 2.6 Factory and project actions

An enabled Factory keeps its project's runtime loaded. Turning the Factory off, or forgetting the project, stops it. "Close project" splits into **Stop project work** (the existing stop) and **Forget** (the existing remove); no closed state remains.

### 2.7 Security stipulations to amend

Each lands in `SECURITY.md` with the phase that changes the behavior (`CON-4.1.3`):

- `SEC-4.5.8`: the browser names a project by its known-project id and database epoch; the backend refuses ids that are not known in the current database and discards a read whose project is forgotten or whose database is replaced while it runs.
- `SEC-4.5.6`: the repository comes from a known project's `origin` remote.
- `SEC-2.3.5`, `SEC-2.3.7`: the Factory stops when turned off or when its project is forgotten.

### 2.8 Alternatives not chosen

- **Keep open projects as a load control and remove only the selection.** Rejected: projects would still split into usable and inert, which is the inequality this decision removes.
- **A per-page project picker.** Rejected: each page would still show one project at a time and need a default.
- **Load every known project at startup.** Rejected: loading marks interrupted runs and spawns git per project; the chat index covers listing at a fraction of the cost.

## 3. Tradeoffs

### 3.1 Pros

- Items carry their project, so no action can land in the wrong project because of what is on screen.
- Work in any project starts without an Open step, and the browser shows several projects side by side.
- Background cost follows use: idle projects hold no runtime.

### 3.2 Cons

- A large change across contracts, application, gateway and renderer, delivered in several pull requests.
- The legacy single-project backend mode, still used by many tests, must be retired first.
- The chat list and snapshot can grow with hundreds of projects and may need paging per project group.

## 4. Verification and code boundaries

- No module boundary changes; `test/boundaries.test.ts` is unchanged.
- `ProjectHost` loses `select`, `selected`, `scopeOrSelected` and `implied`; a guard test fails if they, or `projectInstanceId`, return.
- Tests cover: a reloaded runtime never revives a chat generation; a leased read survives an idle unload; forgetting and re-adding a folder gives a new id; a workflow started from a spec records the spec's repository.
- Model-facing text that says "the open project" changes to "this chat's project"; catalogued prompts are re-evaluated under `KB-GOV-005`.
