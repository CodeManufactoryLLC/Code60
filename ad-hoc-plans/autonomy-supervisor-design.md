# Autonomy Supervisor design

Status: accepted. Phase 1 is implemented (section 8.1). This record supersedes sections 3, 5.4, 7, 8 and 14 of
[universal-debugger-design.md](universal-debugger-design.md) and keeps its risk grades
(section 4), standing grants (5.1 to 5.3), containment rules (section 6) and verification
rules (section 13).

It changes no `UX-*` or `TEST-*` stipulation. Phase 1 added `SEC-1.3.8` and `SEC-1.3.9`
(section 9).

## 1. The contract

Code60 keeps itself running. For every problem it can detect:

1. Code60 absorbs it where it happened, if a retry is safe.
2. If not, Code60 repairs it from a fixed catalog and proves the repair worked.
3. If not, Relay takes the incident, with tools to act on it.
4. Only if Relay cannot or may not fix it does a person hear about it, as one question
   with one recommended answer, in the Relay conversation.

Two invariants make this testable:

- **I1, always owned.** Every open incident has exactly one owner (`site`, `supervisor`,
  `relay` or `person`), one next action, and a time by which that action happens.
- **I2, people last.** No incident reaches `person` unless rungs 1 to 3 are each exhausted
  or ruled out by the incident's grade.

## 2. What is wrong today

Findings from the code on `main` at `17b575f7`:

| # | Finding | Evidence |
| --- | --- | --- |
| 1 | Relay is not in the loop. No code path hands a problem to Relay. Its only view is one read-only aggregate tool. | `code60_get_heartbeat_status` in `src/contracts/knowledge.ts`; `RelayService.scheduleDelivery` carries worker updates only, and only after a human request |
| 2 | 16 of 17 Health Check playbooks say "Needs a person". | `DEBUG_HEALTH_PLAYBOOKS` in `src/contracts/debugger.ts`: only `relay-health` is `automatic` |
| 3 | The whole repair catalog is six Maintenance actions run again on demand. | `DEBUG_REPAIRS` |
| 4 | An automatic repair is tried once per case, ever, then waits for a person. | `repairAutomatically` skips any case with `attempts.length` |
| 5 | Retries exist only inside workflows. A chat run, a scheduled job, a provider launch or an MCP connection that fails is final and becomes an alert. | `repairs` and `retries` appear only in `src/core/workflow-engine.ts` |
| 6 | Detection is polled, not event-driven. Run, scheduler, workflow and MCP failures never open a case; only a Health Check row or a Maintenance sweep (every 15 minutes by default) does. | `gateway/server.ts` wires `observeHealth` and `observeHeartbeat` only |
| 7 | A person must join seven surfaces: Health Check, Maintenance, Debugger, Services, Mission Control, Logs and Alerts. | `src/contracts/navigation.ts` |
| 8 | The "next step" on a guided case is a link to another page, or a runbook ID shown as plain text that names a file in this repository, not in the product. | `renderer/debugger.tsx` line 443 |
| 9 | Three stores, three vocabularies: 7 health statuses, 8 Maintenance statuses, 3 case states, plus alerts. | `contracts/health-check.ts`, `heartbeat.ts`, `debugger.ts`, `alerts.ts` |

The accepted Universal Debugger design would close findings 3, 4 and part of 5 over seven
phases. It does not deliver the contract, for structural reasons:

- It is a case tracker with a page as its front door. Autonomy is something a person
  watches there.
- Its escalation target is a human Decision inbox. Relay is one of three "equal triggers"
  and gets tools in phase 4 of 7, to use if it happens to think of them.
- It is layered on top of Health Check and Maintenance instead of replacing them, so the
  three pages and three vocabularies stay.
- It has no rung for absorbing a failure at its site, which is where most transient
  failures should end.

## 3. The ladder

One component, the **Supervisor**, owns every incident from detection to closure.

```
failure site ──emit──▶ Incident
                          │
  Rung 1  Absorb     site retries with backoff, only where replay is safe
                          │ still failing
  Rung 2  Repair     Supervisor runs catalog repairs, verifies by re-probe
                          │ no repair, or budget spent
  Rung 3  Relay      Supervisor briefs Relay; Relay acts with supervisor tools
                          │ floor item, or Relay's budget spent
  Rung 4  Person     Relay asks one question in its conversation, with a default
```

Rules that hold on every rung:

- **Contain first.** The incident parks its own subject and nothing else. Unrelated work
  continues (existing design, section 6.1).
- **Verify, do not trust.** A rung succeeds only when the probe that found the problem
  passes afterwards.
- **Resume by itself.** A parked subject records the probes it waits on and resumes when
  they pass, whoever fixed the cause.
- **Never replay uncertain work** (`SEC-1.2.10`, `SEC-4.3.6`). Rung 1 retries only
  failures that happened before the request was accepted. After acceptance, the only
  retry is a fresh session with `buildHandoffPrompt`, which is a rung 2 or 3 action.
- **Bounded.** Each rung has an attempt budget and a deadline. Spending either moves the
  incident up one rung. Nothing loops and nothing waits forever.

### 3.1 Rung 1, absorb

A shared `retryPolicy` in `src/core`, used at each failure site, replaces today's
"fail, then alert":

| Site | Retried | Not retried |
| --- | --- | --- |
| Provider launch and ACP handshake | Spawn failure, handshake timeout, rate limit before the prompt was accepted | Sign-in required, binary missing |
| MCP server connect and discovery | Launch, network, timeout | Authentication required; any business call |
| Scheduled job preparation | Worktree creation, transient Git error, low disk that clears | Repository or branch drift |
| Relay connection | Transport drop | Provider signed out |
| State file write | Transient I/O | Unsafe permissions or ownership |

Each site classifies its error with a fixed code as `transient`, `permanent` or `floor`.
`transient` retries with exponential backoff and jitter (3 attempts within 60 seconds by
default). Anything else, or a spent budget, emits an incident. A retry that succeeds
emits nothing a person sees; it is counted for Mission Control.

### 3.2 Rung 2, repair

The existing catalog and loop from the Universal Debugger design (sections 3.4 and 7),
with three changes:

- **Budgeted, not once.** Repairs retry with backoff inside the catalog budget
  (default 3 attempts in 60 minutes) instead of once per case.
- **Any source.** Run, scheduler, workflow and MCP incidents reach the catalog, not only
  Health Check rows.
- **Grade decides, not a page.** Grades A and B run with no prompt. Grade C runs inside a
  standing grant. Grade D skips this rung.

### 3.3 Rung 3, Relay

This is the rung that does not exist today.

**Delivery.** The Supervisor puts an **incident brief** in a new system lane of Relay's
inbox. Unlike worker updates, the lane does not need a prior human request and is not
stopped by the human pause on worker updates. It has its own switch (section 6). Relay
receives the brief at its next idle moment. Briefs for the same signature merge.

**Brief.** Fixed codes and allowlisted metrics only (`SEC-3.2.6`, `SEC-3.2.11`): subject,
symptom codes, what rungs 1 and 2 tried and how each ended, what is parked behind the
incident, the repairs and actions allowed now with their grades, and the remaining budget.
No paths, hostnames, logs or stderr.

**Tools.** Given to Relay only, never to workers (`SEC-1.3.4`):

| Tool | Effect |
| --- | --- |
| `code60_incident_list`, `code60_incident_get` | Read open incidents and one incident's brief |
| `code60_incident_probe` | Run an incident's probes again |
| `code60_incident_repair` | Run one catalog repair, under the same grade and grant rules as rung 2 |
| `code60_incident_reroute` | Inside a grant: restart the subject in a fresh session with a handoff, or on another signed-in provider |
| `code60_incident_park` | Park the subject with a reason and the probes that resume it |
| `code60_incident_ask` | File the one question for a person (rung 4) |
| `code60_incident_close` | Close with a fixed reason code, only when the probes pass |

Relay cannot widen a grant, lower a grade, or act outside the catalog. What it adds is
judgment: choosing among repairs, noticing that three incidents share one cause, deciding
that a workflow should continue on another provider, and writing the question a person
can answer in one click.

**Budget.** Each incident carries a Relay budget (default 2 turns and a token ceiling).
When it is spent, the incident moves to rung 4 with Relay's last summary attached.

**When Relay is the problem.** If Relay is disconnected, the Supervisor first reconnects
it (grade A), then switches it to another signed-in provider (existing `switch-provider`
action, grade C under the global grant). If neither works, rung 3 is skipped and the
incident goes to rung 4 through an alert, because the conversation is not available.

### 3.4 Rung 4, person

- The question appears in the Relay conversation and as one alert that opens it. Never a
  modal, never a page to go and find.
- It names what happened in one sentence, what Code60 and Relay already tried, the
  recommended option (preselected), and what happens if nobody answers.
- Options are actions, each one click: "Sign in to Claude", "Free 3 GiB by removing these
  4 finished worktrees", "Keep waiting".
- The safe default applies at the timeout (existing design, section 6.6).
- Fixing the cause is an answer: when the probe passes, the question closes by itself.

## 4. One record, one vocabulary

`Incident` replaces `DebugCase`, Health Check attention rows, Maintenance findings meant
for people, and health alerts.

```ts
interface Incident {
  id: string;
  signature: string;              // subject kind + symptom code
  subject: IncidentSubject;       // typed reference, never a raw path
  symptoms: IncidentSymptom[];    // fixed codes plus allowlisted metrics
  grade: "A" | "B" | "C" | "D";   // of the best remaining repair
  state: "absorbing" | "repairing" | "with_relay" | "with_person" | "resolved" | "closed";
  owner: "site" | "supervisor" | "relay" | "person";
  next: { action: string; by: string };   // invariant I1
  parked: IncidentSubject[];      // what waits on this incident
  resumeOn: ProbeId[];
  attempts: IncidentAttempt[];    // every rung's tries, with pre and post probe results
  question?: IncidentQuestion;    // rung 4 only
  openedAt: string; updatedAt: string; resolvedAt?: string;
}
```

Health Check runners and Maintenance actions stay as code, as **probes** and **repairs**
behind the Supervisor. They stop being products with their own pages, state and wording.

**Sources become events.** Each of these emits an incident at the moment of failure:
run end (`failed`, `timed_out`, `interrupted`), scheduler outcome, workflow budget
exhausted, MCP failure code, provider launch failure, Relay connection loss, state
storage failure, and any probe that turns failing. The periodic sweep stays as a backstop
for problems nothing reports, such as disk trend and orphan processes.

## 5. One surface

| Today | After |
| --- | --- |
| Health Check, Maintenance, Debugger (three pages) | One **System** page |
| Guided case with a runbook ID | A question in Relay with one-click options |
| Health alerts, one per failing row | One alert per incident at rung 4 only |
| Autonomy switches on two pages | One **Autonomy** section in Settings |

The System page answers three questions in this order and offers nothing else by default:

1. **Is anything waiting on me?** Rung 4 questions, each answerable in place.
2. **What is Code60 handling?** Open incidents with owner, next action and time.
3. **What did it handle?** Resolved incidents, newest first, with Undo while it lasts.

Probe detail (today's 17 Health Check rows), sweep history and the redacted report move
behind a **Details** disclosure for support use. Old page addresses open the System page.

## 6. Autonomy settings

One place, three controls, defaults chosen for autonomy:

- **Repairs**: per fault domain, `Automatic` (default) or `Detect only`.
- **Relay escalation**: `On` (default) or `Off`, with the per-incident budget. `Off` sends
  incidents from rung 2 straight to rung 4.
- **Standing grants**: as in the existing design, section 5.1.

## 7. Module placement

| Module | File | Responsibility |
| --- | --- | --- |
| `contracts` | `incidents.ts` | Schemas for incidents, subjects, codes, briefs, questions, the repair catalog and the retry classes |
| `core` | `supervisor.ts`, `retry-policy.ts` | Pure ladder state machine, budgets, deadlines, invariants I1 and I2; shared retry policy |
| `application` | `supervisor.ts` | Incident store, probe and repair adapters over the existing Health Check and Maintenance code, Relay lane, resume on probe |
| `application` | `relay-service.ts` | System lane in the inbox; rung 4 question rendering |
| `gateway` | routes, MCP broker | Incident route and the Relay tools |
| `renderer` | `system-page.tsx` | The one surface |

`src/contracts/debugger.ts`, `src/core/debugger.ts`, `src/application/debugger.ts` and
`src/renderer/debugger.tsx` are folded into these. The C4 change is one component and one
runtime flow (`CON-3.1.2`).

## 8. Phases

Each phase ships a visible gain in autonomy and can be released alone.

1. **Spine and Relay rung.** `Incident` contract and store (migrating Debugger cases);
   ladder engine with I1 and I2; budgeted repairs over the six existing repairs; run,
   scheduler, workflow and MCP failures as incident sources; Relay system lane, brief, and
   the read, probe, repair, ask and close tools; rung 4 question in the Relay conversation.
   *After this phase, nothing fails silently into a page, and Relay is told about
   everything the catalog could not fix.*
2. **Absorb.** Shared retry policy at the five sites in section 3.1.
3. **Contain and reroute.** Parking, resume on probe, provider failover and fresh-session
   reroute inside the default global grant; Relay self-recovery.
4. **One surface.** System page; Health Check, Maintenance and Debugger pages removed;
   alerts reduced to rung 4; Autonomy settings.
5. **Wider catalog.** PATH recovery, index rebuild into a new generation, MCP Test
   connection and rollback, interrupted apply recovery, worktree archive with Undo.
6. **Code-level repair.** Verified candidates inside grants (existing design, section 9).

### 8.1 Phase 1 as built

Phase 1 is in the code. It differs from the text above in these ways:

- The record is still called a Debugger case, and the Debugger page and `Debugger*` names
  stay until phase 4. The saved state moved to format 2; format 1 is read and migrated.
- A case keeps the states `open`, `resolved` and `closed`. Its place on the ladder is in
  `owner` (supervisor, relay or person) and `next` (the action and its time), not in new
  states. `ladderViolations` in `src/core/supervisor.ts` checks I1 and I2.
- Repair budget: 3 attempts per case per hour, with a 2 and then 10 minute backoff. Relay
  budget: 2 briefs per case, 20 minutes each, 12 automatic briefs a day. A case waiting on a
  person is checked again every 15 minutes and closes by itself when the check passes.
- Sources: Health Check, Maintenance, failed scheduled jobs, failed workflows and failed
  project agent runs. An MCP server failure reaches a case through its Health Check probe;
  it is not yet a source of its own.
- A pushed failure (a run, a job, a workflow) clears only when its reporter saw it end or its
  subject is gone, never because it left the reporter's recent history. Probe and close ask
  the reporter again. When the day's 12 briefs are used, a case that has waited one Relay
  window goes to a person with the reason "Relay reached its daily limit". A finding its
  repair cannot change (low disk, a capped restart, a refused stop) skips the repair rung, and
  a memory sidecar that does not answer gets the sidecar repair. The saved state is format 3.
- One repair starts work again instead of running a Maintenance action: `rerun-job` runs a
  scheduled job that started and then failed, timed out or was interrupted. It spends
  provider budget, so the Supervisor never starts it: Relay runs it at its step, or a person
  does, once for a failure, and only while the Retry failed work switch is on. That switch
  is the Heartbeat policy flag `autoRetryFailedWork` and starts off. A job that could not
  start has no retry. The saved state is format 4, and Heartbeat's is format 3. A failed
  worker has no retry yet: continuing a run only works in the selected project.
- Rung 4 shows the question under Waiting on you on the Debugger page, and Relay says it
  in its reply. There are no answer buttons inside the conversation yet.
- The Recover Relay repair reconnects the built-in Relay when its connection failed or its
  session ended in a failure, at most three times an hour. It leaves Relay alone after a
  person's Stop, while Relay has workers, and when the provider needs a sign-in. A Relay that
  is connected but reports an error is not reconnected. Switching Relay to another provider
  is still phase 3.

## 9. Security notes

- Relay gains tools that change state. Each is limited to catalog repairs and to subjects
  inside Code60-owned territory, and runs the same grade and grant checks as rung 2. This
  is `SEC-1.3.8`: the incident tools are offered to the built-in Relay only, accept no
  repair, command or target from the agent, and return fixed codes.
- The system lane lets Code60 start a Relay turn with no human request, which spends
  provider budget. This is `SEC-1.3.9`: system-started turns are bounded per incident and
  per day, can be switched off, yield to human work and a person's Stop, and grant no
  worker, plan or task authority.
- Briefs and tool results follow the `mcpTroubleshootingReportSchema` allowlist approach.

## 10. Measures

Shown on the System page and in Mission Control from phase 1:

| Measure | Target |
| --- | --- |
| Share of incidents resolved at rungs 1 and 2 | Rising per release |
| Share resolved at rung 3 | Rising, then falling as repairs move into the catalog |
| Share reaching a person | Under 5% |
| Incidents open with no owner or a passed deadline (I1) | Zero, enforced by test |
| Median time from detection to resolution | Falling per release |
| Work blocked by an unrelated incident | Zero |

A repair Relay performs twice for the same signature is a candidate for the catalog; the
System page lists these, so the deterministic rungs grow from what Relay learns.

## 11. Verification

Per `CON-5.1.2` and `CON-5.1.3`, against real state machines with `createFakeHost`:

- property test for I1 and I2 over random event sequences;
- a transient failure at each site in section 3.1 is absorbed and files no incident;
- a failure after acceptance is never retried at the site;
- a failed repair moves up exactly one rung when its budget is spent, and never loops;
- a brief contains no path, hostname, address or stderr (property test);
- Relay cannot run a repair outside the catalog or above its grant;
- workers have no supervisor tools (boundary test);
- with Relay disconnected and no other provider, the incident reaches a person by alert;
- a parked subject resumes when its probe passes, and its question closes by itself;
- backend restart mid-repair: no replay; verification decides the state;
- fault-injection run in CI: expired sign-in, missing PATH, dead owner, low disk and an
  MCP outage during an unattended workflow, which must finish its independent tasks.
