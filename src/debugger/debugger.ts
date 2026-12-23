import { createHash } from "node:crypto";
import {
  DEBUG_HEALTH_PLAYBOOKS,
  DEBUG_HEARTBEAT_SUBJECTS,
  DEBUG_LIMITS,
  type DebugCase,
  type DebugDeepLink,
  type DebugMetrics,
  type DebugPersistedState,
  type DebugRemedy,
  type DebugRepairAttempt,
  type DebugResolution,
  type DebugRunbookId,
  type DebugSubject,
  type DebugSymptom,
  debugRepairFor,
  HEARTBEAT_FINDING_LIMIT,
  type HealthCheckId,
  type HealthCheckItem,
  type HealthSnapshot,
  type HealthStatus,
  type HeartbeatActionId,
  type HeartbeatRunRecord,
  type IncidentEvent,
} from "../contracts/index.js";

/** One problem as a detector currently sees it, before it becomes or joins a case. */
interface DebugObservation {
  signature: string;
  subject: DebugSubject;
  title: string;
  remedy: DebugRemedy;
  howToFix?: string;
  runbook?: DebugRunbookId;
  link?: DebugDeepLink;
  floor?: true;
  symptom: DebugSymptom;
}

/** What one detector pass saw: problems present, problems Maintenance fixed, and what passed. */
export interface DebugObservations {
  failing: DebugObservation[];
  fixed: DebugObservation[];
  /** True for an open case this pass checked again and found healthy. */
  cleared(item: DebugCase): boolean;
}

const FAILING: ReadonlySet<HealthStatus> = new Set(["warning", "error", "unavailable"]);
const PASSING: ReadonlySet<HealthStatus> = new Set(["healthy", "not_configured"]);
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A stable 16-hex identity for one kind of problem on one subject. */
export function debugSignature(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16);
}

const clip = (text: string, limit: number) => {
  const chars = [...text.trim()];
  return chars.length <= limit ? chars.join("") : `${chars.slice(0, limit - 1).join("")}…`;
};

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const subjectId = (value: string | undefined) => (value && TOKEN.test(value) ? value : undefined);

function healthSignature(checkId: HealthCheckId, targetId?: string): string {
  return debugSignature(["health-check", checkId, targetId ?? ""]);
}

function healthObservation(
  item: HealthCheckItem,
  status: HealthStatus,
  summaryText: string,
  observedAt: string,
  target?: { id: string; label: string },
): DebugObservation | undefined {
  if (!FAILING.has(status)) return undefined;
  const playbook = DEBUG_HEALTH_PLAYBOOKS[item.id];
  const id = subjectId(target?.id);
  const symptom: DebugSymptom = {
    source: "health-check",
    checkId: item.id,
    status: status as "warning" | "error" | "unavailable",
    summary: clip(summaryText || item.title, 300),
    observedAt,
  };
  return {
    signature: healthSignature(item.id, target?.id),
    subject: id ? { kind: playbook.subject, id } : { kind: playbook.subject },
    title: clip(target ? `${item.title}: ${target.label}` : item.title, 160),
    remedy: playbook.remedy,
    ...(playbook.runbook ? { runbook: playbook.runbook } : {}),
    ...(item.deepLink ? { link: item.deepLink } : {}),
    ...(playbook.floor && !debugRepairFor({ symptoms: [symptom] }) ? { floor: true as const } : {}),
    symptom,
  };
}

/**
 * Reads a Health Check snapshot. A check with targets (one per provider, say) is judged per
 * target; others as a whole. Checks never run or still running prove nothing either way.
 */
export function healthObservations(snapshot: HealthSnapshot): DebugObservations {
  const failing: DebugObservation[] = [];
  const passing = new Set<string>();
  for (const item of snapshot.checks) {
    if (item.running) continue;
    const observedAt = item.checkedAt ?? snapshot.generatedAt;
    if (item.targets?.length) {
      for (const target of item.targets) {
        if (target.running) continue;
        const seen = healthObservation(item, target.status, target.summary, observedAt, target);
        if (seen) failing.push(seen);
        else if (PASSING.has(target.status)) passing.add(healthSignature(item.id, target.id));
      }
      continue;
    }
    const seen = healthObservation(item, item.status, item.summary, observedAt);
    if (seen) failing.push(seen);
    else if (PASSING.has(item.status)) passing.add(healthSignature(item.id));
  }
  return { failing, fixed: [], cleared: (item) => passing.has(item.signature) };
}

const AUTOMATIC_REMEDIATIONS = new Set(["auto_reconciled", "auto_cleaned", "auto_healed"]);
const NEEDS_PERSON = new Set(["user_action", "escalate"]);
/** Health findings repeat what the Health Check detector already reports. */
const DUPLICATE_CODES = new Set(["health_warning", "health_error"]);
/** Statuses whose findings are read: the action reached an outcome, even a bad one. */
const RAN = new Set(["passed", "remediated", "warning", "escalated", "failed"]);
/**
 * Statuses of an action that finished its whole check. Only these let a missing finding mean
 * recovery; a failed or escalated action may have stopped before it looked at everything.
 */
const COMPLETED = new Set(["passed", "remediated", "warning"]);

/**
 * Reads one completed Heartbeat sweep. Findings Maintenance fixed become already-resolved
 * cases (the record of autonomous repair); findings that need a person become open cases;
 * an open Heartbeat case whose action ran again without reporting it is cleared.
 */
export function heartbeatObservations(run: HeartbeatRunRecord): DebugObservations {
  const failing: DebugObservation[] = [];
  const fixed: DebugObservation[] = [];
  const checkedActions = new Set<HeartbeatActionId>();
  const observedAt = run.endedAt ?? run.startedAt;
  for (const action of run.actions) {
    if (!RAN.has(action.status)) continue;
    // An action at the finding limit may have dropped findings, so its silence proves nothing.
    if (COMPLETED.has(action.status) && action.findings.length < HEARTBEAT_FINDING_LIMIT) {
      checkedActions.add(action.actionId);
    }
    for (const finding of action.findings) {
      if (finding.audience !== "user" || DUPLICATE_CODES.has(finding.code)) continue;
      const automatic = AUTOMATIC_REMEDIATIONS.has(finding.remediation);
      if (!automatic && !NEEDS_PERSON.has(finding.remediation)) continue;
      const id = subjectId(finding.runId ?? finding.targetHash);
      const link = finding.deepLink ?? action.deepLink;
      const seen: DebugObservation = {
        signature: debugSignature(["heartbeat", action.actionId, finding.code, id ?? ""]),
        subject: {
          kind: DEBUG_HEARTBEAT_SUBJECTS[action.area],
          ...(id ? { id } : {}),
        },
        title: clip(
          finding.targetLabel ? `${finding.title}: ${finding.targetLabel}` : finding.title,
          160,
        ),
        remedy: automatic ? "automatic" : "guided",
        ...(finding.howToFix ? { howToFix: finding.howToFix } : {}),
        ...(link ? { link } : {}),
        symptom: {
          source: "heartbeat",
          actionId: action.actionId,
          code: finding.code,
          severity: finding.severity,
          summary: clip(finding.summary, 300),
          observedAt,
        },
      };
      (automatic ? fixed : failing).push(seen);
    }
  }
  const failingSignatures = new Set(failing.map((seen) => seen.signature));
  return {
    failing,
    fixed,
    cleared: (item) => {
      const latest = item.symptoms[0];
      return (
        latest?.source === "heartbeat" &&
        checkedActions.has(latest.actionId) &&
        !failingSignatures.has(item.signature)
      );
    },
  };
}

/** What one reporter knows to be over, as opposed to merely no longer in its list. */
export interface EventsSettled {
  /** Event keys whose failure the reporter saw end (a later good run, a run continued). */
  resolved: readonly string[];
  /** When given, every subject id the reporter still has; a case about any other is over. */
  subjects?: ReadonlySet<string>;
}

/**
 * Reads the failures one reporter currently has (the scheduler or the run list).
 * A case from the same reporter is cleared only when the reporter says its failure ended or its
 * subject is gone. A failure that only fell out of the reporter's window proves nothing and
 * stays open.
 */
export function eventObservations(
  origin: string,
  events: readonly IncidentEvent[],
  settled: EventsSettled,
): DebugObservations {
  const failing = events.map((event): DebugObservation => {
    const id = subjectId(event.subject.id);
    return {
      signature: debugSignature(["event", origin, event.key]),
      subject: { kind: event.subject.kind, ...(id ? { id } : {}) },
      title: clip(event.title, 160),
      remedy: "guided",
      ...(event.howToFix ? { howToFix: clip(event.howToFix, 300) } : {}),
      ...(event.link ? { link: event.link } : {}),
      symptom: {
        source: "event",
        origin,
        code: event.code,
        summary: clip(event.summary || event.title, 300),
        observedAt: event.observedAt,
      },
    };
  });
  let resolved: Set<string> | undefined;
  return {
    failing,
    fixed: [],
    cleared: (item) => {
      const latest = item.symptoms[0];
      if (latest?.source !== "event" || latest.origin !== origin) return false;
      if (settled.subjects && item.subject.id && !settled.subjects.has(item.subject.id))
        return true;
      resolved ??= new Set(settled.resolved.map((key) => debugSignature(["event", origin, key])));
      return resolved.has(item.signature);
    },
  };
}

function sameSymptom(left: DebugSymptom | undefined, right: DebugSymptom): boolean {
  if (!left || left.source !== right.source || left.summary !== right.summary) return false;
  if (left.source === "event" && right.source === "event") return left.code === right.code;
  if (left.source === "health-check" && right.source === "health-check")
    return left.checkId === right.checkId && left.status === right.status;
  if (left.source === "heartbeat" && right.source === "heartbeat")
    return left.code === right.code && left.severity === right.severity;
  return false;
}

function newCase(
  seen: DebugObservation,
  id: string,
  trigger: DebugCase["trigger"],
  now: string,
): DebugCase {
  return {
    id,
    signature: seen.signature,
    subject: seen.subject,
    title: seen.title,
    trigger,
    state: "open",
    remedy: seen.remedy,
    ...(seen.howToFix ? { howToFix: seen.howToFix } : {}),
    ...(seen.runbook ? { runbook: seen.runbook } : {}),
    ...(seen.link ? { link: seen.link } : {}),
    ...(seen.floor ? { floor: true as const } : {}),
    symptoms: [seen.symptom],
    openedAt: now,
    updatedAt: now,
  };
}

/**
 * Ends a case. The ladder position goes with it; what Relay did and what a person was asked
 * stay as the record. A case that clears while Relay holds it is credited to Relay.
 */
function resolve(item: DebugCase, reason: DebugResolution, now: string): DebugCase {
  const { owner, next: _next, ...rest } = item;
  const briefed = owner === "relay" && (item.relay?.briefs ?? 0) > 0;
  const resolution = reason === "cleared" && briefed ? "relay" : reason;
  return {
    ...rest,
    state: resolution === "person" ? "closed" : "resolved",
    resolution,
    updatedAt: now,
    resolvedAt: now,
  };
}

/** Keeps the newest open cases and the most recently resolved history within bounds. */
function bound(cases: readonly DebugCase[]): DebugCase[] {
  const open = cases
    .filter((item) => item.state === "open")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, DEBUG_LIMITS.openCases);
  const history = cases
    .filter((item) => item.state !== "open")
    .sort((a, b) => (b.resolvedAt ?? b.updatedAt).localeCompare(a.resolvedAt ?? a.updatedAt))
    .slice(0, DEBUG_LIMITS.history);
  return [...open, ...history];
}

export interface DebugApplyResult {
  state: DebugPersistedState;
  changed: boolean;
  /** Case ids by observation signature, for callers that need the case they touched. */
  caseIds: Map<string, string>;
}

/**
 * Folds one detector pass into the case list. A problem already open joins its case (adding a
 * symptom only when what is observed changed); a new one opens a case; a fix recorded by
 * Maintenance resolves its case or is recorded as one already resolved; and open cases the
 * pass found healthy are cleared. The state only changes, and its revision only moves, when
 * something differs, so repeated identical passes write nothing.
 */
export function applyDebugObservations(
  state: DebugPersistedState,
  observations: DebugObservations,
  options: { now: Date; newId: () => string; personSignature?: string },
): DebugApplyResult {
  const now = options.now.toISOString();
  const cases = [...state.cases];
  const caseIds = new Map<string, string>();
  let changed = false;
  const openIndex = (signature: string) =>
    cases.findIndex((item) => item.state === "open" && item.signature === signature);

  for (const seen of observations.failing) {
    const index = openIndex(seen.signature);
    const current = cases[index];
    if (!current) {
      const trigger = seen.signature === options.personSignature ? "person" : "detector";
      const created = newCase(seen, options.newId(), trigger, now);
      cases.push(created);
      caseIds.set(seen.signature, created.id);
      changed = true;
      continue;
    }
    caseIds.set(seen.signature, current.id);
    if (sameSymptom(current.symptoms[0], seen.symptom)) continue;
    // A newer symptom's fix replaces the earlier one; a symptom without a fix keeps it.
    const { howToFix: earlier, floor: _floor, ...kept } = current;
    const howToFix = seen.howToFix ?? earlier;
    // Whether only a person can act follows the newest symptom: a provider that went from a
    // drifted command to a missing one now has a repair Relay may run.
    cases[index] = {
      ...kept,
      title: seen.title,
      ...(howToFix ? { howToFix } : {}),
      ...(seen.floor ? { floor: true as const } : {}),
      symptoms: [seen.symptom, ...current.symptoms].slice(0, DEBUG_LIMITS.symptoms),
      updatedAt: now,
    };
    changed = true;
  }

  for (const seen of observations.fixed) {
    const index = openIndex(seen.signature);
    const current = cases[index];
    const record = current
      ? {
          ...current,
          symptoms: [seen.symptom, ...current.symptoms].slice(0, DEBUG_LIMITS.symptoms),
        }
      : newCase(seen, options.newId(), "detector", now);
    const resolved = resolve(record, "automatic", now);
    if (current) cases[index] = resolved;
    else cases.push(resolved);
    caseIds.set(seen.signature, resolved.id);
    changed = true;
  }

  const handled = new Set([...observations.failing, ...observations.fixed].map((s) => s.signature));
  for (let index = 0; index < cases.length; index++) {
    const item = cases[index];
    if (item?.state !== "open" || handled.has(item.signature)) continue;
    if (!observations.cleared(item)) continue;
    cases[index] = resolve(item, "cleared", now);
    changed = true;
  }

  if (!changed) return { state, changed: false, caseIds };
  return {
    state: { ...state, revision: state.revision + 1, cases: bound(cases) },
    changed: true,
    caseIds,
  };
}

/** Marks an open case closed by a person; refuses a case that is unknown or already resolved. */
export function closeDebugCase(
  state: DebugPersistedState,
  caseId: string,
  now: Date,
): DebugPersistedState {
  const index = state.cases.findIndex((item) => item.id === caseId);
  const current = state.cases[index];
  if (!current) throw new Error("Could not find that case. Refresh the Debugger.");
  if (current.state !== "open") throw new Error("This case is already resolved.");
  const cases = [...state.cases];
  cases[index] = resolve(current, "person", now.toISOString());
  return { ...state, revision: state.revision + 1, cases: bound(cases) };
}

/**
 * Records one repair attempt on its case, newest first. A case that a check cleared during the
 * repair was fixed by it, so its resolution becomes automatic: the measure of what Code60
 * repaired itself. A case that is gone (trimmed while the repair ran) records nothing.
 */
export function recordDebugRepair(
  state: DebugPersistedState,
  caseId: string,
  attempt: DebugRepairAttempt,
): DebugPersistedState {
  const index = state.cases.findIndex((item) => item.id === caseId);
  const current = state.cases[index];
  if (!current) return state;
  const fixedByRepair =
    attempt.outcome === "resolved" &&
    current.resolution === "cleared" &&
    (current.resolvedAt ?? "") >= attempt.startedAt;
  const cases = [...state.cases];
  cases[index] = {
    ...current,
    ...(fixedByRepair ? { resolution: "automatic" as const } : {}),
    attempts: [attempt, ...(current.attempts ?? [])].slice(0, DEBUG_LIMITS.attempts),
    updatedAt: current.state === "open" ? attempt.endedAt : current.updatedAt,
  };
  return { ...state, revision: state.revision + 1, cases: bound(cases) };
}

/** Observation signature for the Health Check row a Debug action names. */
export function healthRowSignature(checkId: HealthCheckId, targetId?: string): string {
  return healthSignature(checkId, targetId);
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return Math.round(value);
}

/**
 * The phase 1 measures of section 12 of the design: open cases, and over the last seven days how
 * resolved cases were resolved, the share Code60 fixed itself, and the median time to resolve.
 */
export function debugMetrics(cases: readonly DebugCase[], now: Date): DebugMetrics {
  const windowStart = now.getTime() - DEBUG_LIMITS.metricWindowDays * DAY_MS;
  const counts: Record<DebugResolution, number> = { automatic: 0, relay: 0, cleared: 0, person: 0 };
  const owners = { supervisor: 0, relay: 0, person: 0 };
  const minutes: number[] = [];
  let open = 0;
  for (const item of cases) {
    if (item.state === "open") {
      open++;
      if (item.owner) owners[item.owner]++;
      continue;
    }
    if (!item.resolution || !item.resolvedAt) continue;
    const resolvedMs = Date.parse(item.resolvedAt);
    if (!(resolvedMs >= windowStart)) continue;
    counts[item.resolution]++;
    minutes.push(Math.max(0, resolvedMs - Date.parse(item.openedAt)) / MINUTE_MS);
  }
  const resolved = counts.automatic + counts.relay + counts.cleared + counts.person;
  return {
    windowDays: DEBUG_LIMITS.metricWindowDays,
    open,
    fixedAutomatically: counts.automatic,
    fixedByRelay: counts.relay,
    clearedOnRecheck: counts.cleared,
    closedByPerson: counts.person,
    owners,
    autonomousRate: resolved ? (counts.automatic + counts.relay) / resolved : null,
    medianMinutesToResolve: median(minutes),
  };
}
