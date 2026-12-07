---
feature: OpenSpec plugin
spec: src/contracts/plugins/openspec.ts (capability entry); knowledge/architecture/decisions/plugin-seam.md (KB-ARCH-016)
owners: Matthew Holliday
code_refs:
  - src/contracts/plugins/openspec.ts#OPENSPEC_PLUGIN
  - src/contracts/compatibility.ts#OPENSPEC_TESTED_VERSION
  - src/bridge/plugins/openspec.ts#OPENSPEC_METHODS
  - src/application/plugins/openspec/host.ts#HostOpenSpec
  - src/application/plugins/openspec/folder.ts#OpenSpecFolder
  - src/application/plugins/openspec/cli.ts#commandRunner
  - src/application/plugins/openspec/parse.ts#parseDocument
  - src/renderer/plugins/openspec/openspec-page.tsx#OpenSpecPage
  - src/renderer/plugins/openspec/openspec-actions.tsx
last_verified: 6010b8b5 on 2026-12-06
review_triggers:
  - "@fission-ai/openspec major or minor release"
  - KB-ARCH-016 amended
  - src/platform spawnOwnedProcess signature change
---

# Maintenance Guide: OpenSpec plugin

> Trial document. This is the first Maintenance Guide written against the outline, to test
> which sections earn their place. It is not part of the knowledge base yet.

## 1. Summary

Apps → OpenSpec (also listed under Knowledge) shows the `openspec/` folder of an open or recent
project: active changes with task progress, each change's proposal, design, tasks and spec
deltas, the main specs, and archived changes. It can also run the user's own `openspec` command
for Validate, Archive and New change.

It deliberately does **not**: install or update OpenSpec, edit any file itself, watch files for
changes, follow symbolic links, give agents or MCP clients access, or render raw HTML or remote
images. The user-facing contract is the capability entry in
[`src/contracts/plugins/openspec.ts`](../src/contracts/plugins/openspec.ts); the architecture it
sits on is [KB-ARCH-016](../knowledge/architecture/decisions/plugin-seam.md).

## 2. How it works

1. The page calls `plugin-call("openspec", <method>, input)` through
   [`openspec-api.ts`](../src/renderer/plugins/openspec/openspec-api.ts).
2. The application checks the plugin is switched on and validates input and output against the
   zod schemas in [`bridge/plugins/openspec.ts`](../src/bridge/plugins/openspec.ts).
3. [`HostOpenSpec`](../src/application/plugins/openspec/host.ts) resolves the project path
   through `PluginHostPorts.project` (after an epoch check on the database).
4. **Reads** (`overview`, `change`, `spec`) go through
   [`OpenSpecFolder`](../src/application/plugins/openspec/folder.ts), which `lstat`s every path
   segment, and [`parse.ts`](../src/application/plugins/openspec/parse.ts), which turns markdown
   into requirements, scenarios, deltas and tasks.
5. **Commands** (`cli`, `validate`, `archive`, `create`) run `openspec ... --json` through
   [`runCommand`](../src/application/plugins/openspec/cli.ts) (built by `commandRunner`), which
   uses `spawnOwnedProcess` from `src/platform`.
6. After `archive` or `create`, `ports.changed()` bumps `pluginRevisions.openspec`, and every
   open OpenSpec page re-reads.

**State:** none of its own. No database tables, no cache. The truth is the files in the project
and the `openspec` binary on `PATH`. The only persisted setting is the on/off switch in desktop
preferences (shared plugin machinery).

**Entry points:** sidebar (Apps and Knowledge), Commands palette, Settings → Plugins switch.

## 3. Diagnosing failures

| Symptom | Likely cause | Where to look | How to confirm |
|---|---|---|---|
| Page says the project has no OpenSpec folder, but it does | `openspec/` (or a folder above it inside the project) is a symbolic link; links are treated as missing by design | `OpenSpecFolder.entry` | `ls -la <project>` shows `openspec -> ...` |
| A change, spec or archive entry is missing from the list | Folder name fails `OPENSPEC_NAME` (must start with a letter or digit; only `._-` allowed), or the list hit 500 entries | `OPENSPEC_NAME` in `bridge/plugins/openspec.ts`; `truncated` in the overview response | `host.test.ts` "skips folders whose names are not valid item names" |
| A proposal or design tab is empty and the file exists | File is over 256 KB; it is listed in `skipped` and shown as too large | `OpenSpecFolder.file`, `HostOpenSpec.change` | `wc -c` on the file |
| Requirements or scenarios not split out; text appears as one block | Heading format differs from `### Requirement:` / `#### Scenario:`, or sits inside a code fence | Regexes at the top of `parse.ts` | Add the file's text to `parse.test.ts` and inspect the result |
| Edits made in an editor do not appear | Files are not watched; only Refresh, re-showing the page, or a command action re-reads | `refreshes` and `revision` in `openspec-page.tsx` | Click Refresh |
| Change order looks random after editing | Sorted by the change **folder's** mtime, which moves only when entries are added, removed or renamed. Editors that save in place do not move it; editors that save by atomic rename do | `changes.sort` in `HostOpenSpec.overview` | `stat` the change folder before and after a save |
| "The openspec validate command failed: ..." | `openspec` printed no parseable JSON object: a crash, an unknown flag in a new release, output over 4 MiB (truncated JSON), or a `{` in text printed before the JSON | `json()` in `host.ts`; `OUTPUT_BYTES` in `cli.ts` | Run the same command by hand in the project: `openspec validate --all --json --no-interactive` |
| "openspec did not finish within 60 seconds" | Very large repo, or `openspec` waiting on something despite `CI=1` and closed stdin | `COMMAND_TIMEOUT_MS` in `cli.ts` | Time the command by hand with the same env (`NO_COLOR=1 CI=1`) |
| Validate / Archive / New change disabled with install steps | `openspec --version` failed or is not on the `PATH` the backend sees (desktop apps often get a shorter `PATH` than the shell) | `HostOpenSpec.cli` | Compare `which openspec` in a terminal with the backend's `PATH` |
| "Code60 was tested with 1.14.2" note | Installed major version differs from `OPENSPEC_TESTED_VERSION` | `openspec-actions.tsx` | `openspec --version` |
| OpenSpec page gone from the sidebar | Plugin switched off in Settings → Plugins; data and files are untouched | Plugin switches in `application/plugins/index.ts` | Settings → Plugins |

**Repro recipe:** the fixture project in [`test/fixtures/openspec`](../test/fixtures/openspec)
has two active changes (one with design and tasks), two main specs and one archived change, and
was checked with `openspec validate` 1.14.2. Open it as a project in the dev UI (see the
worktree setup memory for how to make a project reachable from the folder picker).

**Telemetry:** run `npm run dev -- --telemetry`, reproduce, then
`npm run telemetry -- slow --name gateway.operation`. Every call shows as a `gateway.operation`
span for `plugin-call`; the plugin adds no spans of its own, so a slow `openspec` command and a
slow folder read look the same from the outside (see Known debt).

## 4. Invariants

| Invariant | Why it matters | Enforced by |
|---|---|---|
| Reads never leave the project: no symbolic link is followed at any depth | Project folders are untrusted; a link could expose files outside the project | `OpenSpecFolder.entry` (`lstat` per segment); `host.test.ts` "never follows links out of the project" |
| Every item name is one path segment matching `OPENSPEC_NAME` | Stops `../` and separators reaching `join()` | zod `itemName` in the bridge; `folders()` filters on the same regex |
| Browsing never writes | Users trust a viewer not to touch their specs | `host.test.ts` "never writes to the project while browsing" (compares every entry's size, mtime and hash before and after all reads) |
| No file over 256 KB is read into a response | Bounds memory and response size | `OpenSpecFolder.file`; bridge `text` max; `host.test.ts` oversized cases |
| Lists stop at 500 entries and say so | Bounds response size on huge repos | `OPENSPEC_ITEM_LIMIT`; `truncated` flag; bridge `.max()` |
| `openspec` runs with an argument array, never a shell | Change names and descriptions must not be interpreted | `runCommand` via `spawnOwnedProcess`; `cli.test.ts` "description as a single argument" |
| The description is one argument (`--description=...`) | A description starting with `-` must not become a flag | `HostOpenSpec.create`; same test |
| At most one command at a time per page; 60 s limit; 4 MiB output | A hung or chatty CLI cannot block or flood the app | `busy` state in `openspec-page.tsx`; `COMMAND_TIMEOUT_MS`, `OUTPUT_BYTES` in `cli.ts`; `cli.test.ts` "running a command" (fake program and fake timers via `commandRunner(spawn)`) |
| Archive always asks first, in the backend | Archive moves folders and rewrites main specs | `ports.confirm("archive-openspec-change", ...)` in `HostOpenSpec.archive`; `cli.test.ts` "archives only after confirmation" |
| Markdown renders without raw HTML, remote images, or unconfirmed links | Spec files are untrusted content | `ChatMarkdown` and the rule in `src/renderer/AGENTS.md` |
| Commands never send usage data and never prompt | Respect the user's environment; avoid hangs | `quiet()` env in `host.ts`; `cli.test.ts` checks the env is set |
| The plugin imports only `bridge`, `platform` and Node built-ins (host), or `bridge`, type-only `core` and `renderer/kit` (views) | Keeps the plugin seam honest | `test/boundaries.test.ts` |

## 5. Contracts (do not change without a plan)

| Contract | Consumers | How to change safely |
|---|---|---|
| `OPENSPEC_METHODS` schemas (method names, input and output shapes) | The OpenSpec page in every open window; bridge validation | Change schema and host together in one PR; the page ships with the app, so no versioning is needed, but `strictObject` means an extra field fails validation at runtime |
| Capability entry in `OPENSPEC_PLUGIN` (purpose, access, limitations) | Generated capability catalog (KB-REF pages), `npm run kb:check` | Edit the entry, then `npm run generate:capabilities && npm run kb:check` |
| Page id `openspec`, plugin id `openspec` | Saved navigation and tabs, Settings → Plugins switch stored in desktop preferences | Do not rename; a rename orphans users' saved switch and open tabs |
| `OPENSPEC_TESTED_VERSION` and the COMPATIBILITY.md rows | `test/compatibility-matrix.test.ts`, the version note in the UI | Bump both together after a manual check against the real release (see Revisit when) |
| The `openspec` CLI's JSON output (`items[].issues[]`, `archive.archivedAs`, `status[]`, `change.id`) | `HostOpenSpec.validate`, `archive`, `create` | This is an **external** contract we do not control; parse defensively (as now) and re-check on every OpenSpec release |
| Confirmation id `archive-openspec-change` | `src/bridge/gateway.ts` confirmation titles | Rename both sides together |

## 6. Safe to refactor

- **`parse.ts`** can be rewritten freely (for example, onto a real markdown AST) as long as
  `parse.test.ts` passes and unknown text still lands in `preamble` or `text` rather than being
  dropped.
- **`openspec-page.tsx`** (534 lines) is the largest file and the most likely to grow. List and
  details panes can be split into separate components without touching any contract.
- **`HostOpenSpec`** mixes two jobs: reading files and running the CLI. Splitting it into
  `OpenSpecReader` and `OpenSpecCommands` behind the same handler map in
  `application/plugins/index.ts` is a pure internal move.
- **`runCommand`** is generic and could move to a shared plugin utility if a third plugin needs
  to run a user tool. Keep the timeout, output cap and closed stdin when it moves.
- **The seams:** `CommandRunner` is injected into `HostOpenSpec`, and `commandRunner(spawn)`
  takes the process starter, so both the CLI's answers and the runner's own limits can be tested
  without a real binary. Keep both injection points in any refactor.

## 7. Intentional oddities

- **`json()` starts parsing at the first `{` in stdout.** OpenSpec can print warnings before
  its JSON, and it prints JSON even when the command fails. Removing the scan breaks failed
  validations, which still carry useful issues.
- **A failed command is not an error until the JSON is checked.** Exit code is ignored for
  `validate`, `archive` and `create`; the JSON decides. OpenSpec exits non-zero when validation
  finds errors, which is a normal result here.
- **The size check runs twice** (`lstat` size, then decoded `text.length`). The file can grow
  between the two calls. The second check counts characters, not bytes, which matches the
  bridge's `z.string().max()`; the constant is still named `..._BYTES`.
- **`CI=1` is set** even though this is not CI. It is how OpenSpec is told never to prompt.
  Stdin is also closed for the same reason.
- **Archived changes are sorted by reversed folder name**, not by mtime. Archive folders start
  with their date, so this is newest first and stable across copies and clones.
- **Archive confirmation lives in the backend**, not the page, so any future caller of the
  method cannot skip it.
- **The plugin has no database tables** but its page still declares `database: true` (and the
  capability `prerequisite: "database"`). Project identity comes from the open and recent
  projects list, which lives in the database, and every request is epoch-checked against it.

## 8. Known debt

| Debt | Cost of leaving it | Trigger to pay it down | Rough effort |
|---|---|---|---|
| `lstat` then `readFile` is check-then-use: a folder swapped for a link between the two calls would be followed | Low; needs a hostile process already writing inside the project | Any request to show OpenSpec for shared or remote folders | Small: open with `O_NOFOLLOW` where `src/platform` supports it |
| Truncated output produces a misleading "command failed" message | Users of very large repos get a wrong diagnosis | First report of it, or validate on a repo with hundreds of changes | Small: flag truncation and say so |
| No plugin-level telemetry spans | Cannot tell a slow CLI from a slow folder read | Any performance complaint | Small: span around `run()` and `overview()` |
| Overview reads every main spec in full just to count requirements | Up to 500 files of 256 KB each per refresh | Users with very large spec sets | Medium: count headings with a stream, or cache by mtime |
| `OPENSPEC_TELEMETRY` is the variable we set, but this repo does not record which variable 1.14.2 actually reads | Telemetry may not be off as the capability entry claims | Next OpenSpec version bump | Small: check OpenSpec's source and note it in COMPATIBILITY.md |
| Version note compares major versions only | A minor release that changes JSON shape gets no warning | First minor release that changes `--json` output | Small |

## 9. Revisit when

- **OpenSpec releases a new version** (major or minor). Re-run Validate, Archive and New change
  on `test/fixtures/openspec` with the real binary, compare the JSON with what
  `cli.test.ts` fakes, then bump `OPENSPEC_TESTED_VERSION` and COMPATIBILITY.md.
- **OpenSpec changes its folder layout or heading conventions** (for example, a new delta
  operation besides ADDED, MODIFIED, REMOVED, RENAMED). Update `parse.ts`, the
  `OPENSPEC_DELTA_OPERATIONS` enum and `DELTA_HEADINGS` together.
- **KB-ARCH-016 changes** (ports, `plugin-call`, revisions, boundary rules).
- **`spawnOwnedProcess` or Windows shim handling changes** in `src/platform`; re-run
  `test/openspec-cli.test.ts` on Windows.
- **Agent or MCP access is requested.** The capability is `human-only` today; adding agent
  access needs a SEC review, a new confirmation path, and likely prompt evals.
- **File watching lands elsewhere in Code60.** The manual Refresh model could then be retired.

## 10. Testing

Fast focused run (about 1 second, 36 tests, verified 2026-12-06):

```bash
npx vitest run src/application/plugins/openspec src/renderer/plugins/openspec test/openspec-cli.test.ts test/openspec-interaction.test.tsx
```

| Area | Covered by | Gaps |
|---|---|---|
| Parsing | `parse.test.ts` (5) | Tilde fences, nested fences, very long lines |
| Folder reads, links, size, names, no writes | `host.test.ts` (8) | Link swapped mid-read |
| CLI calls, JSON shapes, confirmation, timeout, output cap | `cli.test.ts` (7), with a fake runner and a fake program | A `{` printed before the JSON |
| Real process spawn and `PATH` lookup | `test/openspec-cli.test.ts` (1), with a fake `openspec` script | Never runs the real OpenSpec in CI |
| Page behaviour, late answers, refresh | `test/openspec-interaction.test.tsx` (7), page and actions tests (8) | Renderer tests have no DOM; effects are not exercised |
| Sidebar placement | `test/browser-features.e2e.ts` | Needs `npm run build` first |

The real OpenSpec 1.14.2 was checked by hand only (COMPATIBILITY.md, Tier 2).

## 11. History

- [#539](https://github.com/CodeManufactoryLLC/Code60/pull/539) feat(openspec): browse specs and changes; introduced the plugin seam
  and moved Project Tasks onto it (commit `dce45ce8`).
- [#544](https://github.com/CodeManufactoryLLC/Code60/pull/544) feat(openspec): validate, archive and create with the openspec CLI (squashed into
  `dce45ce8`).
- [KB-ARCH-016](../knowledge/architecture/decisions/plugin-seam.md): build-time plugin seam.

## 12. Retirement

- Switch-off is already supported: Settings → Plugins hides the page and refuses calls; no data
  is lost because the plugin stores none.
- To remove the plugin entirely: delete the four plugin folders (`contracts`, `bridge`,
  `application`, `renderer` under `plugins/openspec`), its entries in the three plugin index
  files, the `archive-openspec-change` confirmation, `openspec.scss`, the COMPATIBILITY.md rows
  and `OPENSPEC_TESTED_VERSION`, then regenerate capabilities and run `npm run kb:check`.
- The saved switch value in desktop preferences becomes an unknown key. `pluginStates` in
  `src/contracts/plugins/index.ts` only reads ids in `PLUGINS`, so it ignores the old key;
  check that the preferences schema also accepts it before removing.

## Trial notes

Three debt items found while writing this guide were paid down in the same session: the stale
`documentText` comment, a test that browsing never writes, and tests for the command timeout and
output cap. Each new test was checked by breaking the rule it guards and watching it fail.
