---
id: KB-ARCH-016
title: "ADR: Build-Time Plugin Seam"
domain: architecture
kind: adr
status: active
summary: Features can be packaged as first-party plugins that live in this repository and register through manifests known at build time; Code60 does not load outside plugin code at runtime.
updated: 2026-12-06
code_refs:
  - src/contracts/navigation.ts
  - src/contracts/knowledge.ts
  - src/bridge/operations.ts
  - src/application/controller.ts
  - src/application/plugins/tasks/host.ts
  - src/application/plugins/openspec/host.ts
  - src/application/plugins/specs/host.ts
  - src/renderer/app-pages.tsx
  - src/renderer/spec-chat.tsx
  - src/contracts/spec-prompts.ts
  - test/boundaries.test.ts
related:
  - KB-ARCH-003
  - KB-ARCH-004
  - KB-ARCH-009
  - KB-ARCH-013
tags:
  - adr
  - plugins
  - modules
  - boundaries
---

# ADR: Build-Time Plugin Seam

Status: active, accepted 2026-12-05. Implemented: Project Tasks, OpenSpec and Specs use the seam.

## 1. Context and motivation

Adding a feature today means editing many shared files by hand. Project Tasks, for example, is wired through:

- the page list in `src/contracts/navigation.ts` and its entry in the capability catalog (`src/contracts/knowledge.ts`);
- four operations in `src/bridge/operations.ts`, four methods on `ApplicationClient`, and four handlers in `src/gateway/operations.ts`;
- construction in `src/application/controller.ts`, a revision field in the application snapshot, and its table and migration inside `src/application/projects.ts`;
- a page slot in `src/renderer/app-pages.tsx` and four calls in `src/renderer/browser-client.ts`.

Each new feature grows the same shared files, and nothing stops a feature from reaching into controller internals. We want a seam that lets a feature be added, switched off and reviewed as one unit.

Code60's governance assumes everything it can do is known at build time:

- every page, setting and MCP tool is listed in the generated capability catalog (`CON-2.1.4`, `CON-2.1.5`);
- every prompt sent to a model is catalogued with a committed eval record (`CON-9.1.2`);
- every pinned outside version appears in the compatibility matrix (`CON-7.1.1`);
- module imports are checked by `test/boundaries.test.ts`, and the renderer keeps a strict content security policy with no raw HTML.

## 2. Decision

### 2.1 Plugins are first-party code, registered at build time

- A plugin is code in this repository. Each plugin declares a manifest: an id, a page definition, its capability catalog entry, its methods, whether it needs the database, and whether it is on by default.
- The plugin registries are `as const` arrays. Navigation, the capability catalog and page ids are still derived at compile time, so the governance checks above keep working unchanged.
- Code60 does not download, install or load plugin code from outside the repository.

### 2.2 Plugins follow existing module ownership

| Module | Plugin part |
| --- | --- |
| `contracts` | Manifest metadata: page definition, capability entry, defaults |
| `bridge` | Wire schemas for each method's input and output |
| `application` | Host implementation, in `src/application/plugins/<id>/` |
| `renderer` | Views, in `src/renderer/plugins/<id>/` |

### 2.3 Plugins reach the application only through ports

- Host code gets one `PluginHostPorts` object: resolve an open or recent project, epoch-checked database writes, a store for the plugin's own tables, confirmations, the clock, and change notification.
- A plugin that reads project files or runs a command does so itself, with Node.js built-ins and `src/platform`, and only below the project path the `project` port returns. It must not follow links out of that path.
- `test/boundaries.test.ts` gives `application/plugins` and `renderer/plugins` narrower submodule rules, like `core/kernel` (`KB-ARCH-013`). Plugin host code may import only `bridge`, `platform` and Node.js built-ins. Plugin views may import only `bridge`, type-only `core`, and a small `renderer/kit` of shared components.

### 2.4 One generic operation and one revision map

- The bridge gains one `plugin-call` operation (`plugin`, `method`, `input`). The application validates input and output against the method's bridge schemas and refuses calls to unknown or switched-off plugins.
- The snapshot carries `pluginRevisions`, one counter per plugin, in place of per-feature revision fields.

### 2.5 Plugin storage

- A plugin declares ordered migrations for its own tables. Versions are kept per plugin in `code60_meta` and run in the same transaction as the core upgrade.
- The core schema number does not change when a plugin adds a migration, so older Code60 builds still open the database.

### 2.6 Users can switch plugins off

- A Plugins settings section has one switch per plugin. A switched-off plugin has no page and no Commands entries, and its calls are refused.

### 2.7 Alternatives not chosen

| Alternative | Why not |
| --- | --- |
| Data-only outside plugins (manifests, templates, out-of-process code) | Possible later. Needs a runtime part of the capability catalog and a new `SEC-*` boundary for plugin processes. Not needed for the first plugins. |
| Outside JavaScript loaded into the backend or browser | Breaks the content security policy, the capability catalog and the eval rules, and runs unreviewed code with Code60's permissions. |
| A new top-level `src/plugins` module | A plugin spans browser-safe and Node code; one module would need per-file exceptions to the boundary rules. |

## 3. Tradeoffs

### 3.1 Pros

- A feature is one folder per layer, and it can be reviewed and switched off as a unit.
- The narrower import rules stop plugins from depending on controller internals.
- `controller.ts`, `projects.ts` and the operation tables stop growing with each feature.

### 3.2 Cons

- A plugin still spans four modules, so adding one touches four folders.
- The generic `plugin-call` operation moves per-method type checking from the operation table into plugin schemas.
- Outside authors cannot ship plugins; that needs a later decision.

## 4. Proving the seam

- **Project Tasks** moves first with no change in behaviour. Its existing tests are the regression proof, and an existing database with tasks must open with every task kept.
- **OpenSpec** follows as a new plugin. It reads a project's `openspec/` folder and calls the user's own `openspec` command for validate, archive and new change. It exercises reading from the repository and running an outside command, which Project Tasks does not.
- **Specs** adds chat tools to a plugin. Project chats write each spec step through `code60_*_spec` MCP tools, and only a person approves a step, through the plugin's `approve` method on the Specs page. The host routes those tools to `HostPlugins.specTool`, which refuses them while the plugin is off.
  - **Spec chats.** A project chat can carry a spec link (`spec: { id? }`, saved with the chat). Such a chat gets the spec assistant rules (`contract.spec-assistant`) after the Operating Contract on every turn. A chat started from New spec binds to the spec it creates; a bound chat may change only its own spec (`HostChatTools`).
  - **Chat bar.** The Specs page shows the spec's chat on the left. Plugins may not import the application's chat UI, so the app passes the page a `SpecChat` port (`src/renderer/spec-chat.tsx`). The step controls and Resync send the catalogued requests `spec.new`, `spec.write-step`, `spec.revise-step` and `spec.resync` to that chat, which the person can also type. Eval E14 (`npm run test:spec-assistant:live`) covers these prompts.
  - **Resync.** Saving a step marks every later step that has content as out of date (`outdated`). Resync asks the chat to write those steps again in one turn. The write rule lets the chat write an out-of-date step while the steps before it are approved or up-to-date drafts, so the chat writes them in order. Approval does not change: the person approves each step in order (`canApproveSpecStep`).
