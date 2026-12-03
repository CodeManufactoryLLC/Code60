# Universal Debugger design proposal

Status: accepted. Phase 1 and the first part of phase 2 are implemented (section 14);
the rest of phase 2 and phases 3 to 7 are planned.
This record proposes one front door for diagnosing and repairing Code60 problems,
triggered by the human operator, the orchestrating agent, or Code60 itself. It does not change any
`SEC-*`, `UX-*` or `TEST-*` stipulation; where a phase would need one, it says so.

Two requirements outrank everything else in this design:

- **Few, cheap interruptions.** Authorization must not degrade the experience. A
  human is asked only when no safe default exists, at most once per kind of
  problem, and never for something Code60 can undo.
- **The factory runs on its own.** No single problem stops unrelated work, and no
  question waits on a human while there is safe work left to do.

## 1. Problem

Code60 already detects and repairs a lot, but in separate places with separate
vocabularies:

| Existing mechanism | What it does | Where |
| --- | --- | --- |
| Health Check | 17 read-only probes in 6 groups, passive and active, with deep links but no fix actions | `src/contracts/health-check.ts`, `src/application/health-check.ts` |
| Heartbeat | 8 scheduled or manual actions (`check`, `auto_fix`, `auto_clean`) with fixed finding codes and a `remediation` field | `src/contracts/heartbeat.ts`, `src/core/heartbeat.ts` |
| Workflow engine | Per-task worker and independent verifier, `repairs` and `retries` budgets, fresh-session retry | `src/core/workflow-engine.ts` |
| Task loop | Recover interrupted apply or undo, refusing over newer edits | `src/core/task-loop.ts` |
| MCP recovery | Review, Complete or Roll back a configuration transaction against reviewed revisions | `src/contracts/mcp-recovery.ts` |
| MCP troubleshooting | Fixed failure codes and stages with guidance text; allowlisted report | `src/contracts/mcp-troubleshooting.ts` |
| Run recovery | `continueBlocker`, deterministic handoff prompt | `src/renderer/recovery.ts`, `src/core/recovery.ts` |
| Alerts | Deduplicated, targeted notices | `src/contracts/alerts.ts`, `src/application/alert-producers.ts` |
| Runbooks | Human procedures for logs, disk, MCP, Relay history, scheduler | `knowledge/operations/runbooks/` |

The gaps:

1. **No single answer to "what is wrong and can Code60 fix it?"** An operator who
   sees a failed run, a red health row and an alert must visit three pages and
   mentally join them.
2. **Health Check finds problems it cannot fix.** Its rows link to pages; none
   offer a repair, even where Heartbeat already owns one.
3. **The agent can read Heartbeat status but cannot ask for a diagnosis or a
   repair.** `code60_get_heartbeat_status` is read-only and aggregate.
4. **Repairs are not uniformly verified.** Heartbeat records `remediated`, but
   there is no common "re-probe after repair, roll back if still broken" step.
5. **Code-level failures (a broken build or failing test in a worktree) have no
   repair path outside a workflow.** A chat run that ends `failed` offers only
   manual continuation.
6. **Failure stops the line.** A workflow task that exhausts its budget, an
   expired sign-in or a missing MCP credential halts work and waits for a human,
   including work that never needed the failed piece.

## 2. Goals and non-goals

Goals:

- One model (symptom, diagnosis, repair, verification) shared by every source.
- Maximize autonomous repair. Engineer fixes to be reversible so they can run
  without asking, and authorize the rest once, up front, rather than per action.
- Never stop the line: contain each problem to its subject, route around it, and
  keep everything else moving.
- Equal triggers: the human operator, the orchestrating agent and Code60's own
  detectors all open the same kind of case and see the same result.
- Reuse existing probes and repairs; no second implementation of any check.
- Measure both requirements from the first phase (section 12).

Non-goals:

- Sandboxing agents, changing trust boundaries, or granting workers new authority.
- Replaying uncertain work (`SEC-1.2.10`, `SEC-4.3.6`): a repair never re-sends a
  tool call, prompt or business request whose outcome is unknown.
- Merging, pushing or opening pull requests on the user's behalf beyond what a
  workflow's own end-of-run rules already do.
- Free-form log access for agents (`SEC-3.2.11`).

## 3. Core model

### 3.1 Case

A **Case** is a bounded, persisted record of one problem on one subject.

```ts
interface DebugCase {
  id: string;                    // uuid
  signature: string;             // hash of subject kind + symptom code; drives dedupe, recurrence and remembered decisions
  subject: DebugSubject;         // typed reference, never a raw path
  trigger: "human" | "agent" | "detector";
  triggeredBy: string;           // fixed source id: "health-check", "heartbeat", "workflow-engine", "relay-chat", ...
  state: "open" | "probing" | "diagnosed" | "repairing" | "verifying"
       | "resolved" | "parked" | "escalated" | "failed" | "cancelled";
  symptoms: DebugSymptom[];      // fixed codes plus allowlisted metrics
  diagnoses: DebugDiagnosis[];   // ranked hypotheses, each with fixed cause code and confidence
  attempts: RepairAttempt[];     // every repair tried, with pre and post probe results and its undo handle
  blockedOn?: ProbeId[];         // while parked: the probes whose recovery resumes the subject
  decision?: string;             // id of the open DecisionRequest, if any
  revision: string;              // sha256 of the case; required for any mutation
  createdAt: string;
  updatedAt: string;
}

type DebugSubject =
  | { kind: "backend" }
  | { kind: "provider"; id: string }
  | { kind: "run"; id: string }
  | { kind: "workflow"; id: string; taskIndex?: number }
  | { kind: "mcp-server"; target: McpTarget }
  | { kind: "project"; id: string }
  | { kind: "scheduler-job"; id: string }
  | { kind: "storage"; area: "state" | "logs" | "database" | "temp" | "worktrees" }
  | { kind: "relay" }
  | { kind: "codebase-index"; projectId: string };
```

A new symptom on a subject with an open case of the same signature joins that
case instead of opening another, the same way alert `dedupeKey` works today.

### 3.2 Probe

A **Probe** is a read-only, bounded, cancellable check that returns fixed codes and
allowlisted metrics. Every existing Health Check runner and every Heartbeat
action in `inspect` mode becomes a probe by adapter, without rewriting it.

```ts
interface ProbeDefinition {
  id: ProbeId;                   // e.g. "health:providers-authenticated", "heartbeat:dead-owner-reconcile"
  subjects: DebugSubject["kind"][];
  mode: "passive" | "active";    // active probes may call a provider or launch a process
  timeoutMs: number;
}
```

### 3.3 Playbook

A **Playbook** maps a symptom code to an ordered list of probes and candidate
diagnoses. Playbooks are data in `src/contracts/debugger.ts`, so they appear in
the generated capability reference (`CON-2.1.5`). Matching is deterministic:
no model call is needed to pick a playbook.

```ts
interface Playbook {
  symptom: SymptomCode;          // e.g. "provider_auth_expired", "run_failed_tests"
  probes: ProbeId[];
  causes: { code: CauseCode; when: ProbeOutcomeMatcher; repairs: RepairId[] }[];
  runbook?: string;              // KB id for the human fallback, e.g. "KB-OPS-003"
}
```

### 3.4 Repair

A **Repair** is a catalog entry with a declared grade, preconditions, an action, a
verification probe and, from grade B up, an undo.

```ts
interface RepairDefinition {
  id: RepairId;
  title: string;
  grade: "A" | "B" | "C" | "D";
  subjects: DebugSubject["kind"][];
  precondition: ProbeId[];       // must still hold at execution time (revision check)
  verify: ProbeId[];             // re-run after the action; failure triggers undo or escalation
  undo?: RepairId;               // required for grade B
  budget: { attempts: number; windowMinutes: number };
  timeoutMs: number;
}
```

### 3.5 Decision request

A **Decision request** is the only way the debugger asks a human anything. It is
filed, never awaited: the subject parks and everything else continues.

```ts
interface DecisionRequest {
  id: string;
  caseIds: string[];             // decisions with the same signature and scope merge
  question: string;              // one sentence, UX-3.3 copy rules
  options: { id: string; label: string; consequence: string }[];
  recommended: string;           // preselected option id
  defaultOnTimeout: string;      // option applied when the timeout passes; never destroys and never spends beyond a grant
  timeoutAt: string;
  rememberable: boolean;         // offers "always do this for <kind> in <scope>"
}
```

## 4. Risk grades

A grade answers one question: if Code60 runs this fix and it was the wrong call,
what is the worst outcome? It is fixed in the catalog per fix and situation, and
no caller can lower it.

**Code60-owned territory** is what Code60 created and can recreate: `code60/*`
worktrees and branches, worker sessions it launched, its own state files, indexes
and scheduler queue. The user's checkout and branches, credentials, settings the
user chose, and the operating system are not.

| Grade | Meaning | Examples | Authorization |
| --- | --- | --- | --- |
| **A. No loss** | Restores a known-good state; running it twice is harmless | Rerun a probe; reconnect Relay; restart a stateless sidecar under its cap; mark a verified dead-owner run interrupted; clear a verified leftover-agent block; recover PATH from the login shell; MCP Test connection; pause new starts on low disk and resume above the threshold; remove a terminal `code60/*` worktree with no edits | Automatic. Appears in the activity log only |
| **B. Reversible** | Changes state, but Code60 snapshots first and keeps the snapshot for the 7-day Undo window | Recover an interrupted apply or undo with no conflicts; roll back an MCP configuration transaction whose reviewed revision still matches; rebuild a codebase index into a new generation and swap on success; archive then remove a terminal `code60/*` worktree with edits (section 4.1) | Automatic. One notice with **Undo** |
| **C. Costly, inside Code60 territory** | Spends provider budget, launches agents, or changes Code60-owned work in ways a snapshot cannot fully reverse | Fresh-session retry of a workflow task beyond its budget; a code-level repair candidate (section 9); start a new isolated worker with a handoff; fail over to another authenticated provider | Automatic within a standing grant (section 5.1). Outside one, the subject parks and a decision is filed |
| **D. The floor** | Human-only, whatever the grant | Provider or MCP sign-in and any credential; user data outside Code60 territory; security, pairing and schedule settings the user chose; merging or pushing to branches Code60 does not own; operating-system permissions; installing software | Never automatic. The subject parks; a decision with a guided step is filed; the subject resumes by itself when the blocking probe clears |

Per fault domain, **Settings → Debugger** offers only `Detect only` or `Automatic`
(default). There is no setting that makes grades A or B ask first.

### 4.1 Push fixes down the grades

Every fix that moves from C or D to B removes a prompt for good, so the design
invests in making fixes reversible by construction:

- **Archive instead of delete.** Before removing a `code60/*` worktree with edits,
  Code60 records its tracked and untracked content as a local commit under
  `refs/code60/archive/<id>` (never pushed), verifies the archive restores the
  same content, then removes the worktree. Undo restores it. Archives are kept for
  30 days. Ignored files are not captured, so a worktree whose ignored files
  changed stays at grade C.
- **Transactions for configuration.** Any configuration Code60 changes itself goes
  through a journaled transaction with the prior value, as MCP configuration does
  today.
- **Generations for derived data.** Indexes and caches are rebuilt beside the old
  copy and swapped only after verification.
- **Record the prior value of anything paused.** A paused schedule or queue keeps
  what it was, so resuming is exact.

## 5. Authorization without interruption

Four mechanisms replace per-action prompts. Together they mean a human is asked
about a given kind of problem at most once, and usually never.

### 5.1 Standing grants

A **standing grant** authorizes grade C fixes ahead of time, for a scope, within
limits. It is created only from a human confirmation in the browser; agents can
read grants but never create or widen them.

```ts
interface StandingGrant {
  scope: { kind: "global" } | { kind: "project"; id: string }
       | { kind: "workflow"; id: string } | { kind: "scheduler-job"; id: string };
  repairs: RepairId[] | "all-grade-c";
  extraRepairAttempts: number;           // beyond the workflow's own repairs and retries
  spendCeiling: { tokens?: number };     // per subject, across all grade C fixes
  providerFailover: "any-ready" | string[]; // default "any-ready" (section 6.2.1); an ordered list narrows it; [] turns it off
  expiresAt: string | null;
}
```

Grants are set where the user is already making a decision, with defaults
prefilled so accepting them costs no extra click:

- **Workflow plan approval** gets one "If something goes wrong" section.
- **Scheduled job form** gets the same section.
- **Settings → Debugger** holds the global grant and lists every grant and
  remembered decision with when it was last used and a Revoke action.

The **default global grant** allows grade C repairs for workflows and scheduled
jobs, with 2 extra repair attempts per task, a spend ceiling of 50% of the task's
own spend so far, and provider failover on (section 6.2.1). Chat runs outside a
workflow get no grade C grant by default.

### 5.2 Remembered decisions

Every decision offers "Do this" and "Do this and always for <kind of problem> in
<scope>". The second creates a grant entry scoped to that signature. The set of
questions Code60 asks therefore shrinks with use.

### 5.3 Notify with Undo

Grade B fixes never ask first. They post one notice (inline in the related chat
per `UX-2.1.1`, otherwise in the Debugger activity) with **Undo**, valid for the
7-day Undo window. Notices about the same signature merge.

**Self-correction:** if the user undoes an automatic fix, that signature in that
scope is demoted to a decision for 30 days, and any remembered decision that
caused it is flagged in Settings. Demotion only ever reduces autonomy, so it
needs no confirmation.

### 5.4 Decision inbox

When a decision is unavoidable:

- It goes to one **Decision inbox** (Debugger page plus a badge), and also inline in
  the chat that caused it. It is never a modal, except the existing danger
  confirmation for a floor action the user chooses (`UX-1.3.5`).
- It names the recommended option, preselected, and the consequence of each option.
- It states its default and when it applies: "If you don't answer by 14:30, Code60
  will park this task and keep the rest of the workflow running."
- Decisions with the same signature and scope merge into one.

## 6. Never stop the line

### 6.1 Contain

A problem parks only its own subject. In a workflow, tasks that depend on a parked
task wait; independent tasks continue. A scheduled job's parked run is skipped and
its next run starts with a pre-flight. A missing MCP server parks only work that
needs it, consistent with today's "other tools remain available" behavior.

### 6.2 Route around

Within a grant, Code60 substitutes rather than waits: another authenticated
provider for an expired or rate-limited one, a fresh session for a wedged one,
paused new starts instead of failures on low disk.

#### 6.2.1 Provider failover

Failover is **on by default**: every grant, including the global default, starts
with `providerFailover: "any-ready"`. It follows these rules:

- **When.** Only when the assigned provider is unavailable: sign-in expired, rate
  limited, out of quota, or failing its launch or health probe. Never because a
  task failed its checks; that is a repair, not a failover.
- **To whom.** Only catalog providers that are already installed and signed in.
  Failover never starts a sign-in, installs a provider, or uses a custom launch
  command unless the grant names it. The order can be changed in Settings →
  Debugger; initially it is the order of the provider list.
- **How.** The task restarts in a fresh session on the substitute, in the same
  `code60/*` worktree, seeded with `buildHandoffPrompt`. Nothing whose outcome was
  uncertain is replayed (`SEC-1.2.10`). Each provider receives only its own
  credentials (`SEC-4.2.20`).
- **Checks.** The independent verifier and the task's checks are unchanged, so a
  substitute's work meets the same bar. The spend ceiling counts the substitute's
  spend.
- **Visible.** The task, its run record and the digest name the provider that did
  the work, and one notice per workflow reports the switch.
- **Return.** New tasks go back to the assigned provider as soon as its probe
  passes; a task already running on a substitute finishes there.
- **Opt out.** A workflow, job or project grant can set `providerFailover: []`, for
  example when a plan depends on one provider's tools, and the workflow approval
  screen shows the setting in its "If something goes wrong" section.

### 6.3 Resume by itself

A parked subject records the probes it is blocked on. When those probes pass (the
user signs in, disk frees up, an MCP server comes back), the subject resumes with
no further question. Fixing the cause is the answer.

### 6.4 Front-load the questions

Before unattended work starts (approving a workflow, enabling a scheduled job, or
"Run unattended"), a **pre-flight** runs the passive probes plus forecasts:
sign-ins that expire within the expected run time, disk headroom against expected
worktrees, and MCP credentials the plan needs. Every question it raises is asked
then, on one screen, while the user is present.

### 6.5 Warn early

Forecastable blockers (expiring sign-ins, disk trend, quota trend) raise alerts
while a human is active, days or hours before they would stop work.

### 6.6 Safe defaults

Every decision has a default that applies at its timeout (30 minutes
when a human is connected, immediately when unattended). Defaults keep data, park
or skip, and never spend beyond a grant or cross the floor.

### 6.7 Digest

When the user returns, one screen shows what was fixed automatically (with Undo
while the window lasts), what is parked and on what, and the decisions waiting,
each resolvable in one click.

What can still stop everything is a floor item on every path at once, for example
every provider's sign-in expired. Even then nothing is lost, every subject is
parked with its state intact, and the work resumes by itself after the sign-in.

## 7. The repair loop

Every repair, from every trigger, runs the same loop in `src/core/debugger.ts`,
modeled on `runHeartbeat` (bounded, abortable, per-action timeout, progress
callbacks):

1. **Authorize.** Grade A and B pass. Grade C passes only within a matching grant
   with budget left; otherwise park and file a decision. Grade D always parks and
   files a decision.
2. **Precondition.** Re-run the repair's precondition probes and compare the case
   `revision`. If the world changed since diagnosis, re-diagnose instead of acting
   on stale evidence (the same rule as MCP recovery's `reviewRevision` and
   `SEC-4.3.10`).
3. **Budget.** Refuse if the subject has used its attempts in the window; try the
   next candidate or park. Budgets survive restart.
4. **Snapshot** (grade B). Record the undo handle before acting.
5. **Act.** Call the existing service method; the debugger owns no repair logic of
   its own. The gateway deduplicates requests by request ID through
   `OperationReceipts`.
6. **Verify.** Re-run the verification probes. A repair is `resolved` only when
   they pass; "the action returned without error" is not success.
7. **Undo or continue.** On failed verification, undo (grade B), then try the next
   candidate repair, or park with the evidence collected.
8. **Record.** Append the attempt to the case and update one notice, deduplicated
   by signature.

Restart safety: a case found in `repairing` at startup is never replayed
(`SEC-1.2.10`). Its verification probes run; if they pass it is `resolved`,
otherwise it parks with code `interrupted_repair`.

## 8. Triggers

### 8.1 Human operator

- **Debug** action wherever a problem is already shown: alert rows, the inline chat
  failure notice of a run, Health Check rows, Heartbeat findings, failed workflow
  tasks, MCP server status, and scheduler job history.
- **Debugger page**: open and parked cases, the Decision inbox, recent automatic
  fixes with Undo, grants, and **Diagnose everything**. Health Check and Heartbeat
  stay separate pages until phase 3, then become tabs of this page; their old
  page addresses keep working and open the matching tab.
- **Paired LAN devices** may answer decisions, use Undo and create grants with the
  same confirmations as the local browser, per `SEC-1.4`. Actions already reserved
  to the desktop shell, such as changing the pairing policy (`SEC-1.6.8`), stay
  there.
- Command palette: `Debug: Diagnose everything`, `Debug: Open case for…`.
- Error copy follows `UX-3.3.1` to `UX-3.3.3`.

### 8.2 Orchestrating agent

New orchestration MCP tools, declared in `src/contracts/knowledge.ts` alongside
`code60_get_heartbeat_status`. They are given to Relay, Custom Assistant and project
chat orchestrators only; **worker agents never receive them** (`SEC-1.3.4`).

| Tool | Effect | Limits |
| --- | --- | --- |
| `code60_debug_diagnose` | Opens or joins a case for a subject the caller may see (`SEC-1.3.3` scope) and returns ranked diagnoses and candidate repairs, each with grade and whether it would run now | Passive probes by default; `active: true` only for subjects the caller owns |
| `code60_debug_repair` | Requests one repair with `caseId`, `repairId`, `revision`, `requestId` | Runs under the same authorization as any trigger. When it would need a human, returns `parked` with the decision id, so the agent moves on to other work instead of waiting |
| `code60_debug_status` | Reads a case the caller opened or that concerns its subjects, and the grants that apply | Redacted: fixed codes, allowlisted metrics, no paths, hostnames, IPs, raw logs or stderr |

Agent-visible evidence uses the same allowlist approach as
`mcpTroubleshootingReportSchema`: counts, enums and fixed codes, no free text
(`SEC-3.2.6`).

### 8.3 Detectors

- Heartbeat: each action becomes a detector plus a grade A or B repair. Heartbeat
  keeps its schedule, history and page; its `auto_fix` and `auto_clean` behaviors
  become the debugger's `Automatic` setting, so there is one autonomy control.
- Health Check: any row that turns `error` or `warning` opens or joins a case.
- Workflow engine: a task that exhausts `repairs` and `retries` opens a case on the
  workflow subject with the attempt reasons as symptom codes.
- Run lifecycle: `failed`, `timed_out` and `interrupted` runs open a case once.
- MCP runtime: `mcpFailure` codes open cases on the server subject.
- Pre-flight and forecasts (section 6.4 and 6.5).

## 9. Code-level repair

Code faults (build errors, failing tests or checks) are repaired by producing a
**verified candidate** inside Code60 territory:

1. The playbook identifies a failing check (`task.checks`, `npm run check`, a GitHub
   check from `code60_github_checks`).
2. Within the workflow's or job's grant, Code60 dispatches a fresh repair worker in a
   new `code60/*` worktree based on the failing run's head, seeded with
   `buildHandoffPrompt` and the failing check's fixed evidence.
3. An independent verifier runs the same checks, as the workflow engine does today,
   within `extraRepairAttempts` and the spend ceiling.
4. A passing candidate lands on the workflow's own `code60/*` branch and the workflow
   continues. Merging, pushing or opening a pull request follows the workflow's
   existing end-of-run rules, unchanged (`SEC-1.3.7`).
5. Out of grant or out of budget, the task parks with the failing evidence and the
   rest of the workflow continues.

For a chat run outside any workflow, the project or global grant applies.

## 10. Initial fault coverage

| Domain | Symptom | Diagnosis source | Repair | Grade |
| --- | --- | --- | --- | --- |
| Backend | Gateway version mismatch with client | `health:backend-version` | Reload client | A |
| Providers | Not installed or wrong pin | `health:providers-installed` | Guided setup; work routes to other providers meanwhile | D |
| Providers | Sign-in expired | `health:providers-authenticated` | Re-verify (A); fail over (C, on by default); sign in (D), forecast in advance | A, C, D |
| Providers | Rate limited, out of quota, or failing to launch | Run failure codes, provider probe | Fail over (C, on by default); return when the probe passes | C |
| Toolchain | Git or agent not on PATH (Finder launch) | `health:git-toolchain`, PATH recovery flag | Recover login-shell PATH | A |
| Runs | Owner process gone | `heartbeat:dead-owner-reconcile` | Mark interrupted | A |
| Runs | Leftover agent blocks continue | `continueBlocker`, watchdog | Stop verified orphan, clear block | A |
| Runs | Failed with no baseline | `continueBlocker` | New isolated worker with handoff | C |
| Tasks | Interrupted apply or undo | task loop status `recovery` | Recover, refusing over newer edits | B |
| Workflows | Verifier format errors | engine `formatErrors` | Existing repair turn | A |
| Workflows | Retries exhausted | engine failure | Code-level repair candidate (section 9) | C |
| MCP | Launch, network, timeout | `mcpFailure` code | Test connection (discovery only) | A |
| MCP | Authentication required | `mcpFailure` code | Sign in; work not needing the server continues | D |
| MCP | Pending configuration transaction | `mcp-recovery list` | Roll back with matching revisions | B |
| Relay | Connection lost | `heartbeat:runtime-self-heal` | Reconnect | A |
| Storage | Low disk | `heartbeat:disk-pressure-guard` | Pause new starts, remove clean worktrees (A); archive and remove terminal worktrees with edits (B) | A, B |
| Storage | Unsafe log or state permissions | `health:storage-safety` | Guided step (`KB-OPS-003`) | D |
| Index | Codebase index stale or corrupt | `health:embeddings-rag`, index status | Rebuild into new generation and swap | B |
| Scheduler | Job repository or provider drift | `heartbeat:scheduler-drift-audit` | Job parks; others run; user updates the job | D |

## 11. Module placement

Respecting the boundaries in `ARCHITECTURE.md` and `test/boundaries.test.ts`:

| Module | New file | Responsibility |
| --- | --- | --- |
| `contracts` | `debugger.ts` | Zod schemas for cases, subjects, codes, grades, grants, decisions, playbook and repair catalogs, request and response unions, agent redaction allowlist |
| `core` | `debugger.ts` | Pure engine: playbook matching, case state machine, authorization against grants, budgets, the repair loop, parking and resume |
| `application` | `debugger.ts` | `DebuggerService`: adapters from Health Check, Heartbeat, task loop, MCP recovery and workflow services to probes and repairs; case, grant and decision store at `$XDG_STATE_HOME/code60/debugger/state.json` (bounded, private modes, like Heartbeat's state file) |
| `bridge` | `debugger.ts` | Typed `ApplicationClient` RPC |
| `gateway` | routes, MCP broker | HTTP route and the three orchestration tools |
| `renderer` | `debugger.tsx`, `debug-action.tsx`, `decision-inbox.tsx` | Debugger page, the shared Debug action, inline chat notices with Undo, the grant section of the workflow and job forms |
| `platform` | none | OS behavior stays behind existing probes (`KB-ARCH-009`) |

The C4 change is one component in `code60-gateway-components` and one runtime flow
(`CON-3.1.2`).

## 12. Measuring the two requirements

Mission Control metrics, live from phase 1:

| Metric | Requirement | Proposed target |
| --- | --- | --- |
| Decisions per 100 workflow tasks | Few interruptions | 5 or fewer, falling over time |
| Share of automatic fixes undone | Autonomy is trustworthy | Under 2% |
| Human-blocked hours per 100 unattended hours (subject parked waiting for a person) | Factory runs on its own | Under 5 |
| Work blocked by an unrelated parked subject | Containment works | Zero |
| Autonomous resolution rate | Both | Rising per release |

A regression in any target is treated as a defect.

## 13. Verification

Per `CON-5.1.2` and `CON-5.1.3`, every repair ships with tests against real
collaborator state machines, using `createFakeHost`:

- grade A and B repairs never file a decision;
- an agent cannot create or widen a grant, and its grade C request without a grant
  returns `parked` and changes nothing;
- a parked workflow task does not delay an independent task (real workflow engine);
- a parked subject resumes when its blocking probe passes, without a new decision;
- a timeout default never destroys data, spends beyond a grant or crosses the floor;
- Undo restores exactly the prior state, and an undone signature is demoted;
- failover picks only installed, signed-in providers, never on a failed check,
  never replays uncertain work, passes no other provider's credentials, honors
  `providerFailover: []`, and returns new tasks to the assigned provider once healthy;
- the worktree archive restores identical tracked and untracked content before removal;
- precondition changed between diagnosis and repair: re-diagnoses, does not act;
- verification fails: grade B is undone and the subject is in its original state;
- backend restart during `repairing`: no replay, verification decides the state;
- workers have no debugger tools (boundary test alongside `SEC-1.3.4`'s);
- agent responses contain no path, hostname, IP or stderr (property test).

A fault-injection fixture set (dead owner, expired sign-in, missing PATH, pending
MCP transaction, interrupted apply, stale index, low disk mid-workflow) runs end to
end in CI, including an unattended workflow that must finish its independent tasks.

## 14. Phases

1. **Model, read path and metrics.** Contracts, core engine, case store; Health Check
   and Heartbeat wrapped as probes; Debug action; Debugger page; section 12 metrics.
   *Implemented.* `src/contracts/debugger.ts`, `src/core/debugger.ts`,
   `src/application/debugger.ts` and `src/renderer/debugger.tsx`, with the Debug action
   on failing Health Check rows. Differences from this plan: cases use the states
   `open`, `resolved` and `closed` (the rest arrive with repairs), and subjects are a
   kind plus an optional id rather than the full union of section 3.1. Only the
   measures phase 1 can produce (open cases, how cases resolved, share fixed by Code60,
   median time to resolve) are shown, on the Debugger page; decisions, undo and blocked
   hours start with phases 2 and 3, and the Mission Control series move to phase 2.
2. **Automatic without asking.** Heartbeat actions as grade A and B repairs under one
   setting; verification and undo for every repair; Notify with Undo; archive
   instead of delete.
   *Phase 2a implemented.* Six grade A repairs, each one Heartbeat action run on
   demand in maintain mode (`HeartbeatService.runActions`, recorded as a
   Debugger-triggered sweep) and followed by the check that found the problem. The one
   setting is four autonomy switches (runs, sidecars, disk, worktrees) that read and
   write the existing Heartbeat policy flags, so the Heartbeat page and the Debugger
   always agree. Code60 repairs a new Health Check case once by itself; after that,
   Repair now is a person's, within 3 attempts per case per hour. A low disk Health Check
   row has no repair: the disk pressure guard pauses new scheduled work but frees no
   space, so that case stays with a person and runbook KB-OPS-002. Each attempt is
   kept on its case (outcome resolved, unresolved, refused or failed), and a case that
   clears after a repair counts as fixed automatically. Mission Control plots open
   Debugger cases. *Phase 2b, planned:* archive instead of delete, Undo snapshots and
   Notify with Undo, which turn grade B repairs on.
3. **Never stop the line.** Parking, containment, resume by itself, safe defaults,
   Decision inbox, digest, pre-flight and forecasts; Health Check and Heartbeat
   become tabs of the Debugger page.
4. **Grants and agent triggers.** Standing grants on workflow, job and global scope;
   remembered decisions; demotion on Undo; the three orchestration tools.
5. **New repairs.** PATH recovery, provider re-verify and failover, MCP Test
   connection and rollback, interrupted task recovery, index rebuild.
6. **Code-level repair.** Verified candidates within grants.
7. **Learning.** Recurrence by signature; a signature that recurs after `resolved`
   within its window parks instead of repairing again.

Each phase updates `src/contracts/knowledge.ts` and regenerates capabilities
(`CON-2.1.5`).

## 15. Decisions

All earlier open questions are settled:

1. **Default global grant.** Grade C allowed for workflows and scheduled jobs,
   2 extra repair attempts per task, and a spend ceiling of 50% of the task's own
   spend so far (section 5.1).
2. **Provider failover.** On by default, with the rules in section 6.2.1.
3. **Undo window and archive retention.** 7 days for Undo snapshots, 30 days for
   worktree archives. Neither is removed early under disk pressure, because that
   would make a grade B fix irreversible without asking; Code60 pauses new starts
   instead, and removing one early is a decision.
4. **Decision timeout while attended.** 30 minutes before the safe default applies;
   immediately when unattended (section 6.6).
5. **Pages.** Health Check and Heartbeat stay separate pages until phase 3, then
   become tabs of the Debugger page with their old addresses kept (section 8.1).
6. **LAN devices.** Paired LAN devices may answer decisions and create grants with
   the same confirmations, per `SEC-1.4`; actions reserved to the desktop shell
   (`SEC-1.6.8`) stay there (section 8.1).
