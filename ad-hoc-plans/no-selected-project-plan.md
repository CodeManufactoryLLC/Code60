# No selected project: implementation plan

Give every known project equal footing: no selected project, no open/recent split,
runtimes loaded on demand, view state in the browser, and pages that list all projects
with a filter.

The decision lives in `KB-ARCH-020`
[ADR: No Selected Project](../knowledge/architecture/decisions/no-selected-project.md).
This plan sequences the work. Tracking issue: [#618](https://github.com/CodeManufactoryLLC/Code60/issues/618).

Authorized on 2026-12-10. Each phase is its own pull request or short series, branches
from the latest `origin/main` in its own worktree, and must pass `npm run check:pr`.

## Status (2026-12-12)

- P0 to P6 are merged to `main` (#619 to #660). The selection API, the `close` action and the
  selected-project snapshot fields are gone, and `test/no-selected-project.test.ts` guards
  against their return.
- "Close Project" and "Remove Project" are now **Stop project work** and **Forget** in the
  New chat dialog, their confirmations, the capability text and the FAQ. Commands no longer
  say "recent projects".

Remaining:

- The GitHub page, project-scoped MCP configuration, the health check and the Episodic
  Memory page still reach only loaded projects, and say "open project" for them. The
  `SEC-4.5.6` and `SEC-4.5.8` amendments in `KB-ARCH-020` section 2.7 wait for that change;
  `SECURITY.md` describes today's behavior.
- The Configurations page was not changed; its table has no project column.
- Controls that add a folder still say "Open Project". Commands list stored projects as
  Open project, Forget project and Forget all projects; Forget project there deletes the
  stored project without the confirmation and stop that Forget in the New chat dialog has.
- The running-app check under Verification has no recorded result.
- Both open questions below.

## Agreed decisions (2026-12-10)

- No selected project and no open/recent split. Every known project is usable at any
  time; runtimes load on demand and unload when idle.
- Pages that showed one project list all projects with a project column and a filter.
  Creating an item asks for its project, and the item keeps it.
- An enabled Factory keeps its project loaded; turning it off or forgetting the
  project stops it.
- "Close project" becomes **Stop project work** and **Forget**.

## Order

- P0, P1a and P1b touch different files and can run at the same time.
- P1c shares `host-runs.ts`, `host-chats.ts` and `host-polling.ts` with P1b, so it
  follows P1b.
- P2 needs P1b. P3a needs P2; P3b needs P3a; P3c needs P3b.
- P4 needs P2 and can run alongside P3. P5 needs P3a (the GitHub page needs only P1c).
- P6 is last.

## P0: decision and docs

- Move the four desktop ADRs into `decisions/desktop/` so the folder stays within
  `CON-2.1.2`; add `KB-ARCH-020` and this plan.

## P1a: pin a spec's workflow to its project (#613)

- A workflow action, modeled on `templateRepository` in `src/application/workflows.ts`,
  that resolves a project identity to its repository and offers it to the form.
- The Specs page passes the spec's project; the wizard does not let it change.
- Test: a workflow started from a spec records the spec's repository even when
  another project is shown.

## P1b: retire the legacy single-project mode

- A `test/support` helper that opens a project in relay mode and returns its id.
- Move `test/desktop.test.ts` and the seven other controller test files onto relay
  mode, re-expressing legacy-only expectations rather than dropping them.
- Remove the non-relay paths, `requireIdentity`, and every fallback to the selected
  project when a command names none.

## P1c: explicit targets

- Optional `projectId` on run actions, required when a run id exists in more than one
  project.
- An explicit `chatId` for review creation; `restart` and chat actions name their
  session.
- logs-query takes a project; the file view works for any loaded project; GitHub reads
  require a project identity.

## P2: known projects and on-demand runtimes (additive)

- Schema migration adding a persisted `id` to `code60_projects`.
- A known-projects registry with `ensure`, leases and idle unloading; a chat index from
  read-only chat store loads; `knownProjects` in the snapshot beside the old fields.
- Project resolution, plugin identity and `projectRequest` accept the stable id. Retire
  the startup restore of open projects. The Factory ticks over enabled projects through
  `ensure`.
- Tests: a reload never revives a chat generation; a leased read survives an idle
  unload; forget and re-add gives a new id; the runtime cap respects pins.
- Lands the `SEC-4.5.8`, `SEC-4.5.6`, `SEC-2.3.5` and `SEC-2.3.7` amendments.

## P3a: details for any project (additive)

- Detail subscriptions for any known project or chat go through `ensure`; subscribers
  decide which pollers run.
- A chat `open` action that loads history and records recency with no view effect.

## P3b: the shown chat is browser state

- The chat workspace and its panels take their project from `chat.projectId`.
- Detail subscriptions follow the shown chat; the snapshot state keeps one view per
  project. Opening a worker or a search result no longer selects a project.

## P3c: remove the selected-project snapshot

- Remove `snapshot.chat`, `directory`, `projectInstanceId`, every selected-project
  field, the run-delta selected scope, `relaySelected`, `conversations.current` as view
  state, and `selectProject`.

## P4: plugin pages list all projects

- A shared project filter and column replace the plugin project picker; Specs, Factory,
  Project Tasks and OpenSpec list across projects; creation asks for the project.
- Plugin identity uses the stable id instead of a path.

## P5: remaining pages

- Sessions and the New Session dialog, Worktrees, Logs, Events, Messages, Polling,
  Configurations, Episodic Memory and the Commands poll action list all projects with
  a filter. The GitHub page drops its selected-project default.
- Agent knowledge stops reporting a selected project or conversation.

## P6: cleanup and guard

- Remove `select`, `selected`, `scopeOrSelected` and `implied` from `ProjectHost`, the
  `select` and `close` project actions, and the old snapshot fields.
- Model-facing text that says "the open project" becomes "this chat's project";
  catalogued prompts are re-evaluated under `KB-GOV-005`.
- Regenerate capability text, update the FAQ and module `AGENTS.md` files.
- A guard test fails if the selected-project API or `projectInstanceId` returns.

## Verification

- Every phase: `npm run check:pr`; docs phases also `npm run kb:check` and
  `npm run c4:check`; capability changes `npm run generate:capabilities`.
- After P3c and P4, in the running app: with three projects added, chat in one while a
  worker runs in another; open that worker without any switch; the Files and Changes
  panels show the chat's own project; Specs lists all three; a workflow started from a
  spec in the third project uses its repository; after a restart every project's chats
  are listed without opening anything; a forgotten and re-added folder shows no old
  work.

## Open questions

- Paging the chat list and snapshot when hundreds of projects are known.
- Whether health-check text keeps "open projects" with the meaning "loaded".
