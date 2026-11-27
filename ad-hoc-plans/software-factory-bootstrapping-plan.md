# Code60 Software Factory Bootstrapping Plan (V1 / V2 / V3)

This plan sequences Code60's software-factory refactors for **self-hosting first** under a standardized three-release product progression, aligned with [Code60 Software Factory Definition V1.0 (`KB-GOV-001`)](../knowledge/governance/software-factory-definition.md), [CONSTITUTION.md](../CONSTITUTION.md), and [SECURITY.md](../SECURITY.md):

- **V1 — Solo / Founder** *(Primary focus — Stages 0–6 below)*: Fast, low-ceremony, high-leverage local factory for one developer/founder (and for bootstrapping `Code60 Live` itself toward `L4` supervised factory operation across `C1–C5` + core `I2`, `I3`, `I5`, `I7`, `S1`, `S6`, `S7`).
- **V2 — Small Team, Modern Stack + Cloud**: Multi-developer backlog coordination, trusted PR/CI loops, cloud preview verification, team telemetry, and an always-on headless container runner (`I1`, `I4`, `I8`, `S2`, `S4`).
- **V3 — Small Team, Legacy Stack, Stricter Security + Compliance**: Heavy monolith warm worktrees, read-only archaeology, characterization-test holdouts, shared-DB locks, strict enterprise provider allowlists, compliance audit bundles, containerized worker sandboxes, and multi-repo workflows (`C3`, `I5`, `I6`, `S3`, `S5`).

All three releases build on the **same core primitives and repo-tracked `.code60/factory.json` manifest** (non-secret configuration tracked in Git with explicit human revision approval, mirroring project `.code60/mcp.json`; secrets, provider credentials, webhook signing keys, and approvals stay strictly in Code60's private local stores / OS keychain per `SEC-*` boundaries).

---

## V1 Bootstrapping Progression (Solo / Founder)

```mermaid
flowchart TD
  S0["Stage 0: Self-Hosting Baseline\n(Host Separation + Interactive Tactics)"]
  S1["Stage 1: Two-Tier Checks, Bootstrap Hook, Diff Guards & Backoff\n(Trustworthy single-lane foundation)"]
  S2["Stage 2: Parallel Lanes, Repo-Tracked Templates, Isolation & GC\n(Multi-worktree lanes + SQLite history + cleanup)"]
  S3["Stage 3: StepExecutors, Git Sync, Local/PR Delivery & Webhooks\n(Local-merge or Draft PR + attention alerts)"]
  S4["Stage 4: ExecutionProfile, Eco Pacing, Visual Gates & Scoped MCP\n(Per-role models, screenshots, budgets, redaction)"]
  S5["Stage 5: Low-Ceremony Intake, Plan Promotion & Sleep/Wake\n(Chat/Plan fast-track + local queue)"]
  S6["Stage 6: Modular Stores & V1 Solo/Founder Preset\n(Extract controller.ts + ship V1 preset)"]
  V2["V2: Small Team, Modern Stack + Cloud"]
  V3["V3: Small Team, Legacy Stack + Compliance"]

  S0 --> S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> V2 --> V3
```

| Stage | Primary Build Vehicle (Code60 Features Used) | Key V1 Capabilities Unlocked | `KB-GOV-001` Mapping |
| --- | --- | --- | --- |
| **0** | Pinned host Gateway, Project Chat, `plan-first` / `challenge-the-plan` Tactics, `$ Commands`, Custom Assistants, Vector Codebase Search, Health Check, Usage | Safe host/target separation & repeatable spec conventions | `C1` baseline |
| **1** | Project Chat, accepted Plans, parallel Workers, `implement-and-review` Tactic, Reviews, Terminal | Engine-enforced two-tier checks, worktree env bootstrap, `protectedPaths` & scope/LOC fences, transient infra backoff | `C2`, `I2`, `I5`, `S1` |
| **2** | Project Chat (`plan-first`) + single-lane **Workflows** (Stage 1 gates) + Workflow Player | Parallel lanes (1–4/repo), repo-tracked parameterized templates, per-lane port/Docker/DB isolation, SQLite run history & safe worktree GC | `C1`, `C2`, `S1` |
| **3** | Parallel **Workflows** from Stage 2 templates + Workflow Player + Alerts + Usage | Pluggable `StepExecutor`s, `git-sync` rebase, dual **`local-merge` + `draft-pr`** delivery, holdouts, generic outbound webhooks + in-app Alerts | `C4`, `C5`, `I2`, `S7` |
| **4** | Parallel **Workflows** (Stage 3) + Custom Assistants + Webhooks/Alerts | Multi-model `ExecutionProfile`, **subscription Eco/Pacing**, **visual screenshot review gates**, per-tool MCP + redaction, budget caps | `I3`, `I4`, `I5`, `I7`, `S6`, `S7` |
| **5** | Multi-model, visually verified, paced **Workflows** (Stage 4) + Scheduled Jobs + Heartbeat + Relay | **1-click Chat/Plan → Workflow fast-track**, local queue `TriggerSource` (`dependsOn`, triage, priorities, dead-letter), laptop sleep/wake recovery | `C1`, `S1`, `S4` |
| **6** | Full V1 pull/fast-track **Software Factory** (Stage 5) running on `Code60 Live` | Modular stores + **V1 Solo/Founder Preset** (`quick-task`, `spec-to-pr`, `scaffold-readiness`, `docs-changelog`) | `L4` Solo Factory |

---

## V1 Detailed Stages (Solo / Founder)

### Stage 0 — Self-Hosting Baseline (No Code Changes)

Establish a safe boundary between the Code60 instance *running* the factory and the `Code60 Live` repository being *modified*, plus lightweight spec conventions.

#### Work to Be Done
- Run a **pinned, stable installed `code60` Gateway** with its own state directory as the factory host—never run factory automation from the dev checkout it is mutating.
- Define a lightweight task/spec convention (e.g. `specs/ready/`) listing scope, non-goals, optional `dependsOn` links, and exact verification commands (`npm run check`, targeted Vitest suites, browser/containerized E2E filters).
- Create starter `$` commands (e.g. `$factory-spec`, `$factory-review-pr`) and a `Custom Assistant` ("Factory Architect") to critique specs against [CONSTITUTION.md](../CONSTITUTION.md), [ARCHITECTURE.md](../ARCHITECTURE.md), and [SECURITY.md](../SECURITY.md) before execution.
- Configure **Providers** and saved **Model & Reasoning** defaults and record a baseline on the **Usage** page.

#### Code60 Features to Use
- **Connect → Providers** and **Composer → Model** defaults.
- **Manage → Health Check** (verify backend, scheduler, providers, disk space, and stores).
- **Customize → Commands** (`$create-command`, `$plan`), **Customize → Custom Assistants**, and **Vector Codebase Search**.
- **Manage → Usage** (baseline token burn per PR before automation).

#### New Resulting Capabilities
- Safe self-hosting operational boundary (host Gateway decoupled from target checkout).
- Standardized task/spec format ready to drive Stage 1 and subsequent workflow templates.

---

### Stage 1 — Deterministic Two-Tier Checks, Worktree Bootstrap, Diff Guards & Error Taxonomy

Make `WorkflowEngine` trustworthy enough for real codebases (`Code60 Live` and solo/web-app repos) right from single-lane dogfooding.

#### Work to Be Done
- **Engine-executed two-tier verification gates:** Modify [src/core/workflow-engine.ts](../src/core/workflow-engine.ts) so checks execute **directly in the engine** as bounded subprocesses (real exit codes, timeouts, process-tree cleanup on pause/cancel, bounded stdout/stderr capture) instead of trusting LLM self-reported JSON:
  - **Tier 1 (Fast inner checks):** Targeted checks (e.g. `tsc`, changed-file lint/Vitest) run on every `worker` submission inside the repair loop so iteration stays fast.
  - **Tier 2 (Full pre-delivery checks):** Full gates (e.g. `npm run check`, browser/containerized E2E) run once inner checks pass and before final task/workflow acceptance, with an optional **1× flake rerun** policy.
  - Feed exact failing check output directly into `r.feedback` for the repair loop, and supply verified check artifacts to the independent verifier LLM.
- **Worktree dev-env & stateful service bootstrap hook:** Explicit, human-approved pre-task hook hydrating gitignored dev env files (e.g. approved `.env.local` bindings), dependency/model caches, and per-worktree env vars (`CODE60_LANE_ID`, `CODE60_LANE_PORT`, isolated DB schema names) before the first `worker` or `command` check runs.
- **Deterministic diff guards — protected paths & scope/blast-radius fences:** Evaluate every candidate Git diff in `WorkflowEngine` before verification/acceptance:
  - **`protectedPaths`:** Glob patterns (e.g. `migrations/**`, `infra/**`, `**/auth/**`, `**/billing/**`, `.github/workflows/**`, `CONSTITUTION.md`, `SECURITY.md`) that automatically pause in `needs_input` for explicit human sign-off even under `autoApprove: true` (flagging the run **High Risk**).
  - **`allowedPaths` + `maxFilesChanged` / `maxLinesChanged`:** Optional per-task scope fence and blast-radius limits that reject out-of-scope edits back to the worker (or escalate to `needs_input`) before invoking verification.
- **Transient infra error classification & backoff:** Separate transient provider/network/429 errors from auth-fatal errors and code failures in [src/core/workflow-engine.ts](../src/core/workflow-engine.ts). Apply exponential backoff and a cross-lane provider circuit-breaker pause instead of immediately burning `plan.retries`.
- Unit and integration tests covering two-tier checks, flake rerun, bootstrap hooks, diff guards, cancellation cleanup, and transient backoff.

#### Code60 Features to Use
*(Still primarily interactive—`WorkflowEngine` is not yet self-verifying.)*
- **Project Chat** with **`plan-first`** and **`challenge-the-plan`** **Tactics** → human-accepted **Plan**.
- **Workers** in isolated Git worktrees bound to `planTaskId`, supervised via **`implement-and-review`** **Tactic**.
- **Reviews** (read-only diffs + anchored code references) and **Checkpoints / Undo**.
- **Right-sidebar Terminal** tab for `npm run check` and manual PR creation.

#### New Resulting Capabilities
- **Fast, non-hallucinated two-tier verification** with flake tolerance.
- **Stateful app worktree readiness** out of the box (`.env.local`, isolated DB/deps).
- **Deterministic blast-radius & sensitive-path protection** even under `autoApprove`.
- **Resilient unattended execution** against transient provider rate limits and network errors.

---

### Stage 2 — Parallel Lanes, Repo-Tracked Parameterized Templates, Lane Isolation & Garbage Collection

Unlock safe concurrent worktree pipelines on the same repository, introduce repo-tracked versioned workflow definitions, and remove the 1,000-run JSON ceiling.

#### Work to Be Done
- **Split `DesktopWorkflows` ([src/application/workflows.ts](../src/application/workflows.ts)):**
  1. `WorkflowDefinitionStore` — versioned, **parameterized** workflow templates (`{{task}}`, `{{specPath}}`, `{{targetTests}}`, `{{baseBranch}}`) supporting **repository-tracked definitions** (e.g. `.code60/workflows/*.json`, requiring explicit human revision approval before execution—mirroring project `.code60/mcp.json`—plus private local drafts).
  2. `WorkflowRunService` — run records referencing `definitionId` + `version` + resolved inputs.
  3. Ephemeral form/picker/draft session controller.
- **SQLite-backed paginated run history & safe GC:**
  - Replace the 16 MiB / 1,000-entry `registry.json` cap in [src/application/workflows.ts](../src/application/workflows.ts) with paginated SQLite run storage.
  - Add explicit **retention & garbage collection** (manual + configurable background pruning, optionally coordinated with Core Heartbeat maintenance) for terminal/merged worktrees, stale `code60/workflow-*` branches, old patch logs, and stopped lane Docker containers—never touching active, paused, uncertain, or unmerged worktrees.
- **Lift 1-workflow-per-repo lock + per-lane environment isolation:**
  - Replace hardcoded 1-per-repo checks in [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), [src/application/workflows.ts](../src/application/workflows.ts), and [src/gateway/workflow-automation.ts](../src/gateway/workflow-automation.ts) with a configurable per-repo lane cap (1–4 concurrent isolated worktrees).
  - Extend Stage 1's bootstrap hook with dynamic non-colliding port allocation, unique Docker container labels/`COMPOSE_PROJECT_NAME`, isolated `TMPDIR`, and guaranteed container/process teardown on cancel/timeout/completion.
- Update [src/renderer/workflows.tsx](../src/renderer/workflows.tsx) (true **Definitions** CRUD + approval banner for changed repo-tracked definitions + instantiate + paginated history + prune/archive controls) and [src/contracts/automation.ts](../src/contracts/automation.ts) (Scheduled Workflow Jobs reference `definitionId` + `version`).

#### Code60 Features to Use
*(First real dogfooding of `Workflows`!)*
- **Custom Assistant ("Factory Architect")** + **Project Chat (`plan-first`)** to slice Stage 2 into bounded specs.
- **Automate → Workflows** (running Stage 1's two-tier deterministic checks, worktree bootstrap hook, diff guards, and infra backoff) for backend store, GC, and lane-isolation tasks.
- **Workflow Player** + **Project Chat + Reviews** for renderer UI polish.

#### New Resulting Capabilities
- **Multi-lane parallel execution** (1–4 isolated concurrent workflows on one repo without port, DB, or Docker collisions).
- **Reusable repo-tracked parameterized workflow templates** shared across manual runs and Scheduled Jobs.
- **Sustained long-running operation**: no 1,000-run registry cliff and bounded disk/Docker footprint.

---

### Stage 3 — Pluggable `StepExecutor`s, Base-Branch Sync, Dual Delivery (`local-merge` + `draft-pr`) & Outbound Webhooks

Close the loop from a task/spec to either a **1-click local merge** (for zero-ceremony solo speed / offline work) or a **synced, risk-tiered Draft PR** (for protected branches like `Code60 Live`), with out-of-band webhook alerts + in-app Alerts.

#### Work to Be Done
- **Pluggable `StepExecutor` architecture:** Refactor `WorkflowEngine.drive()` ([src/core/workflow-engine.ts](../src/core/workflow-engine.ts)) to separate durable SQLite orchestration from typed step executors and node/edge state transitions:
  - `agent` step (worker or verifier turn with structured output validation)
  - `command` step (engine-executed deterministic gate + optional read-only holdout check isolation for `C4`)
  - `gate` step (explicit human approval checkpoint—also triggered automatically by Stage 1's `protectedPaths` rules)
  - **`git-sync` step:** fetch `origin/<baseBranch>`, detect base-branch drift when another lane merged to `main`, rebase cleanly (or run a bounded conflict-resolution worker turn), and re-run deterministic checks before delivery.
  - **`git-deliver` step with dual modes:**
    - **`local-merge` mode (Solo Fast-Track):** pauses at an explicit human approval `gate` showing the verified diff & checks, then performs a clean local fast-forward or squash merge into the target branch (works completely offline, zero GitHub ceremony).
    - **`draft-pr` mode (Protected Branches / `Code60 Live`):** creates a conventional commit on the workflow branch, pushes to remote, and opens/updates a **Draft PR** with check logs, verifier verdict, and **Risk Tier badge** (`Standard` vs. `High Risk` + required rollback notes). Strictly refuses direct pushes to protected branches.
- **Attention routing (in-app Alerts + generic outbound webhook):** Wire workflow attention states (`needs_input`, protected-path gate, budget pause, fatal failure, circuit-breaker open, run ready for merge/review) into Code60's existing app-wide **Alerts** system and an opt-in, privately configured **outbound webhook** sink (URL + optional signing secret in OS keychain/private state emitting compact, non-secret JSON events).
- Commit Code60's reusable **`code60-spec-to-pr`** template and a lightweight **`quick-task`** template into `.code60/workflows/`.

#### Code60 Features to Use
*(First multi-lane parallel bootstrapping!)*
- **Parallel `Automate → Workflows`** instantiated from Stage 2's templates across 2–3 concurrent lanes on `Code60 Live`:
  - *Lane A*: Core `StepExecutor` abstraction & holdout runner in `src/core`.
  - *Lane B*: `git-sync` (rebase/conflict-repair) + dual-mode `git-deliver` (`local-merge` + `draft-pr`).
  - *Lane C*: Alerts integration + generic outbound webhook sink + Workflow Player step rendering.
- **Workflow Player**, **Alerts**, and **Manage → Usage** to supervise parallel lanes and token spend.

#### New Resulting Capabilities
- **Flexible solo & protected-branch delivery**: 1-click offline `local-merge` for fast solo iteration *and* synced, risk-tiered `draft-pr` for protected branches.
- **In-app + out-of-band attention alerts** (header Alerts bell + generic webhook for Slack, Discord, ntfy, or custom endpoints).
- **Extensible step engine & holdout verification** ready for visual review gates, MCP steps, and V2/V3 extensions.

---

### Stage 4 — Unified `ExecutionProfile`, Subscription Eco/Pacing, Visual Screenshot Gates, Scoped MCP & Budgets

Unify the three divergent ACP session stacks so solo founders can mix models, pace fixed-price subscriptions without locking out interactive chat, visually inspect UI changes inside Workflow Player, and safely use MCP/browser tools in workflows.

#### Work to Be Done
- **Unified Agent Execution Runtime (`ExecutionProfile`):** Unify ACP session launch across [src/core/run.ts](../src/core/run.ts), [src/core/workflow-engine.ts](../src/core/workflow-engine.ts), and [src/automation/executor.ts](../src/automation/executor.ts):
  - **Per-step/per-role provider & model/reasoning selection** + optional **provider fallback policy** when Stage 1's circuit breaker trips.
  - Clean **sandbox adapter hook** so containerized worker isolation (`C3`) attaches once for all surfaces.
- **Subscription Eco / Pacing profiles:** Add pacing controls (`Eco`, `Balanced`, `Burst`) on lanes and `ExecutionProfile`—limiting active concurrency (e.g. 1 lane in `Eco`), adding optional inter-run cooldowns, choosing lighter models for routine verification, and reserving headroom so background workflows don't exhaust rolling 5-hour coding subscription windows and lock out interactive chat.
- **Per-tool MCP allowlisting, `code60_browser` & output redaction:**
  - Extend `McpConnectorRole` in [src/application/mcp-configuration.ts](../src/application/mcp-configuration.ts) for allowlisted workflow steps (replacing hardcoded `mcpServers: []` in [src/core/workflow-engine.ts](../src/core/workflow-engine.ts)) plus opt-in `code60_browser`.
  - Support **per-tool allowlists** (read-only vs. write tools) and **pattern-based secret/PII redaction** on external MCP outputs before persisting to transcripts or `Memory`.
- **Visual Screenshot Review Gates:** Allow a `browser` verification step (using `code60_browser`) to capture desktop + mobile screenshots of the worktree app and attach them directly to a human `gate` step inside Workflow Player, letting the founder approve visually or enter one-line visual feedback straight into a worker repair pass.
- **Per-run & daily/weekly budget caps:** Hard token/turn/wall-clock ceilings wired to `Usage` that pause cleanly into `needs_input` + Stage 3 Alert/webhook.

#### Code60 Features to Use
- **Stage 3's `code60-spec-to-pr` Workflow template** across parallel lanes producing synced, verified Draft PRs.
- **Stage 3 Alerts + outbound webhooks** for `needs_input`, protected-path gates, and ready Draft PRs.
- **Custom Assistant ("Factory Architect")** + **Connect → MCP Servers** + **Manage → Usage**.

#### New Resulting Capabilities
- **Subscription-friendly solo autonomy**: pace background lanes to survive rolling subscription windows while keeping interactive chat responsive.
- **Visual UI sign-off inside Workflows**: review desktop/mobile screenshots right inside Workflow Player before merging UI changes.
- **Multi-model, MCP-connected, cost-bounded workflows** with least-privilege tool scoping and output redaction.

---

### Stage 5 — Low-Ceremony Solo Intake (`Plan` → Workflow + Local Queue) & Sleep/Wake Resilience

Eliminate manual workflow wiring for solo founders by turning chat conversations, accepted Plans, and lightweight local task lists straight into queued factory runs that survive laptop lid-closes.

#### Work to Be Done
- **Low-ceremony Chat / Plan → Workflow Fast-Track:**
  - Inject narrow read/propose-only **Workflow & Automation Ports** into `ApplicationHost`.
  - Add **1-click Plan → Workflow promotion** (launch a human-accepted interactive `Plan` directly as a durable `Workflow` using a chosen template, with zero extra spec-file ceremony).
  - Add scoped read/propose orchestrator MCP tools in [src/contracts/mcp-tools.ts](../src/contracts/mcp-tools.ts) so Relay / Project Chats can draft, queue, inspect, and triage workflow runs (human approval still required to start or alter policies).
- **Pluggable `TriggerSource` seam & local queue intelligence:**
  - Refactor [src/automation/scheduler.ts](../src/automation/scheduler.ts) and [src/contracts/automation.ts](../src/contracts/automation.ts) to support `schedule`, local `queue` (`specs/ready/` or Code60-managed task queue), `workflow-completed`, and `base-branch-advanced` (auto-run `git-sync` + recheck on open branches/PRs when `main` moves).
  - Add lightweight read-only **intake triage pre-check** (bounce ambiguous items before spinning up a coding worktree), **`dependsOn` sequencing**, **priority ordering**, and **dead-letter quarantine** after max failed attempts.
- **Graceful laptop sleep/wake recovery:** Cleanly handle OS clock jumps and broken ACP/MCP streams across laptop lid-close/wake—resuming or pausing runs safely without corrupting state or falsely burning retries.

#### Code60 Features to Use
- **Multi-model, paced, MCP-connected `code60-spec-to-pr` Workflows** (Stage 4) across parallel lanes + **visual screenshot gates** for UI work + **Alerts & outbound webhooks**.
- **Automate → Scheduled Jobs** (referencing Stage 2 templates) and **Core Heartbeat** for recurring repo health/maintenance sweeps.
- **Chat → Relay** + **Project Chat** for design and PR review.

#### New Resulting Capabilities
- **Frictionless solo founder loop**: brainstorm in chat → accept a `Plan` (or drop quick tasks into the local queue) → Code60 paces multi-model lanes, verifies code + desktop/mobile screenshots, handles `main` drift, survives laptop sleep/wake, fires alerts/webhooks, and finishes with 1-click `local-merge` or `draft-pr`.

---

### Stage 6 — Modular Stores & Ship the V1 "Solo / Founder" Software Factory Preset

Use the fully bootstrapped V1 factory to decompose `controller.ts` and package the complete **V1 Solo / Founder Software Factory Preset** tracked cleanly in `.code60/factory.json`.

#### Work to Be Done
- **Modularize customization stores:** Carve customization domains out of [src/application/controller.ts](../src/application/controller.ts) into standalone stores sharing a uniform **Scope + Optimistic Revision + Human Approval + Preview/Apply/Rollback** contract (`bundled | user | repo-approved | preset`).
- **Unified Role Profiles & extensible Tactics/Commands:**
  - Generalize `CustomAgent` ([src/application/custom-agent-store.ts](../src/application/custom-agent-store.ts)) into reusable **Agent Role Profiles** (instructions + optional `ExecutionProfile` defaults) usable both in chat and in Workflow steps.
  - Make **Tactics** ([src/contracts/tactics.ts](../src/contracts/tactics.ts)) data-driven and user/preset-extensible; enable `$ Commands` in Relay and Custom Assistants.
- **Repo-tracked `.code60/factory.json` & Guided V1 Preset Installer:**
  - Declarative, versioned repo manifest storing non-secret factory configuration (Role Profiles, Tactics, `$ Commands`, Workflow Templates, bootstrap hook, diff guards, pacing/trigger defaults, opt-in MCP server IDs + per-tool allowlists).
  - Secrets, provider logins, webhook signing keys, personal budget overrides, and **explicit human revision approvals** (invalidated whenever `.code60/factory.json` changes in Git) stay strictly in Code60's private local stores.
  - Ship the **V1 Solo / Founder Preset** bundling:
    1. **`quick-task`**: low-ceremony Chat/Plan → two-tier checks → optional visual screenshot gate → `local-merge` or `draft-pr`.
    2. **`spec-to-pr`**: full spec → two-tier checks → independent verifier → `git-sync` → risk-tiered `draft-pr` (dogfooded on `Code60 Live`).
    3. **`scaffold-readiness`**: Day-1 greenfield scaffolder that inspects a new repo and proposes initial `AGENTS.md`, linter, typecheck, and smoke-test scripts.
    4. **`docs-changelog`**: lightweight template for docs, landing-page copy, and release notes.
  - Support non-destructive upstream preset upgrades (3-way diff preserving user edits) and clean preset disable/uninstall.
- Update [src/contracts/knowledge.ts](../src/contracts/knowledge.ts), C4 model/pages per `CON-3.1.2` (`npm run c4:check`), and regenerate semantic capability docs via `npm run generate:capabilities` and `npm run kb:check`.

#### Code60 Features to Use
- **The full Stage 5 V1 Software Factory**: promote accepted **Plans** or queue `controller.ts` extraction specs (with `dependsOn` ordering), Role Profile migration, `.code60/factory.json` contracts, and Carbon Installer UI specs into parallel multi-model lanes with two-tier checks, visual screenshot gates, `git-sync`, budget caps, and webhook/in-app alerts.
- **Human role**: architectural spec authoring, visual/Draft PR review, and merge approval.

#### New Resulting Capabilities
- **One-click V1 "Solo / Founder" Software Factory Preset**—proven end-to-end by having built Stage 6 of Code60 itself.
- **Modular `src/application`** with `controller.ts` cleanly decomposed.
- **Extensible Preset Platform** ready for V2 and V3 flavors on the exact same manifest schema.

---

## V2 — Small Team, Modern Stack + Cloud

Builds directly on V1's repo-tracked `.code60/factory.json`, `StepExecutor`s, `ExecutionProfile`, and `TriggerSource` to support a 2–10 developer product team shipping a modern cloud web app:

1. **Multi-Developer Queue Coordination:** External GitHub/Linear claim/lease protocol (assign self + label swap `factory-ready` → `factory-claimed:<user>` + lease heartbeat/expiry, plus zero-race `assignee:@me` default) so multiple developers' workstations share one backlog without double-claiming.
2. **Trusted-Author PR & CI Repair Loop:** Mandatory trusted-author allowlist on external GitHub/Linear issues and PR comments (prompt-injection defense) + `pr-repair` template with structured failed-CI log ingestion and flaky-CI escalation.
3. **Always-On Headless Container Factory Runner:** Evolve [src/gateway/container.ts](../src/gateway/container.ts) into a 24/7 headless Linux/Docker team factory runner handling overnight/weekend queues, shared org-wide concurrency/rate-limit coordination, and centralized webhook status.
4. **Cloud Preview URL Verification:** Optional `wait-for-deployment` + `browser-verify` step running `code60_browser` E2E and screenshot checks against live PR Preview URLs (Vercel/AWS).
5. **Release Prep, Drain/Canary & Post-Release Hotfix:**
   - Preflight dry-run smoke test before arming lanes.
   - `release-prep` workflow template (semver bump, changelog & doc-drift audit, packaging/clean-install gates, human publish gate per [knowledge/operations/releasing.md](../knowledge/operations/releasing.md)).
   - Operational drain mode & canary host upgrade/rollback.
   - Reproduce-first / `git bisect` hotfix template.
6. **Factory Outcome Telemetry & Closed-Loop Postmortems:** Join workflow outcomes, check failures, PR merge rates, and `Usage` spend into team-exportable ROI metrics (first-pass rate, cost per merged PR, template v1 vs. v2 comparison) + postmortem workflow proposing `AGENTS.md` / `.code60/factory.json` updates.
7. **Ships the V2 "Small Team / Cloud Web App" Preset flavor.**

---

## V3 — Small Team, Legacy Stack, Stricter Security + Compliance

Extends V1 + V2 for regulated enterprises and large legacy monoliths without changing the core manifest format:

1. **Warm Worktree Pools:** Reuse pre-compiled worktrees (`git reset` + `git clean` preserving heavy Maven/Gradle/native build caches like `target/`, `.gradle`, `vendor/`) to eliminate 10–15 minute cold builds.
2. **Step-Level Shared-Resource Locks:** Named `resourceLock` on individual `command` steps so coding and unit tests stay parallel across lanes while integration checks against non-Dockerized shared Dev DBs / VPN sandboxes serialize cleanly.
3. **Read-Only Archaeology Mode:** `readOnly: true` zero-write workflow engine mode emitting structured Markdown/JSON architectural maps, `AGENTS.md` drafts, and dead-code/risk reports to build team trust before enabling edits.
4. **Characterization-Test-First Template:** `characterize-and-fix` template that writes tests proving current `baseline` behavior, freezes them as holdouts, and only then executes a surgical fix inside strict Stage 1 `allowedPaths` / LOC fences.
5. **Strict Enterprise Provider Allowlists & Compliance Audit Bundles:** Hard-block unapproved providers/fallbacks + exportable structured provenance record per PR (Jira ticket, plan/gate approvers, exact provider/model versions, check exit codes).
6. **Containerized Worker Sandboxing & Cross-Repo Workflows:** Enforced filesystem/network/resource container sandboxes (`C3` / `I5`) via Stage 4's sandbox adapter hook, plus multi-repository workflows and cross-repo `dependsOn` (e.g. Terraform infra repo + monolith repo).
7. **Ships the V3 "Legacy / Regulated Monolith" Preset flavor.**

---

## Ongoing Self-Hosting & Constitutional Guardrails (All Versions)
- **Host/Target isolation:** Keep the host Code60 Gateway pinned to a known-good release while developing against `Code60 Live`; only upgrade the host Gateway manually after a stage merges to `main` and passes full verification.
- **Never auto-merge to `main` without human approval:** Both `local-merge` and `draft-pr` require explicit human approval before changing `main`.
- **Approval on repo config drift:** Any Git change to `.code60/factory.json` or `.code60/workflows/*` invalidates prior local approval until explicitly reviewed and re-approved by a human (preserving `SEC-*` trust boundaries in [SECURITY.md](../SECURITY.md)).
- **Zero-trust external inputs:** Enforce per-tool MCP allowlists, output redaction, and (in V2+) trusted-author allowlists on external issues and PR comments.
