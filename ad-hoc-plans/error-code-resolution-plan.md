# Error Codes and Resolution Paths Plan

Status: proposed, 2026-12-08. Owner: unassigned.

This plan gives every failure a person can see in Code60 a stable error code, and
gives every code a documented path from where the error arises to the step that
resolves it. It also audits today's paths and flags each one that ends in a
dead end, or in vague, confusing or impossible instructions.

## 1. Goals

1. **One code per distinct failure** a person or an agent can see, in the browser,
   the desktop shell, the `code60` CLI, MCP tool results and Debugger cases.
2. **A resolution path for every code**: what happened, what Code60 already did,
   the next step (reachable from where the error is shown), how to confirm it is
   fixed, and what to do if it is not.
3. **No dead ends.** Every path ends in a fix, an automatic repair, or a concrete
   escalation channel that accepts the evidence the user has.
4. **Enforced, not aspirational**: a registry in `src/contracts`, a check in
   `npm run check`, and a ratchet so uncoded user-facing failures only go down.

Non-goals: replacing upstream codes (`ENOENT`, HTTP status, ACP error codes),
exposing internal detail to the browser (`SEC-*` redaction rules still hold), or
rewriting all 1,945 throw sites. Only failures that reach a person need a code.

## 2. What exists today

### 2.1 Code families already in the tree

Code60 already has eight separate code vocabularies, each local to one area:

| Family | Where | Values | User-visible form |
| --- | --- | --- | --- |
| MCP connection failures | `src/contracts/mcp-troubleshooting.ts` | 12 (`launch`, `tls`, ...) | `MCP_LAUNCH (launch): ...` prefix |
| MCP configuration storage | `src/application/mcp-configuration-store.ts`, `src/renderer/mcp-workspace.tsx` | 8 | `MCP_CONFIG_CONFLICT: ...` prefix |
| Provider setup | `src/application/provider-setup-policy.ts` | 7 | Message only |
| GitHub | `src/application/github-port.ts` | 8 | Message only |
| Automation protocol | `src/contracts/automation.ts` | 8 | Machine field |
| Debug events | `src/contracts/debugger.ts` | 9 | Case summary |
| Heartbeat findings | `src/contracts/heartbeat.ts` | 29 | Case summary, `howToFix` |
| Health Check ids | `src/contracts/health-check.ts` | 17 | Row plus `deepLink` |

Good building blocks to keep: the Debugger playbooks (`DEBUG_HEALTH_PLAYBOOKS`),
Health Check `deepLink`s, `ErrorNotice`'s `action` and `link` props, the provider
setup state machine (`setupAction` install or login), and the MCP safe
troubleshooting report.

### 2.2 Gaps

1. **The gateway flattens every failure.** `src/gateway/server.ts:1450` answers
   every failed request with HTTP 400 and `{ error: string }`. There is no code,
   no correlation id, and no 5xx. The cause is recorded only in opt-in contributor
   telemetry (`devTelemetry().error("http.request_failed", ...)`), so for an
   ordinary user the cause of a generic failure is recorded nowhere.
2. **Free text crosses the wire.** `publicErrorMessage` passes Code60's own
   `Error` messages through verbatim, so internal phrases such as "Invalid lock
   owner record", "No orchestration session is available", "no port" or "missing
   targets" can reach the page if those throws are on a request path.
3. **The renderer classifies by substring.** `mcpWorkspaceFailure` decides the
   code with `text.includes("conflict")`, `includes("invalid")` and so on.
4. **Existing codes break `UX-3.3.2`**, which forbids starting a message with an
   internal code (`MCP_CONFIG_CONFLICT: ...`, `MCP_LAUNCH (launch): ...`). The
   later `Reference: MCP_CLEANUP.` suffix in `mcp-troubleshooting.tsx` is the
   compliant shape.
5. **Most notices offer no next step.** Of roughly 121 `<ErrorNotice>` uses in
   `src/renderer`, about 20 pass an `action` and 2 pass a `link` (grep count, to
   be confirmed by the inventory in Phase 1).
6. **Runbooks are unreachable from the product.** The Debugger prints
   `Runbook: <title> (KB-OPS-005)` as plain text (`src/renderer/debugger.tsx:543`).
   The runbooks live in the repository's `knowledge/` tree, which a desktop user
   does not have.
7. **Escalation has no destination.** Runbook "Stop and escalate" sections say
   "private support", "host administrator" or "escalate" without a channel. The
   only private address (support@code60.dev) is for security reports, and the
   public bug form tells people not to attach the evidence the runbooks say to
   keep.

## 3. The code scheme

### 3.1 Format

`C60-<AREA>-<NNN>`, for example `C60-MCP-012`.

- `C60` makes it searchable and distinct from `ENOENT`, HTTP and ACP codes.
- `<AREA>` is a fixed 3-letter area so a person can tell roughly what broke.
- `<NNN>` is a number that is never reused, so wording can change without
  breaking links, saved bug reports or agent memory.
- Each code also has a stable internal `key` (`mcp.config.conflict`) used in
  code, and `legacy` aliases for the families in 2.1 so existing tests, logs and
  reports keep resolving.

Areas (aligned with `DEBUG_SUBJECT_KINDS` where one exists):

| Area | Covers | Area | Covers |
| --- | --- | --- | --- |
| `BKD` | Gateway, backend lifecycle, version | `RLY` | Relay and history |
| `PRV` | Provider install, sign-in, runtime | `MCP` | MCP config, auth, connections |
| `GIT` | Git toolchain and repository ops | `STO` | Disk, private storage, quotas, logs |
| `WKT` | Worktrees and checkouts | `MEM` | Memory service |
| `RUN` | Agent runs and chats | `IDX` | Search index, embeddings |
| `WFL` | Workflows and templates | `GHB` | GitHub connection |
| `JOB` | Scheduler and scheduled jobs | `APP` | Desktop shell, updates, platform |
| `CLI` | `code60` command usage | `REQ` | Unreadable or unexpected requests |

### 3.2 Registry

One data file, `src/contracts/error-codes.ts`, in the same style as
`DEBUG_HEALTH_PLAYBOOKS`. Every entry is a full resolution path:

```ts
interface ErrorCodeEntry {
  code: `C60-${Area}-${string}`;
  key: string;                     // "mcp.config.conflict"
  legacy?: readonly string[];      // ["MCP_CONFIG_CONFLICT", "mcp-storage:conflict"]
  title: string;                   // "Could not save the MCP configuration." (UX-3.3.1)
  arises: string;                  // when and how it happens, plain words
  surfaces: readonly Surface[];    // "page" | "chat" | "debugger" | "cli" | "mcp-tool" | "desktop"
  owner: "automatic" | "you" | "admin" | "maintainer";
  alreadyDone?: string;            // what Code60 did on its own (retried, paused, kept evidence)
  steps: readonly ResolutionStep[];// ordered, at least one
  verify: VerifyStep;              // how the person (or Code60) confirms it is fixed
  ifStillBroken: Escalation;       // never empty
  retrySafe: boolean;              // false where SEC-1.2.10 / SEC-4.3.6 forbid replay
  httpStatus: 400 | 404 | 409 | 422 | 423 | 429 | 500 | 503;
  runbook?: KbOpsId;
  status: "active" | "retired";
  since: string;                   // first version that emits it
}

type ResolutionStep =
  | { kind: "action"; actionId: AppActionId; label: string }      // a button that does it
  | { kind: "page"; target: NavigationTarget; label: string }      // opens where the fix is
  | { kind: "command"; command: string; platforms?: Platform[] }   // CLI, per platform
  | { kind: "repair"; repairId: DebugRepairId }                    // Debugger grade A repair
  | { kind: "wait"; until: string }                                // e.g. a rate limit's retryAt
  | { kind: "instruction"; text: string; platforms?: Platform[] }; // last resort, linted
```

`NavigationTarget` and `AppActionId` are the types the renderer already routes
with (`src/contracts/navigation.ts`, `src/renderer/app-actions.ts`), so a broken
link is a type error, not a runtime surprise.

### 3.3 Carrying a code

- **Throwing:** a small `CodedError` in `src/contracts` (`new CodedError(key, {
  cause, retryAt })`). Existing classes (`ProviderSetupError`, `GithubError`,
  `McpStorageError`, `AgentStartError`, `GitError`) gain a `code` getter that maps
  their current reason to a registry key, so no call site has to change at first.
- **Gateway:** the catch-all answers
  `{ error: title, code, ref, retrySafe, retryAt? }` with the registry's
  `httpStatus`. An uncoded failure becomes `C60-REQ-001` (unexpected failure) and
  still gets a `ref`.
- **Correlation:** every coded failure writes one diagnostic log row (code, ref,
  area, redacted cause class, no message text), so `ref` points at something a
  person can export. This closes gap 2.2.1 without logging private content.
- **Renderer:** `ErrorNotice` takes `code` (and optional `ref`), looks up the
  entry, renders the first step as its button or link, and shows a trailing,
  copyable `Reference: C60-MCP-012 · ref 7f3a2c` line. Free-text `message` stays
  for context the registry cannot know.
- **Chat (`UX-2.1.1`):** inline notices in the transcript carry the same code and
  steps.
- **MCP tools and ACP:** tool error text ends with the code and the steps in
  plain words, so an agent can follow them or quote them.
- **CLI:** prints `title`, steps for the current platform and the code; exit codes
  stay as today (`UsageError` 2, `RefusedError` 1) and `--json` adds `code`.
- **Debugger:** cases carry the code; playbooks point at registry entries instead
  of holding their own `runbook` and `howToFix` strings.

### 3.4 Where the paths are documented

- **In the app:** a generated **Error reference** view (System → Debugger →
  Error codes, and reachable from every `Reference:` line). It renders each
  entry's path and the runbook content, so nothing depends on the repository.
- **In the KB:** `knowledge/reference/errors/<area>.md`, generated from the
  registry by `npm run generate:errors`, never hand-edited, split by area to fit
  `CON-2.1.2` limits (same pattern as `KB-REF-001` to `KB-REF-008`).
- **Path card**, the fixed shape every entry renders as:

  > **C60-MCP-012 Could not save the MCP configuration.**
  > *Arises when* the file changed on disk after you opened it.
  > *You see it* in Integrations → MCP Servers.
  > *Code60 already* kept your draft in memory.
  > *Do this:* [Reset and reload]. Re-apply your change.
  > *Fixed when* the save succeeds and the revision updates.
  > *If not:* [Configuration recovery] → Review transaction; then [Report this problem].

## 4. Governance and checks

Changing governance touches CODEOWNERS paths, so each item needs explicit approval
in its PR.

1. **New normative doc** `knowledge/governance/error-code-standards.md`
   (`KB-GOV-006`, `ERR-*`), bound by a new `CON-10` section. Core stipulations:
   every failure shown to a person MUST carry a registry code; every entry MUST
   have at least one non-`instruction` step reachable from each of its surfaces;
   every entry MUST have `verify` and `ifStillBroken`; codes MUST NOT be reused;
   a `retrySafe: false` entry MUST NOT offer a plain Retry.
2. **Amend `UX-3.3`:** add `UX-3.3.4` defining the trailing `Reference:` slot
   (keeps `UX-3.3.2` intact) and raise "SHOULD add one next step" to MUST for
   coded errors.
3. **`npm run check:error-codes`** (part of `npm run check`):
   - registry schema, unique codes, no reused numbers, retired codes kept;
   - every `actionId` and `target` resolves;
   - every code referenced in `src/` exists, and no active code is unreferenced;
   - `instruction` steps fail on a banned-phrase list unless they name a place or
     command: bare "Try again", "Check your connection", "Contact support",
     "Escalate", "Preserve the evidence", "Check that Code60 is running";
   - a platform-specific step must cover all three platforms or say why not;
   - `ifStillBroken` must resolve to a real channel (section 6.4).
4. **Ratchet:** a committed baseline of uncoded throws that can reach
   `publicErrorMessage` or `ErrorNotice`, like the coverage baselines. It may only
   go down.
5. **Tests (`CON-5.1.2`):** for each area, at least one seam test that triggers a
   real failure, asserts the code and status on the wire, follows the first step,
   and asserts the `verify` condition holds afterwards.

## 5. Resolution-path audit

Rubric:

- **OK**: one concrete step, reachable from where the error shows, with a way to
  confirm.
- **Vague**: a step exists but does not say what, where or how.
- **Dead end**: no step, a retry that cannot help and records nothing, or an
  escalation with no channel.
- **Impossible**: the step needs something the user cannot do in their setup.
- **Misdirected**: the step points at the wrong place or the wrong cause.
- **Confusing**: internal jargon a user cannot act on.

Evidence: **Code** means confirmed by reading the source; **Repro** means a
manual reproduction is still needed before fixing.

### 5.1 Dead ends

| # | Arises | User sees | Verdict | Evidence | Fix |
| --- | --- | --- | --- | --- | --- |
| D1 | Any uncoded backend failure on a request (`server.ts:1450`) | "Could not complete this action. Try again." (HTTP 400) | **Dead end**: retry with nothing recorded | Code | `C60-REQ-001` with `ref`, diagnostic row, Report this problem |
| D2 | File system errors (`ENOSPC`, `EACCES`) on a request (`isSystemError`) | Same generic message | **Dead end** and misdirected: disk full has a runbook but the user is told to retry | Code | Map `ENOSPC` to `C60-STO-*` (low disk path), `EACCES` to private storage path |
| D3 | Guided Debugger case with a runbook | "Runbook: MCP Configuration Storage ... (KB-OPS-005)" as text | **Dead end**: runbooks exist only in the repo | Code | Error reference view renders runbook content in-app |
| D4 | Runbook "Stop and escalate" (scheduler, diagnostics, relay-history, mcp-storage) | "Preserve evidence for private support", "ask the host administrator" | **Dead end**: no private support channel exists | Code (docs) | Define the channel (6.4); give each runbook one concrete last step |
| D5 | `GithubError` `invalid-response` | "GitHub sent an unexpected response." | **Dead end**: no step | Code | Step: check GitHub status page link, then Retry if `retrySafe`; report with `ref` |
| D6 | Debugger repair budget spent on a guided case with no `howToFix` | "Check again later or follow the next step." | **Dead end** when no next step exists | Code (conditional) | Registry guarantees a step; budget text links it |
| D7 | Chat run ends `failed` | Run marked failed; manual continuation only | **Dead end** for code-level causes (known gap 5 in `universal-debugger-design.md`) | Code (doc) | Code `C60-RUN-*` per cause with Continue, Retry in new session, Open Debugger |

### 5.2 Impossible instructions

| # | Arises | User sees | Verdict | Evidence | Fix |
| --- | --- | --- | --- | --- | --- |
| I1 | Keychain unavailable while saving the OpenRouter key (`provider-setup-policy.ts:32`) | "...or set OPENROUTER_API_KEY for the backend." | **Impossible on desktop**: the Electron shell passes its own environment to the backend (`shell/main.ts:102`); an app launched from the Dock or Start menu does not read shell profiles, and there is no in-app way to set it | Code, Repro on each OS | Lead with the "Keep in memory" button; give per-platform env steps only for Docker and source installs |
| I2 | OpenRouter key set by environment (`code60-provider.ts:24`, `openrouter-key.tsx:19`) | "Change it there, then recreate the container or restart a native backend." | **Impossible on desktop** (same reason), vague elsewhere | Code | Per-platform steps; desktop: explain how to unset or offer a clear override |
| I3 | Runbooks cite `code60 status`, `npm start`, `docker start` | Commands as the fix | **Impossible** for a desktop user without the CLI on `PATH` | Repro | `command` steps carry `platforms`; desktop gets the menu equivalent (Stop / Start backend) |

### 5.3 Vague instructions

| # | Arises | User sees | Verdict | Evidence | Fix |
| --- | --- | --- | --- | --- | --- |
| V1 | MCP config `recovery-required` | "Configuration recovery is required; preserve the transaction evidence." | **Vague**: which evidence, how to preserve, where to go | Code | `page` step to actions menu → Configuration recovery |
| V2 | MCP config `storage-limit` (100 MiB) | "Storage limit reached. Preserve pending evidence and review backups." | **Vague**: no place, no way to free space safely | Code | Open backups list; say which (unpinned) backups are safe to remove |
| V3 | Backend unreachable from Health Check | "Check that Code60 is running, then retry." | **Vague**: how to check differs by install | Code | Per-platform steps: desktop menu, `code60 status`, `docker ps` |
| V4 | Provider install fails (`ProviderSetupError` `install`) | "Check your connection and retry." | **Vague**, often misdirected (disk, permission, checksum) | Code | Sub-codes per cause; disk full links low-disk path |
| V5 | GitHub `rate-limited` | "Try again later." | **Vague**: `retryAt` is known but not shown | Code | `wait` step with the time |
| V6 | ~100 `ErrorNotice`s with no `action` or `link` ("Could not load jobs.", "Could not load.") | Title only | **Vague** at scale | Code (grep) | Phase 5 migration; the lint makes a step mandatory |
| V7 | Unreadable request (Zod, `SyntaxError`) | "Reload the page and try again." | **Vague**: reload loops if the cause is a client defect or version skew | Code | Split version mismatch (`C60-BKD-*`, link Updates) from malformed request (report with `ref`) |

### 5.4 Misdirected and confusing

| # | Arises | User sees | Verdict | Evidence | Fix |
| --- | --- | --- | --- | --- | --- |
| M1 | Agent setup fails for an unclassified reason (`agent-setup.ts:340`) | "Retry or install the compatible version for Code60." | **Misdirected**: a crash or network error is not fixed by reinstalling | Code | Classify network, crash, auth; install only for `missing` / `unsupported` |
| M2 | Health Check `database-health` fails | Deep link to **Chat** | **Misdirected**, likely: Chat is not where a database is fixed | Code, Repro | Point to the project's database settings or a repair |
| M3 | Health rows `backend-version`, `database-health`, `memory-health`, `embeddings-rag` | Guided, no runbook | **Possibly vague**: depends on row `detail` text | Repro | Registry entry per row with steps |
| M4 | Internal error text passed through `publicErrorMessage` | e.g. "Invalid lock owner record", "No orchestration session is available", "fixture", "no port" | **Confusing**, if reachable from a request | Repro (reachability) | Inventory in Phase 1; code each reachable one |
| M5 | Runbook wording | "postimages", "persistence latch", "writer identity", "canonical root identity" | **Confusing** for end users (written for agents and operators) | Code (docs) | Split each runbook into a plain "What you do" section and an "Operator detail" section |
| M6 | MCP messages start with a code (`MCP_CONFIG_*:`, `MCP_LAUNCH (launch):`) | Code first, then text | **Breaks `UX-3.3.2`** | Code | Move to trailing `Reference:` |
| M7 | Renderer classifies MCP errors by substring | Wrong code if a message contains another code's word | **Fragile** | Code | Typed `code` on the wire |

### 5.5 Paths that already work (models to copy)

- Provider sign-in required: `AgentStartError.authRequired` routes to
  `requireSignIn`, which shows a Sign in button. **OK.**
- Provider missing: `setupAction = "install"` gives an Install button. **OK.**
- MCP connection failures: guidance text is specific and says what remains
  usable; only the code placement needs moving (M6). **OK.**
- Debugger floor items (`floor: true`) skip Relay and go straight to the person
  with the step. **OK** where a step exists.
- MCP safe troubleshooting report: a privacy-safe artifact to share. **OK**; the
  model for 6.4's general report.

## 6. Implementation phases

Each phase is one or more small, single-purpose PRs from `origin/main`.

### Phase 0: decisions (no code)

Settle the open questions in section 7 and land the governance doc and the
`UX-3.3.4` amendment, with `kb:index` and `kb:check`.

### Phase 1: registry and inventory (no behavior change)

1. Add `src/contracts/error-codes.ts`, `CodedError`, and the `code` getters on the
   existing error classes, seeded with every family in 2.1 as `legacy` aliases.
2. Script `scripts/error-inventory.mjs`: lists every throw that can reach
   `publicErrorMessage` (gateway handlers' call graph), every `ErrorNotice`,
   CLI error print and MCP tool error, and writes the ratchet baseline.
3. Add `check:error-codes` with the schema and link checks; the banned-phrase lint
   starts in warn mode.

### Phase 2: wire format and correlation

1. Gateway catch-all sends `code`, `ref`, `retrySafe`, `retryAt` and the
   registry status. Update the browser client and `ApplicationClient` errors.
2. Diagnostic log row per coded failure (redacted, bounded, fits `KB-OPS-003`).
3. `ErrorNotice` takes `code` and `ref`, renders the first step and the
   `Reference:` line with copy. Chat notices too.
4. Seam tests per `CON-5.1.2` for one code in each of `REQ`, `STO`, `MCP`.

### Phase 3: reachable documentation

1. Error reference view in the Debugger; `Reference:` lines open it.
2. `npm run generate:errors` writes `knowledge/reference/errors/*`; wire into
   `kb:check`.
3. Debugger cases and playbooks read steps from the registry; delete duplicated
   `runbook` and `howToFix` strings.
4. Rewrite the six `KB-OPS` runbooks with a plain "What you do" section first.

### Phase 4: fix the audited paths

One PR per row group in section 5, in this order: D1 and D2 (most traffic, no
cause recorded), I1 to I3 (impossible), D3 and D4 (unreachable docs and
escalation), V1 to V5, M1 to M7, D5 to D7. Each PR adds or updates the registry
entry and a test that follows the path to its `verify` condition.

### Phase 5: migrate by area

Work area by area (start with `BKD`, `PRV`, `MCP`, `STO`, `GIT`), lowering the
ratchet each time. Turn the banned-phrase lint from warn to error once V6 is done.
CLI and MCP tool errors move in the same area PRs.

### Phase 6: escalation channel

1. **Report this problem** action on every coded error: opens the GitHub bug
   form prefilled with code, ref, version, OS and architecture, and nothing else.
2. A general safe report (like the MCP one): counts, states, codes and refs only,
   reviewed locally before copy (`SEC-4.3.12` pattern).
3. Decide the private channel for evidence that cannot go to a public issue
   (section 7), and point every runbook's last step at it.

## 7. Open decisions

1. **Code format.** Recommended `C60-AREA-NNN`. Alternative: dotted keys only
   (`mcp.config.conflict`), which read well but are long to say and break when
   renamed.
2. **New `CON-10` section versus folding `ERR-*` into `UX-3.3`.** Recommended:
   a separate standard, because codes cover CLI, MCP tools and the Debugger, not
   only the browser.
3. **Private support channel.** Today none exists for non-security evidence.
   Options: reuse support@code60.dev with a separate subject tag, a private
   GitHub issue form, or state plainly that only the public form and the safe
   report are supported (and stop telling users to keep private evidence for it).
4. **Public docs URL.** If the KB is published, `Reference:` lines can also link
   there; otherwise the in-app view is the only home.

## 8. Done when

- Every error a person can see carries a `C60-` code and a ref, and the ratchet
  baseline is zero for request paths.
- Every registry entry renders a path card with a reachable first step, a verify
  condition and a real escalation.
- Every row in section 5 is fixed or explicitly retired with a reason.
- `npm run check` fails on a new uncoded user-facing failure, a broken step link,
  or a banned vague instruction.
