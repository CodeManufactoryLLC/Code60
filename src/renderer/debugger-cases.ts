import {
  DEBUG_LIMITS,
  DEBUG_PERSON_REASON_LABELS,
  DEBUG_REPAIRS,
  DEBUG_RESOLUTION_LABELS,
  DEBUG_SUBJECT_LABELS,
  type DebugAutonomyDomain,
  type DebugCase,
  type DebugDeepLink,
  type DebugLoop,
  type DebugRepairAttempt,
  type DebugSnapshot,
  type DebugSymptom,
  debugRepairAvailability,
  HEALTH_STATUS_LABELS,
} from "../bridge/index.js";
import { formatDateTime } from "./date-format.js";

/**
 * The Debugger's single case list. Every case, open or resolved, becomes one row that answers
 * the same five questions: what was detected, who it was escalated to, whether they handled it,
 * what is scheduled next, and how many repairs and Relay briefs were used and are left. Pure, so
 * the page and its tests read the same answers.
 */

const MINUTE_MS = 60_000;

/** "4 min", "2 h 5 min", "3 d 4 h"; "None yet" before anything has resolved. */
export function formatDebugMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return "None yet";
  const whole = Math.round(minutes);
  if (whole < 60) return `${whole} min`;
  const days = Math.floor(whole / 1440);
  const hours = Math.floor((whole % 1440) / 60);
  if (days > 0) return hours ? `${days} d ${hours} h` : `${days} d`;
  const rest = whole % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** "in 8 min", or "due now" once the time has come. */
export function formatDebugDue(at: string, now: Date): string {
  const minutes = (Date.parse(at) - now.getTime()) / MINUTE_MS;
  if (!(minutes >= 0.5)) return "due now";
  return `in ${formatDebugMinutes(minutes)}`;
}

/** Who has held a problem: the ladder's rungs in order, or a workflow's own agents. */
export type DebugHolder = "code60" | "relay" | "person" | "worker" | "verifier";
export const DEBUG_HOLDER_LABELS: Readonly<Record<DebugHolder, string>> = {
  code60: "Code60",
  relay: "Relay",
  person: "You",
  worker: "Workflow worker",
  verifier: "Workflow verifier",
};

export type DebugCaseFilter = "all" | "waiting" | "active" | "resolved";
export const DEBUG_CASE_FILTERS: readonly { id: DebugCaseFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "waiting", label: "Waiting on you" },
  { id: "active", label: "In progress" },
  { id: "resolved", label: "Resolved" },
];

/** How far a case got: fixed, closed by a person, being worked on, not yet, or waiting on you. */
export type DebugHandledStatus = "fixed" | "closed" | "working" | "pending" | "waiting";

/** The five answers every row gives, whatever kind of problem it is. */
interface DebugRowAnswers {
  id: string;
  title: string;
  open: boolean;
  bucket: Exclude<DebugCaseFilter, "all">;
  /** When the row last changed; rows sort newest first within a bucket. */
  sortAt: string;
  /** 1. Which problem was detected, by which check, and when. */
  detected: { area: string; by: string; at: string; summary: string; detail?: string };
  /** 2. Everyone the problem was escalated to so far, and who holds it now. */
  escalation: { trail: DebugHolder[]; current: DebugHolder | null; why?: string; note?: string };
  /** 3. Whether the holder handled it. */
  handled: { status: DebugHandledStatus; text: string; at?: string; question?: string };
  /** 4. The one step scheduled next, and when or what follows. */
  scheduled: { text: string; at?: string; due?: string; detail?: string };
  /** 5. Repairs and Relay briefs (or a workflow's repairs and retries) used and left. */
  retries: { repairs: string; relay: string };
}

/** A Supervisor case. */
export interface DebugCaseRow extends DebugRowAnswers {
  kind: "case";
  item: DebugCase;
}

/** A workflow task repairing or retrying right now. Live, never escalated, never a case. */
export interface DebugLoopRow extends DebugRowAnswers {
  kind: "loop";
  loop: DebugLoop;
}

export type DebugProblemRow = DebugCaseRow | DebugLoopRow;

const ATTEMPT_OUTCOMES: Readonly<Record<DebugRepairAttempt["outcome"], string>> = {
  resolved: "Fixed",
  unresolved: "Did not fix it",
  refused: "Switched off",
  failed: "Failed",
};

const LAST_ATTEMPT: Readonly<Record<DebugRepairAttempt["outcome"], string>> = {
  resolved: "the last repair fixed it",
  unresolved: "the last repair did not fix it",
  refused: "the last repair was switched off",
  failed: "the last repair failed",
};

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Who started a repair attempt, in plain words. */
function attemptBy(attempt: DebugRepairAttempt): string {
  if (attempt.trigger === "person") return "a person";
  return attempt.trigger === "relay" ? "Relay" : "Code60";
}

/** One repair attempt without its time: who started it and what came of it. */
export function describeDebugAttemptResult(attempt: DebugRepairAttempt): string {
  return `Repair started by ${attemptBy(attempt)}: ${ATTEMPT_OUTCOMES[attempt.outcome]}. ${attempt.summary}`;
}

/** Plain words for one observed symptom: where it came from and how bad it was. */
export function describeDebugSymptom(symptom: DebugSymptom): string {
  if (symptom.source === "health-check")
    return `Health Check: ${HEALTH_STATUS_LABELS[symptom.status]}. ${symptom.summary}`;
  if (symptom.source === "event") return `Reported when it failed. ${symptom.summary}`;
  const severity =
    symptom.severity === "info" ? "Note" : symptom.severity === "warning" ? "Warning" : "Error";
  return `Maintenance: ${severity}. ${symptom.summary}`;
}

/** The detector behind a symptom, as a person knows it. */
function detectorLabel(symptom: DebugSymptom | undefined): string {
  if (!symptom) return "Code60's checks";
  if (symptom.source === "health-check") return "Health Check";
  if (symptom.source === "heartbeat") return "Maintenance";
  if (symptom.origin === "scheduler") return "Scheduled Jobs";
  if (symptom.origin === "runs") return "Agent runs";
  if (symptom.origin.startsWith("workflow:")) return "Workflows";
  return "Code60's checks";
}

/** The check that first reported a case; a person who opened it from Health Check is named. */
function detectedBy(item: DebugCase): string {
  const first = detectorLabel(item.symptoms[item.symptoms.length - 1]);
  return item.trigger === "person" ? `You, from ${first}` : first;
}

const HOLDERS: Readonly<Record<NonNullable<DebugCase["owner"]>, DebugHolder>> = {
  supervisor: "code60",
  relay: "relay",
  person: "person",
};

function escalation(item: DebugCase, inRepair: boolean): DebugCaseRow["escalation"] {
  const attempts = item.attempts ?? [];
  const briefs = item.relay?.briefs ?? 0;
  const trail: DebugHolder[] = [];
  if (attempts.length || inRepair || item.owner === "supervisor" || item.resolution === "automatic")
    trail.push("code60");
  if (briefs > 0 || item.owner === "relay" || item.resolution === "relay") trail.push("relay");
  if (item.question || item.owner === "person") trail.push("person");
  const current =
    item.state !== "open" ? null : inRepair ? "code60" : item.owner ? HOLDERS[item.owner] : null;
  const reason = item.question?.reason;
  return {
    trail,
    current,
    ...(reason ? { why: DEBUG_PERSON_REASON_LABELS[reason] } : {}),
  };
}

function resolvedText(item: DebugCase): string {
  switch (item.resolution) {
    case "automatic":
      return "Yes, fixed by Code60";
    case "relay":
      return "Yes, fixed by Relay";
    case "cleared":
      return "Yes, it cleared on recheck";
    case "person":
      return "Closed by a person";
    default:
      return "Resolved";
  }
}

function handled(item: DebugCase, inRepair: boolean): DebugCaseRow["handled"] {
  if (item.state !== "open") {
    return {
      status: item.resolution === "person" ? "closed" : "fixed",
      text: resolvedText(item),
      ...(item.resolvedAt ? { at: item.resolvedAt } : {}),
    };
  }
  if (inRepair) return { status: "working", text: "Code60 is running a repair now" };
  const last = item.attempts?.[0];
  if (item.owner === "person") {
    return {
      status: "waiting",
      text: "No, waiting on you",
      ...(item.question ? { at: item.question.askedAt, question: item.question.text } : {}),
      ...(!item.question && item.howToFix ? { question: item.howToFix } : {}),
    };
  }
  if (item.owner === "relay") {
    if (item.next?.action === "await_relay" && item.relay?.briefedAt)
      return { status: "working", text: "Relay is working on it", at: item.relay.briefedAt };
    return { status: "pending", text: "Not yet, waiting to hand it to Relay" };
  }
  if (item.owner === "supervisor") {
    return last
      ? { status: "pending", text: `Not yet, ${LAST_ATTEMPT[last.outcome]}`, at: last.endedAt }
      : { status: "pending", text: "Not yet, no repair tried" };
  }
  return { status: "pending", text: "Not yet, Code60 places it on its next pass" };
}

/** Attempts that count against the repair budget at `now`. */
function recentAttempts(item: DebugCase, now: Date): DebugRepairAttempt[] {
  const windowStart = now.getTime() - DEBUG_LIMITS.repairBudgetMinutes * MINUTE_MS;
  return (item.attempts ?? []).filter((attempt) => Date.parse(attempt.startedAt) >= windowStart);
}

function scheduled(item: DebugCase, inRepair: boolean, now: Date): DebugCaseRow["scheduled"] {
  if (item.state !== "open") return { text: "Nothing, it is resolved" };
  if (inRepair) return { text: "Repair running now" };
  const next = item.next;
  if (!next) return { text: "Placed on Code60's next pass" };
  const when = { at: next.by, due: formatDebugDue(next.by, now) };
  switch (next.action) {
    case "repair": {
      const attempt = recentAttempts(item, now).length + 1;
      return { text: `Repair attempt ${attempt} of ${DEBUG_LIMITS.repairBudget}`, ...when };
    }
    case "brief_relay":
      return { text: "Hand to Relay when it is free", ...when };
    case "await_relay":
      return {
        text:
          (item.relay?.briefs ?? 0) >= DEBUG_LIMITS.relayBriefs
            ? "Relay's time ends, then it comes to you"
            : "Relay's time ends, then Relay is asked again",
        ...when,
      };
    case "await_person":
      return { text: "Code60 checks whether it is fixed", ...when };
  }
}

function repairRetries(
  item: DebugCase,
  autonomy: Readonly<Record<DebugAutonomyDomain, boolean>> | null,
  now: Date,
): string {
  const repairId = debugRepairAvailability(item, autonomy, now).repairId;
  const total = item.attempts?.length ?? 0;
  if (!repairId) return "No automatic repair exists";
  if (item.state !== "open")
    return total ? `${plural(total, "repair")} tried` : "No repair was needed";
  const domain = DEBUG_REPAIRS[repairId].domain;
  if (domain && autonomy && !autonomy[domain])
    return `Repairs switched off, ${plural(total, "repair")} tried`;
  const recent = recentAttempts(item, now);
  const budget = DEBUG_LIMITS.repairBudget;
  const left = Math.max(0, budget - recent.length);
  const inAll = total > recent.length ? `, ${total} in all` : "";
  if (left > 0) return `${recent.length} of ${budget} repairs used this hour, ${left} left${inAll}`;
  const oldest = recent[recent.length - 1];
  const reopens = oldest
    ? `, more ${formatDebugDue(
        new Date(
          Date.parse(oldest.startedAt) + DEBUG_LIMITS.repairBudgetMinutes * MINUTE_MS,
        ).toISOString(),
        now,
      )}`
    : "";
  return `All ${budget} repairs used this hour${reopens}${inAll}`;
}

function relayRetries(item: DebugCase, relayEscalation: boolean): string {
  const briefs = item.relay?.briefs ?? 0;
  if (item.floor) return "Relay skipped, only you can do this";
  if (item.state !== "open")
    return briefs ? `${plural(briefs, "Relay brief")} used` : "Relay was not needed";
  if (!relayEscalation && briefs === 0) return "Relay escalation is off";
  const max = DEBUG_LIMITS.relayBriefs;
  return `${briefs} of ${max} Relay briefs used, ${Math.max(0, max - briefs)} left`;
}

/** One case as the five answers the Debugger shows for it. */
export function debugCaseRow(
  item: DebugCase,
  snapshot: Pick<DebugSnapshot, "autonomy" | "repairing" | "relayEscalation">,
  now: Date,
): DebugCaseRow {
  const open = item.state === "open";
  const inRepair = open && snapshot.repairing.includes(item.id);
  return {
    kind: "case",
    item,
    id: item.id,
    title: item.title,
    open,
    sortAt: item.resolvedAt ?? item.updatedAt,
    bucket: !open ? "resolved" : item.owner === "person" && !inRepair ? "waiting" : "active",
    detected: {
      area: DEBUG_SUBJECT_LABELS[item.subject.kind],
      by: detectedBy(item),
      at: item.openedAt,
      summary: item.symptoms[0]?.summary ?? item.title,
    },
    escalation: escalation(item, inRepair),
    handled: handled(item, inRepair),
    scheduled: scheduled(item, inRepair, now),
    retries: {
      repairs: repairRetries(item, snapshot.autonomy, now),
      relay: relayRetries(item, snapshot.relayEscalation),
    },
  };
}

const WORKFLOWS_LINK: DebugDeepLink = { kind: "page", id: "workflows", label: "Workflows" };

/** What the workflow engine does if the verifier rejects the current attempt. */
function nextLoopStep(loop: DebugLoop): string {
  if (loop.repairsUsed < loop.repairsAllowed)
    return `repair pass ${loop.repairsUsed + 1} of ${loop.repairsAllowed}`;
  if (loop.retriesUsed < loop.retriesAllowed)
    return `fresh-session retry ${loop.retriesUsed + 1} of ${loop.retriesAllowed}`;
  return "the workflow fails and comes here as a problem";
}

/** One live workflow repair loop as the same five answers a case gives. */
export function debugLoopRow(loop: DebugLoop): DebugLoopRow {
  const retrying = loop.repairsUsed === 0;
  const attempt = retrying
    ? `fresh-session retry ${loop.retriesUsed} of ${loop.retriesAllowed}`
    : `repair pass ${loop.repairsUsed} of ${loop.repairsAllowed}`;
  const verifying = loop.phase === "verifier";
  const repairsLeft = Math.max(0, loop.repairsAllowed - loop.repairsUsed);
  const retriesLeft = Math.max(0, loop.retriesAllowed - loop.retriesUsed);
  return {
    kind: "loop",
    loop,
    id: `loop:${loop.workflowId}`,
    title: `Workflow: ${loop.name}`,
    open: true,
    bucket: "active",
    sortAt: loop.updatedAt,
    detected: {
      area: DEBUG_SUBJECT_LABELS.workflow,
      by: "the workflow engine",
      at: loop.since,
      summary: loop.reason ?? "A task was sent back for another attempt.",
      detail: `Task ${loop.taskIndex + 1} of ${loop.taskCount}: ${loop.task}. ${
        loop.reason ? `Latest reason: ${loop.reason}` : "No reason was given."
      }`,
    },
    escalation: {
      trail: verifying ? ["worker", "verifier"] : ["worker"],
      current: verifying ? "verifier" : "worker",
      note: "Not escalated while repairs or retries are left.",
    },
    handled: {
      status: "working",
      text: verifying
        ? `Not yet, the verifier is checking ${attempt}`
        : `Not yet, the worker is on ${attempt}`,
      at: loop.since,
    },
    scheduled: verifying
      ? { text: "Verifier's verdict", detail: `If it rejects: ${nextLoopStep(loop)}.` }
      : {
          text: `Verifier checks ${attempt}`,
          detail: `If it rejects: ${nextLoopStep(loop)}.`,
        },
    retries: {
      repairs: `Repair ${loop.repairsUsed} of ${loop.repairsAllowed}, retry ${loop.retriesUsed} of ${loop.retriesAllowed}`,
      relay: `${plural(repairsLeft, "repair")} and ${plural(retriesLeft, "retry", "retries")} left`,
    },
  };
}

/** Actions a live loop offers: only the way to its workflow. */
export function debugLoopActions(options: { canNavigate: boolean }): DebugCaseAction[] {
  return options.canNavigate
    ? [{ id: "link", label: "Open Workflows", disabled: false, link: WORKFLOWS_LINK }]
    : [];
}

const BUCKET_ORDER: Readonly<Record<DebugCaseRow["bucket"], number>> = {
  waiting: 0,
  active: 1,
  resolved: 2,
};

/**
 * Every case in one list: waiting on you first, then in progress, then resolved; newest first
 * within each.
 */
export function debugCaseRows(
  snapshot: Pick<DebugSnapshot, "open" | "history" | "autonomy" | "repairing" | "relayEscalation">,
  now: Date,
): DebugCaseRow[] {
  return sortRows(
    [...snapshot.open, ...snapshot.history].map((i) => debugCaseRow(i, snapshot, now)),
  );
}

function sortRows<T extends DebugProblemRow>(rows: T[]): T[] {
  return rows.sort(
    (a, b) => BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] || b.sortAt.localeCompare(a.sortAt),
  );
}

/**
 * Every problem in one list: the cases, and the workflow tasks repairing right now (in
 * progress). A snapshot from before loops existed has none.
 */
export function debugProblemRows(
  snapshot: Pick<
    DebugSnapshot,
    "open" | "history" | "autonomy" | "repairing" | "relayEscalation" | "loops"
  >,
  now: Date,
): DebugProblemRow[] {
  return sortRows<DebugProblemRow>([
    ...debugCaseRows(snapshot, now),
    ...(snapshot.loops ?? []).map(debugLoopRow),
  ]);
}

/** How many rows each filter shows. */
export function debugFilterCounts(
  rows: readonly Pick<DebugProblemRow, "bucket">[],
): Record<DebugCaseFilter, number> {
  const counts: Record<DebugCaseFilter, number> = {
    all: rows.length,
    waiting: 0,
    active: 0,
    resolved: 0,
  };
  for (const row of rows) counts[row.bucket]++;
  return counts;
}

export function filterDebugRows<T extends Pick<DebugProblemRow, "bucket">>(
  rows: readonly T[],
  filter: DebugCaseFilter,
): T[] {
  return filter === "all" ? [...rows] : rows.filter((row) => row.bucket === filter);
}

export interface DebugTimelineEntry {
  at: string;
  text: string;
}

/** Everything that happened to a case, oldest first: who did what, and when. */
export function debugCaseTimeline(item: DebugCase): DebugTimelineEntry[] {
  const entries: DebugTimelineEntry[] = [
    { at: item.openedAt, text: `Detected by ${detectedBy(item)}.` },
  ];
  for (const symptom of [...item.symptoms].reverse())
    entries.push({ at: symptom.observedAt, text: describeDebugSymptom(symptom) });
  for (const attempt of [...(item.attempts ?? [])].reverse())
    entries.push({ at: attempt.startedAt, text: describeDebugAttemptResult(attempt) });
  const briefs = item.relay?.briefs ?? 0;
  if (briefs > 0 && item.relay?.briefedAt) {
    entries.push({
      at: item.relay.briefedAt,
      text: `Handed to Relay (brief ${briefs} of ${DEBUG_LIMITS.relayBriefs}).`,
    });
  }
  if (item.question) {
    entries.push({
      at: item.question.askedAt,
      text: `Asked you. ${DEBUG_PERSON_REASON_LABELS[item.question.reason]}: ${item.question.text}`,
    });
  }
  if (item.state !== "open" && item.resolvedAt) {
    const how = item.resolution ? DEBUG_RESOLUTION_LABELS[item.resolution] : "Resolved";
    entries.push({ at: item.resolvedAt, text: `${how}.` });
  }
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.at.localeCompare(b.entry.at) || a.index - b.index)
    .map(({ entry }) => entry);
}

/** One row action, in the order the row's menu lists them. */
export interface DebugCaseAction {
  id: "repair" | "recheck" | "escalate" | "relay" | "link" | "close";
  label: string;
  disabled: boolean;
  link?: DebugDeepLink;
}

const RELAY_LINK: DebugDeepLink = { kind: "relay", id: "relay", label: "Relay" };

/** Whether a person may hand this case to Relay now, and if not, why not. */
export function debugEscalateAvailability(
  item: Pick<DebugCase, "owner" | "floor" | "next">,
  snapshot: Pick<DebugSnapshot, "relayEscalation">,
): { available: boolean; reason?: string } {
  if (item.floor) return { available: false, reason: "Relay cannot do this step for you." };
  if (!snapshot.relayEscalation)
    return { available: false, reason: "Turn on Relay escalation to hand this to Relay." };
  if (item.owner === "relay") return { available: false, reason: "Relay already has this." };
  return { available: true };
}

/** The actions an open case offers. Resolved cases offer none. */
export function debugCaseActions(
  row: DebugCaseRow,
  snapshot: Pick<DebugSnapshot, "autonomy" | "repairing" | "relayEscalation">,
  options: { now: Date; busy: boolean; canNavigate: boolean },
): DebugCaseAction[] {
  const { item } = row;
  if (!row.open) return [];
  const { busy, canNavigate, now } = options;
  const inRepair = snapshot.repairing.includes(item.id);
  const repair = debugRepairAvailability(item, snapshot.autonomy, now);
  const actions: DebugCaseAction[] = [];
  if (repair.repairId)
    actions.push({
      id: "repair",
      label: inRepair ? "Repairing…" : "Repair now",
      disabled: busy || inRepair || !repair.available,
    });
  actions.push({ id: "recheck", label: "Check again", disabled: busy });
  actions.push({
    id: "escalate",
    label: "Ask Relay",
    disabled: busy || !debugEscalateAvailability(item, snapshot).available,
  });
  if (canNavigate && (item.relay?.briefs ?? 0) > 0)
    actions.push({ id: "relay", label: "Open Relay", disabled: false, link: RELAY_LINK });
  if (canNavigate && item.link && item.link.kind !== "relay")
    actions.push({ id: "link", label: item.link.label, disabled: false, link: item.link });
  actions.push({ id: "close", label: "Close case", disabled: busy });
  return actions;
}

/** The time a row's answer refers to, in the page's date format. */
export function debugRowTime(at: string | undefined): string | undefined {
  return at ? formatDateTime(at) : undefined;
}
