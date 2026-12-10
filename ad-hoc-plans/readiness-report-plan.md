# Per-Project Readiness Report Plan

Status: proposed, 2026-12-08. Not started.

Each Code60 project gets a **Readiness** page that scores its repository against the [Open Readiness Report](https://claude.ai/artifact/B82AFPwRG37BXURfteUBGe) (ORR) draft v0.1: a tier, per-unit and per-domain results, the evidence behind every result, history over time, and fixes that run as ordinary Code60 work. The report proves things by running them, not by finding files.

## 1. Outcome

When this plan is done, a person with a project open can:

1. Open **Readiness** for the project and see the headline, for example `Tier 2 Verified · Tier 3 progress 6/9 · coverage 96%`.
2. Confirm the commands Code60 will run (build, test, lint, type check, install) once, then run a report.
3. Read each check's result, type (Probe, Execution, Platform, Judgment) and evidence: command, exit code, duration and a scrubbed output tail.
4. See why a check is `unknown` (no GitHub token, missing scope, judgment not run) instead of a false `fail`.
5. Send the failing checks to the project chat, which proposes a workflow with one task per check; the next report, not the fix, records the pass.
6. Compare reports over time, with criteria set changes marked on the chart.

"Per repo per project": a project is one folder. The report covers the Git repository at that folder. A folder that is not a Git repository shows the existing Git setup prompt (`GitReadiness`) instead of a report.

## 2. Not in scope for this plan

- An organization view across projects. Each project database holds its own reports; a cross-project view waits until people ask for it.
- Sharing outcome data outside the machine (ORR's shared validation dataset). Phase 7 measures outcomes locally only.
- Hosting platforms other than GitHub. Platform checks on other hosts record `unknown`.
- Report signing and `orr verify` for third parties.
- Tier 5. ORR reserves it.

## 3. Design decisions

### 3.1 A first-party plugin

Readiness ships as plugin `readiness` through the build-time plugin seam (`KB-ARCH-016`), like OpenSpec:

| Layer | Location | Holds |
| --- | --- | --- |
| `contracts` | `src/contracts/readiness/` | Check catalog, profiles, result states, tier rules, the pure scoring function, report schema version |
| `bridge` | `src/bridge/plugins/readiness.ts` | Method wire schemas (`overview`, `report`, `run`, `cancel`, `confirmCommands`, `history`) |
| `application` | `src/application/plugins/readiness/` | Host: unit detection, check runners, evaluation workspace, storage |
| `renderer` | `src/renderer/plugins/readiness/` | Readiness page, evidence views, history chart |

Why: it can be reviewed and switched off as one unit, it gets its own tables and migrations, and the plugin import rules keep it out of controller internals. It is off by default until Phase 3 lands.

### 3.2 Scoring is pure and lives in `contracts`

The catalog and the aggregation rules (ORR "Scoring") are browser-safe data and one pure function: results in, unit tiers, repository tier, domain fractions, coverage and action-item order out. The host stores the computed summary, so the page never re-derives a tier. Keeping it pure makes the rules testable without processes and lets a later CLI reuse them.

### 3.3 Evaluate committed HEAD in a disposable worktree

- Each run adds a detached worktree of `HEAD` in a private temporary folder (`SEC-3.1.1` permissions), runs every check there, and removes it in a `finally` path, including after cancel or backend stop.
- Uncommitted work is never evaluated. The report records the commit and a `hasLocalChanges` flag so people know what was scored.
- The worktree has no `node_modules` or build output, which is the point: ORR-EN-01 and ORR-FB-01 prove a fresh checkout works.
- One run per project at a time, guarded by a per-repository lock. A run has a total budget (default 30 minutes) and per-check budgets, and can be cancelled from the page.

### 3.4 Only confirmed commands run

- Commands come from `orr.yaml` at the repository root when present. Otherwise the host proposes them from `package.json` scripts, `Makefile` targets, `pyproject.toml` and `Cargo.toml`, and labels each `detected`.
- The person confirms the command set once per project in a confirmation dialog that shows each command exactly. The confirmed set is stored with its hash; any change (an edited `orr.yaml`, a new script) needs confirmation again before the next run.
- Commands run as argument arrays through `spawnOwnedProcess`, never through a shell. Strings from `orr.yaml` are split by a strict tokenizer that refuses pipes, redirects, `&&`, `;`, backticks and `$(`.
- This is a new way Code60 runs repository code on its own, so Phase 0 adds `SEC-1.7.*` stipulations for it (section 6).

### 3.5 Honest `unknown` where Code60 cannot observe

| Check | Limit in v1 | Result |
| --- | --- | --- |
| ORR-FB-06 network half | No portable network isolation without a sandbox | Private `HOME`/`XDG_*` part runs; network part records `unknown` with the reason |
| ORR-GU-01 secret scan | Needs an installed scanner | Runs `gitleaks` if found on `PATH` and lists its version; otherwise `unknown` |
| Platform checks | No GitHub token, or a missing permission | `unknown` naming the missing scope |
| Judgment checks | Not opted in for this run | `unknown`, reason "not run" |

### 3.6 Platform checks through a narrow GitHub port

Plugins cannot import the GitHub integration, so `PluginHostPorts` gains `github`, a read-only port that returns parsed results and never the token. It adds these fixed `GET` reads to the backend list allowed by `SEC-4.5.4`:

| Read | Used by |
| --- | --- |
| Branch rules for the default branch | ORR-GU-02 |
| Repository `security_and_analysis` settings | ORR-GU-03 |
| CODEOWNERS errors | ORR-GU-04 |
| Actions runs on the default branch (last 100) | ORR-FB-08 flake rate |
| Deployments and their statuses | ORR-DL-01 (rollback detection deferred; records `unknown`) |

Answers share the in-memory cache rules of `SEC-4.5.9`.

### 3.7 Judgment checks are opt-in, catalogued and evaluated

- `PluginHostPorts` gains `judge`, which runs the kernel's `oneShot` (deny-all permissions, bounded reply) with a fixed `promptId`. Plugins never build prompt text.
- New catalogued prompts in `src/contracts`: `readiness.judge.instructions-accuracy` (ORR-IN-04), `readiness.judge.issue-criteria` (ORR-WI-02), `readiness.judge.architecture-doc` (ORR-AR-02), `readiness.judge.structured-logs` (ORR-RV-01). Repository text goes in only inside the untrusted-data framing, which is safety-critical (`EVAL-2.1.3`).
- Each prompt gets eval coverage and a committed record (`CON-9.1.2`). A grader checks that the rubric score is an integer from 0 to 4 and that planted wrong instructions score low.
- The Run dialog has a **Include model-judged checks** switch, off by default, that states how many helper turns it will use (3 samples per check per unit). The helper model and settings are recorded in the report.

### 3.8 Storage

Plugin tables in the project database, through plugin migrations:

| Table | Holds |
| --- | --- |
| `readiness_commands` | Confirmed command set, its hash, who confirmed and when |
| `readiness_reports` | One row per run: commit, criteria set, summary columns (tier, coverage, provisional), timings, full report JSON |
| `readiness_results` | One row per check and unit: state, type, evidence JSON, scrubbed output tail |

Output tails are credential-scrubbed and capped at 64 KiB (`SEC-3.1.3`, `SEC-3.1.4`). Reports are kept until the person deletes them, with a confirmation. Waivers and profiles live in `orr.yaml` in the repository, so they are reviewed like code.

### 3.9 Fixes go through the project chat

The page cannot start workers itself. Like the Specs plugin's `SpecChat` port, the app hands the page a chat port. **Fix with a workflow** sends the catalogued request `readiness.fix` with the failing check IDs to the project chat. The chat proposes a workflow with one task per check, each with the criterion "re-running this check passes", and the person confirms it as usual. The page never records a pass from a fix: the result changes only in the next report on the merged commit.

## 4. v1 check coverage

| ORR checks | Type | Phase |
| --- | --- | --- |
| IN-01, IN-03, IN-05, WI-01, GU-04 (file part) | Probe | 2 |
| FB-01 to FB-06, IN-02, EN-01, EN-02, GU-01, AR-01 | Execution | 3 |
| FB-07 | Execution, timed | 3 |
| EN-03 | Execution, needs a declared health command | 3 |
| GU-02, GU-03, GU-04 (platform part), FB-08, DL-01 | Platform | 4 |
| IN-04, WI-02, AR-02, RV-01 | Judgment | 5 |
| GU-05 | Probe + Execution | 5 |
| RV-02 | Probe + Execution | Deferred; `unknown` |
| EXT-01, EXT-02 | Advisory | Not built |

## 5. Phases

Each phase is one small pull request from `origin/main`, running `npm run check` before commit and `npm run check:pr` before push.

### Phase 0: decision records

- ADR "Readiness reports" (next free `KB-ARCH` number; `KB-ARCH-018` is now Code Mode) with the decisions in section 3.
- `SECURITY.md` section 1.7 (section 6 of this plan), with the tests that will enforce each line listed as pending.
- A reference page for the ORR criteria set version Code60 implements, under `knowledge/reference/`, within KB size limits.
- Done when `npm run kb:check` passes and the ADR is accepted.

### Phase 1: catalog and scoring

- `src/contracts/readiness/`: catalog (IDs, domain, type, tier, profiles, pass rule text), profiles, result states, `score(results, units)`.
- `orr.yaml` schema (Zod) and parser using the existing `yaml` dependency, with the strict command tokenizer.
- Tests: every ORR aggregation rule, including `na` leaving denominators, `unknown` blocking tiers, archived units, lowest-unit repository tier, coverage warning at 90%, action-item order. Table-driven, no processes.
- Done when the scoring tests cover each normative rule in the ORR Scoring section by name.

### Phase 2: plugin skeleton, Probe checks and the page

- Manifest, bridge schemas, migrations, Settings → Plugins switch (off by default).
- Unit and profile detection (workspaces in `package.json`, `pnpm-workspace.yaml`, Cargo workspaces, top-level folders with their own manifest), labelled `declared` or `detected`.
- Command proposal and the confirmation dialog.
- Probe checks; all other checks record `unknown` with "not implemented in this version".
- Readiness page: headline, tier ladder, domain table, unit table, results grouped by domain with evidence on expand. One page scroll, no nested scroll areas, per `UX-*`.
- Capability catalog entry in `src/contracts/knowledge.ts`, then `npm run generate:capabilities`.
- Done when a fixture repository shows a report with correct Probe results and every other check honestly `unknown`.

### Phase 3: Execution engine

- Evaluation workspace (section 3.3) and cleanup on every exit path, including backend stop (`SEC-1.2.9`).
- Lift OpenSpec's `commandRunner` into a shared helper under `src/application/plugins/shared/`, adding per-check budgets, cancel and scrubbed tails; OpenSpec moves onto it with no change in behavior.
- Execution checks from section 4, with run counts for FB-05 (5 runs) and timing for FB-07.
- Progress on the page while running, and Cancel.
- Plugin switched on by default once this phase passes burn-in.
- Done when a real-process integration test runs a tiny fixture repository (`node --test`) end to end on Linux, and the Windows and macOS contract jobs pass the process-tree cleanup test.

### Phase 4: Platform checks

- `github` port (section 3.6), new fixed reads in the GitHub integration with their tests.
- Done when each Platform check returns `pass`, `fail` or `unknown` with the missing scope against a recorded GitHub fixture.

### Phase 5: Judgment checks and agent permissions

- `judge` port, four catalogued prompts, evals in `scripts/<eval>.mjs` with unit tests, committed live records.
- Run dialog switch, sampling, median score, `unknown` when samples differ by more than one point.
- ORR-GU-05: reads the agent permission settings Code60 itself enforces for the project (auto-approve, scheduled job allowlists) and any provider permission files in the repository.
- Done when `npm run check:prompt-evals` passes with fresh records.

### Phase 6: history, fixes and agent access

- History chart in Mission Control's Carbon chart style, with criteria set and model changes marked.
- **Fix with a workflow** through the chat port and the catalogued `readiness.fix` request (with its eval).
- Read-only MCP tool `code60_readiness_report` for project chats only, returning the latest summary and failing checks as bounded, untrusted-marked data. Never offered to workers (`SEC-1.3.4`).
- Alert in the Inbox when a new report drops a tier, using the existing alert store.
- Stale notice when the newest report is over 30 days or 50 commits behind `HEAD`.

### Phase 7: local outcome validation

Code60 already knows how its own agent work went. This phase links that to the report in force at the time:

| Outcome | Source in Code60 |
| --- | --- |
| Task success | Workflow task finished and its pull request merged with no human commits on the branch |
| First-pass CI | GitHub check runs on the first push of a worker branch |
| Review rounds | Change-request reviews before merge |
| Revert rate | Reverts of agent commits within 14 days |

A **Does readiness help here?** section on the page compares outcomes for work done under passing and failing checks once at least 30 tasks exist, and says plainly when there is too little data. Nothing leaves the machine.

## 6. Proposed security stipulations (`SEC-1.7`)

- `SEC-1.7.1` Readiness checks MUST run only commands the person confirmed for that project, and MUST require confirmation again whenever the command set's hash changes.
- `SEC-1.7.2` Readiness commands MUST run as argument arrays through the host platform port and MUST NOT run through a shell; command strings containing shell operators MUST be refused.
- `SEC-1.7.3` Readiness checks MUST run in a detached worktree inside a private temporary folder and MUST remove it on success, failure, cancel and backend stop.
- `SEC-1.7.4` Readiness runs MUST be limited to one per repository at a time and MUST enforce per-check and total time budgets.
- `SEC-1.7.5` Stored readiness output MUST be credential-scrubbed and bounded as in `SEC-3.1.3` and `SEC-3.1.4`.
- `SEC-1.7.6` Readiness Platform checks MUST use only fixed GitHub `GET` reads under `SEC-4.5.4`, and the plugin MUST NOT receive the GitHub token.
- `SEC-1.7.7` Readiness Judgment checks MUST be off unless the person turns them on for a run, and MUST pass repository text to the model only inside catalogued untrusted-data framing.

## 7. Governance checklist for every phase

| Rule | What to do |
| --- | --- |
| `CON-2.1.5` capabilities | Update `src/contracts/knowledge.ts`; run `npm run generate:capabilities` and `npm run kb:check` |
| `CON-3.1.2` C4 | Add the plugin's component and data store to `architecture/structurizr/`; run `npm run c4:check` |
| `CON-4.1.2` security | Tests for each new `SEC-1.7.*` line in the phase that implements it |
| `CON-9.1.2` prompts | Catalogue, eval and record each new prompt in the same pull request |
| `CON-6.1.2` UX | Renderer tests for the page; one page scroll |
| `CON-7.1.3` compatibility | Add `gitleaks` as an optional external tool row if Code60 names a tested version |
| `TEST-1.5` to `TEST-1.8` | Private `HOME`/`PATH` in tests, condition-based waits, `createFakeHost` above `src/platform`, `npm run check:platform-seam` |

## 8. Risks and open questions

- **Running repository code on its own.** Workers already do this, but a report runs without a chat turn. Confirmation per command set (`SEC-1.7.1`) is the guard; decide whether a scheduled re-run (later) needs a second switch.
- **Run time and disk.** A fresh install plus five test runs can take many minutes and gigabytes. Should Phase 3 allow a "quick" mode that reuses the project's installed dependencies, clearly marked as not ORR-conformant?
- **Unit detection.** Heuristics will misjudge some monorepos; `orr.yaml` is the escape hatch, and the page should offer to write one for the person to commit.
- **Where ORR lives.** If ORR becomes a public spec, Code60 should pin the criteria set version it implements and track it in `COMPATIBILITY.md`.
- **Overlap with `scaffold-readiness`.** The Solo / Founder preset in [software-factory-bootstrapping-plan.md](software-factory-bootstrapping-plan.md) scaffolds what this report checks. That preset should end by running a report, so its output is held to the same checks.
