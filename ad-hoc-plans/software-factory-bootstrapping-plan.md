# Code60 Software Factory Bootstrapping Plan (User-Story Roadmap)

This plan breaks Code60's software-factory delivery into concrete, testable **user stories** across three releases, aligned with [Code60 Software Factory Definition V1.0 (`KB-GOV-001`)](../knowledge/governance/software-factory-definition.md), [CONSTITUTION.md](../CONSTITUTION.md), and [SECURITY.md](../SECURITY.md):

- **V1 — Solo / Founder** *(Primary focus — Stages 0–6)*: Low-ceremony, high-leverage local factory for one developer/founder and for self-hosting `Code60 Live`.
- **V2 — Small Team, Modern Stack + Cloud**: Shared multi-developer backlog coordination, trusted PR/CI loops, cloud preview verification, team telemetry, and an always-on headless container runner.
- **V3 — Small Team, Legacy Stack, Stricter Security + Compliance**: Warm worktree pools, read-only archaeology, characterization-test holdouts, shared-DB locks, enterprise provider allowlists, compliance audit bundles, containerized worker sandboxes, and cross-repo workflows.

All three releases share one repo-tracked non-secret manifest (`.code60/factory.json`, requiring explicit human revision approval like `.code60/mcp.json`), while secrets, credentials, webhook signing keys, and approvals remain strictly in Code60's private local stores / OS keychain.

---

## Delivery Overview (What Ships in Each Stage)

| Release / Stage | Deliverable User Stories | What You Can Actually Do When Done | Built Using (Code60 Features) |
| --- | --- | --- | --- |
| **V1 · Stage 0** | `V1-S0.1` – `V1-S0.2` | Safely run a pinned Code60 host against `Code60 Live` with standardized specs and baseline token telemetry | Pinned Gateway, Project Chat, `$ Commands`, Custom Assistants, Health Check, Usage |
| **V1 · Stage 1** | `V1-S1.1` – `V1-S1.4` | Run trustworthy single-lane workflows with real two-tier `npm run check` gates, dev-env bootstrap, sensitive-path & diff-size guards, and rate-limit backoff | Project Chat (`plan-first`, `challenge-the-plan`, `implement-and-review`), Plans, Workers, Reviews, Terminal |
| **V1 · Stage 2** | `V1-S2.1` – `V1-S2.3` | Save reusable parameterized workflow templates in Git, run 2–4 isolated workflows in parallel on one repo, and auto-prune finished worktrees/history | Project Chat (`plan-first`) + single-lane **Workflows** (Stage 1) + Workflow Player |
| **V1 · Stage 3** | `V1-S3.1` – `V1-S3.4` | Compose custom multi-step workflows (with holdout checks), auto-rebase on `main` drift, ship via 1-click `local-merge` or risk-tiered `draft-pr`, and get Alert/webhook pings | Parallel **Workflows** (Stage 2 templates) + Workflow Player + Alerts + Usage |
| **V1 · Stage 4** | `V1-S4.1` – `V1-S4.4` | Assign different models per role, pace rolling subscriptions (`Eco`/`Balanced`/`Burst`), visually approve UI screenshots in Workflow Player, and grant per-tool redacted MCP access | Parallel **Workflows** (Stage 3 `spec-to-pr`) + Alerts/Webhooks + Custom Assistants |
| **V1 · Stage 5** | `V1-S5.1` – `V1-S5.3` | Promote accepted Chat Plans directly into Workflows, run a prioritized/`dependsOn` local queue, and survive laptop sleep/wake cleanly | Multi-model, paced, visually verified **Workflows** (Stage 4) + Scheduled Jobs + Heartbeat + Relay |
| **V1 · Stage 6** | `V1-S6.1` – `V1-S6.2` | Install and upgrade the one-click **V1 Solo / Founder Preset** (`quick-task`, `spec-to-pr`, `scaffold-readiness`, `docs-changelog`) backed by modular stores | Full V1 pull/fast-track **Software Factory** (Stage 5) executing queued specs in parallel |
| **V2** | `V2-1` – `V2-6` | Run a 24/7 headless or local multi-dev factory on a cloud web app with shared backlog leases, trusted PR/CI repair, preview-URL E2E, release prep, and ROI metrics | V1 Software Factory Preset |
| **V3** | `V3-1` – `V3-6` | Run a compliance-grade factory on a large legacy monolith with warm worktrees, read-only archaeology, characterization holdouts, shared-DB locks, and containerized sandboxes | V1 + V2 Software Factory |

---

## V1 — Solo / Founder (Stages 0–6)

### Stage 0 — Safe Self-Hosting Setup *(No Code Changes)*

**How to run this stage:** Pinned stable `code60` Gateway, **Connect → Providers**, **Manage → Health Check**, **Customize → Commands**, **Customize → Custom Assistants**, **Vector Codebase Search**, and **Manage → Usage**.

#### `V1-S0.1` — Isolate the factory host from the repository it modifies
> *As a solo developer bootstrapping Code60, I can run a pinned stable Code60 Gateway with its own state directory against `Code60 Live` so agent edits never destabilize or restart my running factory.*
- **Delivered:** Pinned host installation + isolated state directory targeting `Code60 Live`; verified via `Health Check`.

#### `V1-S0.2` — Standardize task specs and baseline token spend
> *As a solo developer, I can draft consistent task specs with explicit verification commands and record my pre-factory token spend per PR so I can measure throughput and cost gains as stages land.*
- **Delivered:** Repo `specs/ready/` convention, starter `$` commands (`$factory-spec`, `$factory-review-pr`), a "Factory Architect" Custom Assistant checking against [CONSTITUTION.md](../CONSTITUTION.md)/[ARCHITECTURE.md](../ARCHITECTURE.md)/[SECURITY.md](../SECURITY.md), and baseline metrics from **Manage → Usage**.

**Stage 0 exit milestone:** You have a safe host/target boundary and repeatable spec format ready to build Stage 1.

---

### Stage 1 — Trustworthy Single-Lane Verification & Safety Guards

**How to build this stage:** Interactive **Project Chat** with **`plan-first`** and **`challenge-the-plan`** **Tactics** → human-accepted **Plan** → parallel **Workers** supervised with **`implement-and-review`** → **Reviews** + **Terminal** (`npm run check` & PR creation).

#### `V1-S1.1` — Enforce real two-tier build & test checks in Workflows (`C2`, `I2`)
> *As a solo developer, I can configure fast inner checks (e.g. `tsc`, targeted Vitest) and full pre-delivery checks (e.g. `npm run check`, E2E) that Code60 runs directly as subprocesses so a workflow can never accept broken code based on LLM self-reports.*
- **Delivered:**
  - Engine executes Tier-1 inner checks on every worker submission and Tier-2 full checks before task/workflow acceptance, enforcing real exit codes, timeouts, and process-tree cleanup on pause/cancel.
  - Failing stdout/stderr is fed directly into the worker repair loop; verified check logs are passed to the independent verifier LLM as immutable evidence.
  - Optional 1× flake-rerun policy distinguishes transient test flakes from real regressions.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/contracts/workflows.ts](../src/contracts/workflows.ts).

#### `V1-S1.2` — Bootstrap fresh worktrees for stateful apps automatically
> *As a solo developer whose repo relies on gitignored `.env.local` files, build caches, or a local dev DB, I can configure an approved pre-task worktree bootstrap hook so every new workflow worktree is immediately buildable and testable.*
- **Delivered:**
  - Explicit, human-approved worktree bootstrap hook executed before the first worker/check turn.
  - Injects per-worktree env vars (`CODE60_LANE_ID`, `CODE60_LANE_PORT`, isolated schema name) and hydrates approved local dev env bindings/caches without committing secrets.
- **Key code surface:** [src/application/workflows.ts](../src/application/workflows.ts), [src/core/workflow-engine.ts](../src/core/workflow-engine.ts).

#### `V1-S1.3` — Protect sensitive files and cap blast radius deterministically (`I5`, `I6`)
> *As a solo developer running `autoApprove` workflows, I can declare protected paths that always pause for my sign-off and scope/diff-size limits that reject out-of-bounds edits automatically.*
- **Delivered:**
  - `protectedPaths` globs (e.g. `migrations/**`, `**/auth/**`, `**/billing/**`, `.github/workflows/**`, `CONSTITUTION.md`, `SECURITY.md`) force a `needs_input` human approval pause and tag the run **High Risk** even when `autoApprove: true`.
  - Optional `allowedPaths`, `maxFilesChanged`, and `maxLinesChanged` guards evaluate every candidate Git diff and reject out-of-scope edits back to the worker before verification.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/core/workflow-repository.ts](../src/core/workflow-repository.ts).

#### `V1-S1.4` — Survive transient provider rate limits and network errors (`S1`)
> *As a solo developer running unattended workflows, I want temporary HTTP 429 rate limits and network blips to back off and pause cleanly rather than failing my run or burning my code-repair allowance.*
- **Delivered:** Failure taxonomy separating auth-fatal errors, transient infra errors (exponential backoff + cross-lane provider circuit breaker), and code/test failures (repair loop).
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts).

**Stage 1 exit milestone:** You can launch a single-lane `Automate → Workflows` run on `Code60 Live` and trust that passing means real `npm run check` exit code `0`, clean scope/path safety, and resilience to rate limits.

---

### Stage 2 — Parallel Lanes, Reusable Repo-Tracked Templates & Automatic Cleanup

**How to build this stage:** First real dogfooding of **Automate → Workflows** (Stage 1 deterministic gates + verifier + repair loop) fed by specs drafted in **Project Chat (`plan-first`)**, supervised via **Workflow Player**, with interactive **Project Chat + Reviews** for UI polish.

#### `V1-S2.1` — Save, version, and reuse parameterized workflow templates in Git (`C1`)
> *As a solo developer, I can define reusable workflow templates with `{{variables}}` (stored in `.code60/workflows/*.json`) and start manual runs or Scheduled Jobs from them instead of cloning past executions.*
- **Delivered:**
  - Dedicated **Definitions** tab in **Automate → Workflows** supporting create, edit, version, and instantiate with typed inputs (`{{task}}`, `{{specPath}}`, `{{targetTests}}`, `{{baseBranch}}`).
  - Explicit human revision approval required whenever a repo-tracked template changes in Git (mirroring `.code60/mcp.json`).
  - Scheduled Workflow Jobs reference `definitionId` + `version` instead of duplicating inline `tasks[]`.
- **Key code surface:** Split [src/application/workflows.ts](../src/application/workflows.ts) into `WorkflowDefinitionStore`, `WorkflowRunService`, and UI form state; update [src/renderer/workflows.tsx](../src/renderer/workflows.tsx) and [src/contracts/automation.ts](../src/contracts/automation.ts).

#### `V1-S2.2` — Run 2–4 isolated workflows concurrently on the same repository (`C2`)
> *As a solo developer, I can run multiple independent workflows in parallel against the same repo without port, temp-dir, DB, or Docker container collisions.*
- **Delivered:**
  - Configurable per-repo concurrency cap (1–4 concurrent isolated worktrees), replacing the hardcoded 1-per-repo lock.
  - Per-lane allocated ports, isolated `TMPDIR`, unique Docker container labels/`COMPOSE_PROJECT_NAME`, and guaranteed teardown on finish, cancel, or timeout.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/application/workflows.ts](../src/application/workflows.ts), [src/gateway/workflow-automation.ts](../src/gateway/workflow-automation.ts).

#### `V1-S2.3` — Retain unlimited paginated run history and safely prune finished worktrees
> *As a solo developer running hundreds of workflows over time, I never hit a 1,000-run history ceiling and can automatically or manually clean up merged/terminal worktrees, branches, logs, and containers without risking active work.*
- **Delivered:**
  - Paginated SQLite workflow run store replacing the 1,000-entry / 16 MiB `registry.json` cap.
  - Manual + configurable background garbage collection (optionally coordinated with Core Heartbeat) that prunes terminal/merged worktrees, stale `code60/workflow-*` branches, old patch logs, and stopped lane containers while strictly preserving active, paused, uncertain, or unmerged work.
- **Key code surface:** [src/application/workflows.ts](../src/application/workflows.ts), [src/renderer/workflows.tsx](../src/renderer/workflows.tsx).

**Stage 2 exit milestone:** You can launch 2–4 parallel Code60 workflows simultaneously from reusable repo-tracked templates without colliding or filling up your SSD.

---

### Stage 3 — End-to-End Delivery (`local-merge` or Draft PR), Drift Sync & Attention Alerts

**How to build this stage:** **Parallel `Automate → Workflows`** instantiated from Stage 2's templates across 2–3 concurrent lanes on `Code60 Live` (Lane A: `StepExecutor` + holdouts; Lane B: `git-sync` + `git-deliver`; Lane C: Alerts + webhooks + Player UI), monitored via **Workflow Player** and **Usage**.

#### `V1-S3.1` — Compose multi-step workflows with isolated holdout checks (`C4`, `I2`)
> *As a solo developer, I can build workflows from composable step types (`agent`, deterministic `command`, human `gate`, `git-sync`, `git-deliver`) and attach read-only holdout tests that the coding agent cannot see or weaken.*
- **Delivered:** Pluggable `StepExecutor` engine architecture with node/edge state transitions and read-only holdout test execution outside the worker's writable tree.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/renderer/workflow-player.tsx](../src/renderer/workflow-player.tsx).

#### `V1-S3.2` — Automatically rebase and re-verify when `main` advances
> *As a solo developer running parallel lanes, I want a finishing workflow to fetch `origin/main`, rebase cleanly (or run a bounded conflict-repair turn), and re-verify checks automatically so concurrent lanes don't produce stale or conflicting branches.*
- **Delivered:** `git-sync` step detecting base-branch drift, performing clean rebase or bounded agent conflict resolution, and re-running deterministic checks before delivery.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/git/tasks.ts](../src/git/tasks.ts).

#### `V1-S3.3` — Deliver verified work via 1-click Local Merge or risk-tiered Draft PR (`C5`, `S7`)
> *As a solo developer, I can choose per workflow whether verified work merges locally into my target branch after my approval (working offline with zero GitHub ceremony) OR pushes and opens a risk-tiered GitHub Draft PR.*
- **Delivered:**
  - `git-deliver` mode **`local-merge`**: human approval gate showing verified diff & checks → clean local fast-forward/squash merge.
  - `git-deliver` mode **`draft-pr`**: conventional commit + push workflow branch + Draft PR body containing spec link, check exit codes/logs, verifier verdict, and **High Risk** rollback prompt if protected paths were modified; refuses direct pushes to protected branches.
  - Repo-tracked starter templates `.code60/workflows/code60-spec-to-pr.json` and `quick-task.json`.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/application/workflows.ts](../src/application/workflows.ts).

#### `V1-S3.4` — Receive in-app Alerts and outbound webhook pings when attention is needed
> *As a solo developer working in another window or away from my desk, I get alerted immediately when a workflow needs input, hits a protected-path gate, pauses on budget, fails, or is ready to merge/review.*
- **Delivered:** Workflow events wired into Code60's header **Alerts** bell plus an opt-in, privately configured **outbound webhook** (URL + optional signing secret in OS keychain) emitting compact non-secret JSON events (no prompts, transcripts, diffs, or secrets).
- **Key code surface:** [src/application/workflows.ts](../src/application/workflows.ts), Alerts store, private gateway/application webhook sink.

**Stage 3 exit milestone:** You have a true end-to-end **Task/Spec → Rebased, Verified Local Merge or Draft PR** loop with out-of-band notifications.

---

### Stage 4 — Multi-Model Roles, Subscription Pacing, Visual Screenshot Gates & Scoped MCP

**How to build this stage:** Stage 3's **`code60-spec-to-pr` Workflows** running across parallel lanes, producing synced, verified Draft PRs with **Alerts + outbound webhooks** and **Factory Architect** spec review.

#### `V1-S4.1` — Assign different providers/models per step with automatic fallback (`S6`)
> *As a solo developer, I can assign a fast coding model to implementation and a stronger reasoning (or alternate provider's) model to independent verification, with optional fallback if my primary provider degrades.*
- **Delivered:** Unified `ExecutionProfile` session runner shared across interactive `Run`, `WorkflowEngine`, and `automation` with per-step provider/model/reasoning bindings, fallback provider support, and a clean sandbox adapter hook for future containerized workers.
- **Key code surface:** [src/core/run.ts](../src/core/run.ts), [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/automation/executor.ts](../src/automation/executor.ts).

#### `V1-S4.2` — Pace background lanes to protect fixed-price coding subscriptions & enforce budgets (`I7`)
> *As a solo developer on a rolling 5-hour/weekly coding subscription, I can choose `Eco`, `Balanced`, or `Burst` pacing and set hard per-run and daily/weekly token/turn/wall-clock limits so background workflows never lock out my interactive chat or burn runaway spend.*
- **Delivered:** Pacing profiles (lane caps, inter-run cooldowns, lighter verifier defaults, reserved interactive headroom) and hard budget ceilings hooked to `Usage` that pause runs cleanly into `needs_input` + Alert/webhook.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/core/usage-store.ts](../src/core/usage-store.ts).

#### `V1-S4.3` — Visually review UI changes via desktop/mobile screenshots in Workflow Player (`I4`, `S7`)
> *As a solo developer building web interfaces, I can have a workflow capture desktop and mobile screenshots of the worktree app using `code60_browser` and inspect them inside a human `gate` step—approving visually or sending one-line feedback straight back to the worker.*
- **Delivered:** Opt-in `code60_browser` workflow verification step attaching desktop/mobile screenshot artifacts to `gate` steps in **Workflow Player** with inline feedback routing into the repair loop.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/application/browser-automation.ts](../src/application/browser-automation.ts), [src/renderer/workflow-player.tsx](../src/renderer/workflow-player.tsx).

#### `V1-S4.4` — Grant least-privilege per-tool MCP access with secret/PII redaction (`I3`, `I5`)
> *As a solo developer, I can allowlist specific MCP tools (e.g. read-only issue/doc lookup) for individual workflow steps without exposing destructive write tools or leaking secrets/PII into transcripts or Memory.*
- **Delivered:** Per-tool MCP allowlisting (upgrading from server-wide all-or-nothing), workflow role support in [src/application/mcp-configuration.ts](../src/application/mcp-configuration.ts), and pattern-based secret/PII redaction on external MCP tool outputs.
- **Key code surface:** [src/application/mcp-configuration.ts](../src/application/mcp-configuration.ts), [src/application/mcp-runtime.ts](../src/application/mcp-runtime.ts), [src/core/workflow-engine.ts](../src/core/workflow-engine.ts).

**Stage 4 exit milestone:** You can run multi-model, MCP- and browser-verified, visually reviewed workflows that respect your subscription quota and budget caps.

---

### Stage 5 — Low-Ceremony Solo Intake (Chat/Plan → Workflow + Queue) & Sleep/Wake Survival

**How to build this stage:** Stage 4's multi-model, paced, visually verified **`code60-spec-to-pr` Workflows** across parallel lanes + **Scheduled Jobs** / **Core Heartbeat** + **Relay / Project Chat**.

#### `V1-S5.1` — Promote an accepted Chat Plan straight into a durable Workflow (`C1`)
> *As a solo developer brainstorming in Project Chat or Relay, I can click one button on an accepted **Plan** (or ask the orchestrator to draft a workflow) to launch it directly as a durable background Workflow with zero extra spec-file ceremony.*
- **Delivered:** Narrow read/propose Workflow & Automation Ports in `ApplicationHost`, 1-click **Run as Workflow** action on accepted Plans, and scoped read/propose orchestrator MCP tools in [src/contracts/mcp-tools.ts](../src/contracts/mcp-tools.ts) (preserving human approval to start).
- **Key code surface:** [src/application/controller.ts](../src/application/controller.ts), [src/application/plans.ts](../src/application/plans.ts), [src/contracts/mcp-tools.ts](../src/contracts/mcp-tools.ts).

#### `V1-S5.2` — Run a prioritized, dependency-aware local task queue (`S4`)
> *As a solo developer with a backlog of tasks in `specs/ready/` (or Code60's task list), I can let Code60 triage vague items before burning coding tokens, hold `dependsOn` tasks until prerequisite merges land, prioritize urgent items, quarantine poison-pill failures, and auto-refresh open branches/PRs when `main` advances.*
- **Delivered:** Pluggable `TriggerSource` seam (`schedule`, local `queue`, `workflow-completed`, `base-branch-advanced`) with read-only intake triage pre-check, `dependsOn` resolution, priority ordering, and dead-letter quarantine after `maxAttempts`.
- **Key code surface:** [src/automation/scheduler.ts](../src/automation/scheduler.ts), [src/contracts/automation.ts](../src/contracts/automation.ts).

#### `V1-S5.3` — Close my laptop lid mid-run without losing progress (`S1`)
> *As a solo developer working on a laptop, I can close the lid mid-workflow and reopen it hours later with active runs cleanly paused/reconnected instead of crashed or burning retries on dropped connections.*
- **Delivered:** OS clock-jump / suspended-stream detection with graceful pause and clean ACP/MCP reconnect on wake.
- **Key code surface:** [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/automation/scheduler.ts](../src/automation/scheduler.ts).

**Stage 5 exit milestone:** You have a complete, frictionless solo founder factory—chat or queue tasks, close your laptop, get alerted when screenshots or PRs are ready, and ship with 1 click.

---

### Stage 6 — Modular Stores & One-Click V1 "Solo / Founder" Software Factory Preset

**How to build this stage:** The full Stage 5 V1 Software Factory executing queued `controller.ts` extraction, Role Profile, `.code60/factory.json`, and Carbon Installer UI specs in parallel lanes with two-tier checks, visual screenshot gates, `git-sync`, budget caps, and Alerts/webhooks.

#### `V1-S6.1` — Define reusable Agent Role Profiles, custom Tactics & universal `$` Commands
> *As a solo developer, I can define reusable Agent Roles (instructions + model/MCP defaults) usable in both chat and workflow steps, author custom Tactics, and invoke `$` Commands in Relay and Custom Assistants as well as Project Chats.*
- **Delivered:** Standalone customization stores extracted out of [src/application/controller.ts](../src/application/controller.ts) with uniform Scope + Revision + Approval contracts, generalized Role Profiles ([src/application/custom-agent-store.ts](../src/application/custom-agent-store.ts)), data-driven Tactics ([src/contracts/tactics.ts](../src/contracts/tactics.ts)), and universal `$` command expansion.

#### `V1-S6.2` — Install, approve, and upgrade the V1 Solo/Founder Factory Preset in one guided flow
> *As a solo developer opening a greenfield or existing repo, I can apply the built-in **Solo / Founder Software Factory Preset** in one guided setup that writes a reviewable `.code60/factory.json` manifest (keeping secrets private local), includes ready-to-use workflows, and supports non-destructive preset upgrades or clean removal.*
- **Delivered:**
  - Versioned `.code60/factory.json` manifest schema + explicit human revision approval (invalidated on Git diff, mirroring `.code60/mcp.json`).
  - Guided Carbon Preset Installer binding repo, base branch, providers/models, pacing, bootstrap hook, diff guards, and optional webhook/MCP templates.
  - Four bundled V1 templates:
    1. **`quick-task`** (fast-track Chat/Plan → checks → optional visual screenshot gate → `local-merge` or `draft-pr`)
    2. **`spec-to-pr`** (full two-tier verified + synced Draft PR pipeline, dogfooded on `Code60 Live`)
    3. **`scaffold-readiness`** (Day-1 greenfield scaffolder proposing `AGENTS.md`, linter, typecheck, and smoke tests)
    4. **`docs-changelog`** (lightweight template for docs, landing-page copy, and release notes)
  - Non-destructive upstream preset upgrade (3-way diff preserving user edits) and clean disable/uninstall.
  - Updated [src/contracts/knowledge.ts](../src/contracts/knowledge.ts), C4 model/docs (`npm run c4:check`), and regenerated capabilities (`npm run generate:capabilities && npm run kb:check`).

**Stage 6 exit milestone:** **V1 Solo / Founder Software Factory ships**—validated end-to-end by having built Stage 6 of Code60 itself.

---

## V2 — Small Team, Modern Stack + Cloud

Extends V1 for a 2–10 developer team shipping a cloud web app on the exact same `.code60/factory.json` manifest:

- **`V2-1` — Share one GitHub/Linear backlog without duplicate PRs:** *As a teammate sharing a backlog, I want external atomic claim/lease markers (`factory-claimed:<user>` with heartbeat/expiry, or `assignee:@me` default) so two developers' Code60 instances never race on the same ticket.*
- **`V2-2` — Automate PR review & CI failure fixes safely on shared/public repos (`I5`):** *As a maintainer, I want a `pr-repair` workflow gated by a strict trusted-author allowlist so only approved teammates' PR comments and failed CI logs trigger automated fixes—blocking prompt injection and escalating flaky CI.*
- **`V2-3` — Run the team factory 24/7 off developer laptops (`S4`):** *As a team lead, I want an always-on headless Linux/Docker factory runner (evolving [src/gateway/container.ts](../src/gateway/container.ts)) that works overnight queues with shared org-wide concurrency and rate-limit coordination.*
- **`V2-4` — Verify live cloud PR Preview URLs before human review (`I1`, `I4`):** *As a web developer, I want a `wait-for-deployment` + `browser-verify` step that runs `code60_browser` E2E and screenshot checks against the PR's live Vercel/AWS Preview URL and attaches evidence to the PR.*
- **`V2-5` — Automate release prep, safe host upgrades & post-release hotfixes (`I8`):** *As a maintainer, I want a preflight dry-run smoke test, a `release-prep` workflow (semver, changelog/doc-drift audit, packaging gates, human publish gate per [knowledge/operations/releasing.md](../knowledge/operations/releasing.md)), operational drain + canary host upgrade, and a reproduce-first/`git bisect` hotfix template.*
- **`V2-6` — Measure team factory ROI & evolve rules from failures (`S2`, `N3`):** *As a team lead, I want an outcome dashboard (PR merge rate, first-pass rate, repair ratio, cost per merged PR, template v1 vs. v2 comparison) plus a postmortem workflow proposing updates to `AGENTS.md` and `.code60/factory.json`—packaged as the **V2 Cloud Web App Team Preset**.*

---

## V3 — Small Team, Legacy Stack, Stricter Security + Compliance

Extends V1 + V2 for regulated enterprises and large legacy monoliths without changing the core manifest schema:

- **`V3-1` — Eliminate 15-minute cold builds on giant monoliths:** *As a legacy-monolith developer, I want an optional warm worktree pool (`git reset` + `git clean` preserving `target/`, `.gradle`, `vendor/`) so workflows start in seconds instead of cold-compiling every run.*
- **`V3-2` — Run parallel coding while serializing shared legacy DB checks:** *As a developer whose integration tests hit a non-Dockerized shared Dev DB, I want step-level `resourceLock` tags so coding and unit tests stay parallel across lanes while shared-DB checks serialize cleanly.*
- **`V3-3` — Map and audit undocumented legacy code with zero write risk:** *As a risk-averse architect onboarding a 10-year-old monolith, I want a `readOnly: true` archaeology workflow mode that rejects all file writes and outputs module maps, risk audits, and draft `AGENTS.md` files.*
- **`V3-4` — Fix untested legacy modules without silent regressions (`C4`, `I6`):** *As a legacy maintainer, I want a `characterize-and-fix` template that first proves current `baseline` behavior with frozen characterization holdout tests and only then applies a surgical fix inside strict Stage 1 `allowedPaths` and LOC fences.*
- **`V3-5` — Enforce enterprise provider allowlists & compliance provenance (`I5`, `S3`):** *As a compliance-bound team lead, I want a hard provider allowlist that blocks unapproved providers/fallbacks and an exportable provenance audit bundle per PR (ticket ID, plan/gate approvers, exact model versions, check exit codes).*
- **`V3-6` — Isolate workers in containers & coordinate multi-repo changes (`C3`, `S5`):** *As a platform architect, I want containerized worker sandboxes (enforced filesystem/network/resource limits via Stage 4's sandbox hook) and cross-repo workflows with cross-repo `dependsOn`—packaged as the **V3 Legacy / Regulated Monolith Preset**.*

---

## Ongoing Self-Hosting & Constitutional Guardrails (All Versions)
- **Host/Target isolation:** Keep the host Code60 Gateway pinned to a known-good release while developing against `Code60 Live`; upgrade the host manually only after a stage merges to `main` and passes verification.
- **No unapproved merges to `main`:** Both `local-merge` and `draft-pr` require explicit human approval before changing `main`.
- **Approval on repo config drift:** Any Git change to `.code60/factory.json` or `.code60/workflows/*` invalidates prior local approval until explicitly reviewed and re-approved (preserving `SEC-*` trust boundaries in [SECURITY.md](../SECURITY.md)).
- **Zero-trust external inputs:** Enforce per-tool MCP allowlists, output redaction, and (in V2+) trusted-author allowlists on external issues and PR comments.
