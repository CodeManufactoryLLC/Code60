import {
  DEBUG_LIMITS,
  DEBUG_REPAIRS,
  type DebugAutonomyDomain,
  type DebugCase,
  type DebugNextAction,
  type DebugOwner,
  type DebugPersistedState,
  type DebugPersonReason,
  type DebugRepairId,
  type DebugSubject,
  debugRepairAvailability,
  debugRepairFor,
  type IncidentBrief,
  renderIncidentBrief,
} from "../contracts/index.js";

/**
 * The escalation ladder. Pure: given the cases and
 * the time, it says who owns each open case, what happens next and by when, and which steps are
 * due. The Supervisor service performs the steps and feeds the results back in.
 *
 * Two invariants hold after every pass and are checked by `ladderViolations`:
 * I1, every open case has one owner, one next action and a time; and I2, a case reaches a
 * person only as a floor item, after Relay asked, ran out of budget (for the case or for the
 * day), was switched off or could not be reached, or when the owner chain of a Factory spec's
 * question or stop ended at the person.
 */
export interface LadderContext {
  now: Date;
  /** Which automatic repairs are switched on; null when Maintenance is unavailable. */
  autonomy: Readonly<Record<DebugAutonomyDomain, boolean>> | null;
  /** Whether Relay can take a brief right now. */
  relayReady: boolean;
  /**
   * Whether Relay is connected and only busy: in a turn, or with other work due first. A busy
   * Relay is not unreachable; it can take a brief once its work ends.
   */
  relayBusy?: boolean;
  /**
   * Whether the owner chain of what a case is about (a Factory spec's waiting question or Needs
   * attention stop) has ended at the person: its Work Owner's step and Relay's step are over.
   */
  ownerChainEnded?(subject: DebugSubject): boolean;
}

export type LadderStep =
  | { kind: "repair"; caseId: string; repairId: DebugRepairId }
  | { kind: "brief"; caseIds: string[] }
  | { kind: "recheck"; caseId: string };

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Cases one Relay turn may carry, so a burst of failures costs one turn. */
const BRIEF_BATCH = 5;

const iso = (ms: number) => new Date(ms).toISOString();
const after = (instant: string, minutes: number) => Date.parse(instant) + minutes * MINUTE_MS;

/** System-started Relay turns still allowed in the 24 hours ending now. */
export function relayTurnsLeft(state: Pick<DebugPersistedState, "relayBriefs">, now: Date): number {
  const since = now.getTime() - DAY_MS;
  const used = state.relayBriefs.filter((at) => Date.parse(at) > since).length;
  return Math.max(0, DEBUG_LIMITS.relayDailyBriefs - used);
}

interface Placement {
  owner: DebugOwner;
  action: DebugNextAction;
  /** A fixed time for this step, or undefined to keep the time already set (or start now). */
  by?: number;
  /** Set when the case moves to a person. */
  reason?: DebugPersonReason;
}

const QUESTIONS: Readonly<Record<Exclude<DebugPersonReason, "relay_asked">, string>> = {
  floor: "Only you can do this step.",
  relay_budget: "Code60 and Relay could not fix this.",
  relay_off: "Code60 could not repair this. Automatic reports to Relay are off.",
  relay_unavailable: "Code60 could not repair this, and Relay could not be reached.",
  relay_daily_budget: "Code60 could not repair this, and Relay reached its daily limit.",
  owner_chain: "The spec's Work Owner and Relay did not settle this.",
};

function questionText(item: DebugCase, reason: Exclude<DebugPersonReason, "relay_asked">): string {
  const step = item.howToFix ?? (item.link ? `Open ${item.link.label}.` : "");
  const note = reason === "relay_budget" && item.relay?.note ? ` Relay: ${item.relay.note}` : "";
  const text = `${QUESTIONS[reason]}${note}${step ? ` ${step}` : ""}`;
  return [...text].slice(0, DEBUG_LIMITS.questionChars).join("");
}

/**
 * Where one open case stands. Relay's step of a Factory spec's owner chain is also Relay's rung
 * here, so once that chain has ended at the person the case goes to the person too, whatever is
 * left of Relay's budget. A case a person handed to Relay afterwards keeps Relay's rung until one
 * of Relay's own limits returns it.
 */
function place(item: DebugCase, state: DebugPersistedState, ctx: LadderContext): Placement {
  const placed = rung(item, state, ctx);
  if (placed.owner === "relay" && !item.relay?.handedAt && ctx.ownerChainEnded?.(item.subject))
    return { owner: "person", action: "await_person", reason: "owner_chain" };
  return placed;
}

/**
 * Whether Relay can take a case as its step of an owner chain, read from the same limits the
 * ladder keeps: the escalation switch, briefs per case, minutes per brief, system-started turns
 * per day and a Relay that cannot be told (a person's Stop, no connection). `reachable` once Relay
 * was briefed and its time runs, `busy` while the brief still waits (no case yet, a repair first,
 * Relay in a turn), and `unreachable` when a limit holds Relay, so the item moves to the person at
 * once instead of after a waiting window.
 */
export function relayStepReach(
  item: DebugCase | undefined,
  state: DebugPersistedState,
  ctx: LadderContext,
): "reachable" | "busy" | "unreachable" {
  if (!state.relayEscalation) return "unreachable";
  const placed = item?.state === "open" ? place(item, state, ctx) : undefined;
  if (placed?.owner === "person") return "unreachable";
  if (placed?.action === "await_relay") return "reachable";
  if (!ctx.relayReady && ctx.relayBusy !== true) return "unreachable";
  return relayTurnsLeft(state, ctx.now) === 0 ? "unreachable" : "busy";
}

/** The ladder alone. Depends only on the case, settings and the time. */
function rung(item: DebugCase, state: DebugPersistedState, ctx: LadderContext): Placement {
  const now = ctx.now.getTime();
  // A person may enable a local repair after the case came to them with reports off.
  // Keep other questions with the person until the problem clears or they hand it on.
  if (item.question && (item.question.reason !== "relay_off" || item.attempts?.length))
    return { owner: "person", action: "await_person" };

  // Rung 2: a catalog repair, within its budget and after its backoff.
  // A repair that spends provider budget is never the Supervisor's to start: it waits for Relay.
  const repair = debugRepairAvailability(item, ctx.autonomy, ctx.now);
  if (repair.available && DEBUG_REPAIRS[repair.repairId].rung !== "relay") {
    const attempts = item.attempts ?? [];
    const last = attempts[0];
    const backoff = DEBUG_LIMITS.repairBackoffMinutes;
    const wait = backoff[Math.min(attempts.length, backoff.length - 1)] ?? 0;
    return {
      owner: "supervisor",
      action: "repair",
      by: last ? after(last.endedAt, wait) : Date.parse(item.openedAt),
    };
  }

  if (item.question) return { owner: "person", action: "await_person" };

  // Rung 4 directly: only a person can do this.
  if (item.floor) return { owner: "person", action: "await_person", reason: "floor" };

  // Ask Relay authorizes one brief even when automatic reports are off.
  if (!state.relayEscalation && !item.relay?.handedAt)
    return { owner: "person", action: "await_person", reason: "relay_off" };
  const briefs = item.relay?.briefs ?? 0;
  const briefedAt = item.relay?.briefedAt;
  if (briefedAt && briefs > 0) {
    const deadline = after(briefedAt, DEBUG_LIMITS.relayMinutes);
    if (now < deadline) return { owner: "relay", action: "await_relay", by: deadline };
    if (!state.relayEscalation || briefs >= DEBUG_LIMITS.relayBriefs)
      return { owner: "person", action: "await_person", reason: "relay_budget" };
  }
  // Waiting to be briefed. If Relay stays unreachable, or has no turns left today, for a whole
  // Relay window, stop waiting: a case never sits with Relay while Relay cannot be told. A busy
  // Relay can still be told at its next free turn, so it keeps the case for the longer busy
  // window instead (#807); a brief is never queued behind its work (SEC-1.3.9).
  if (item.next?.action === "brief_relay") {
    const waited = now - Date.parse(item.next.by);
    if (waited >= DEBUG_LIMITS.relayMinutes * MINUTE_MS) {
      const busy = ctx.relayBusy === true && waited < DEBUG_LIMITS.relayBusyMinutes * MINUTE_MS;
      if (!ctx.relayReady && !busy)
        return { owner: "person", action: "await_person", reason: "relay_unavailable" };
      if (relayTurnsLeft(state, ctx.now) === 0)
        return { owner: "person", action: "await_person", reason: "relay_daily_budget" };
    }
  }
  return { owner: "relay", action: "brief_relay" };
}

/**
 * Gives every open case its owner and next step, and removes them from cases that ended. A step
 * that did not change keeps its time, so a due step stays due until the service performs it.
 */
export function superviseCases(
  state: DebugPersistedState,
  ctx: LadderContext,
): { state: DebugPersistedState; changed: boolean } {
  let changed = false;
  const nowIso = ctx.now.toISOString();
  const cases = state.cases.map((item) => {
    if (item.state !== "open") {
      if (!item.owner && !item.next) return item;
      changed = true;
      const { owner: _owner, next: _next, ...rest } = item;
      return rest;
    }
    const placed = place(item, state, ctx);
    const same = item.owner === placed.owner && item.next?.action === placed.action;
    const by =
      placed.by !== undefined
        ? iso(placed.by)
        : same && item.next
          ? item.next.by
          : placed.action === "await_person"
            ? iso(ctx.now.getTime() + DEBUG_LIMITS.personRecheckMinutes * MINUTE_MS)
            : nowIso;
    const question =
      !item.question &&
      placed.owner === "person" &&
      placed.reason &&
      placed.reason !== "relay_asked"
        ? {
            text: questionText(item, placed.reason),
            reason: placed.reason,
            askedAt: nowIso,
          }
        : undefined;
    if (same && item.next?.by === by && !question) return item;
    changed = true;
    const { question: previous, ...rest } = item;
    const current = placed.owner === "person" ? (question ?? previous) : undefined;
    return {
      ...rest,
      owner: placed.owner,
      next: { action: placed.action, by },
      ...(current ? { question: current } : {}),
      updatedAt: nowIso,
    };
  });
  if (!changed) return { state, changed: false };
  return { state: { ...state, revision: state.revision + 1, cases }, changed: true };
}

/** The steps whose time has come. Call after `superviseCases` with the same context. */
export function dueLadderSteps(
  state: DebugPersistedState,
  ctx: LadderContext,
  busy: ReadonlySet<string> = new Set(),
): LadderStep[] {
  const now = ctx.now.getTime();
  const steps: LadderStep[] = [];
  const briefs: string[] = [];
  for (const item of state.cases) {
    if (item.state !== "open" || !item.next || busy.has(item.id)) continue;
    if (Date.parse(item.next.by) > now) continue;
    if (item.next.action === "repair") {
      const repairId = debugRepairFor(item);
      if (repairId) steps.push({ kind: "repair", caseId: item.id, repairId });
    } else if (item.next.action === "brief_relay") {
      if (briefs.length < BRIEF_BATCH) briefs.push(item.id);
    } else if (item.next.action === "await_person") {
      steps.push({ kind: "recheck", caseId: item.id });
    }
  }
  if (briefs.length && ctx.relayReady && relayTurnsLeft(state, ctx.now) > 0)
    steps.push({ kind: "brief", caseIds: briefs });
  return steps;
}

/** When the ladder next needs attention, or null when no case is open. */
export function nextLadderWake(state: DebugPersistedState, now: Date): Date | null {
  let earliest: number | null = null;
  for (const item of state.cases) {
    if (item.state !== "open" || !item.next) continue;
    const by = Date.parse(item.next.by);
    if (earliest === null || by < earliest) earliest = by;
  }
  if (earliest === null) return null;
  // A step that is overdue is waiting on something (Relay busy, a repair queued): look again soon.
  return new Date(Math.max(earliest, now.getTime() + MINUTE_MS));
}

function update(
  state: DebugPersistedState,
  caseId: string,
  change: (item: DebugCase) => DebugCase,
): DebugPersistedState {
  const index = state.cases.findIndex((item) => item.id === caseId);
  const current = state.cases[index];
  if (current?.state !== "open") return state;
  const cases = [...state.cases];
  cases[index] = change(current);
  return { ...state, revision: state.revision + 1, cases };
}

/** Records that one Relay turn carrying these cases was delivered. */
export function recordRelayBrief(
  state: DebugPersistedState,
  caseIds: readonly string[],
  now: Date,
): DebugPersistedState {
  const at = now.toISOString();
  let next: DebugPersistedState = {
    ...state,
    relayBriefs: [at, ...state.relayBriefs].slice(0, DEBUG_LIMITS.relayDailyBriefs),
  };
  for (const caseId of caseIds) {
    next = update(next, caseId, (item) => ({
      ...item,
      owner: "relay",
      relay: {
        ...item.relay,
        briefs: Math.min(DEBUG_LIMITS.relayBriefs, (item.relay?.briefs ?? 0) + 1),
        briefedAt: at,
      },
      next: { action: "await_relay", by: iso(after(at, DEBUG_LIMITS.relayMinutes)) },
      updatedAt: at,
    }));
  }
  return next;
}

/** Relay hands a case to the person with its question (rung 4). */
export function askPerson(
  state: DebugPersistedState,
  caseId: string,
  text: string,
  now: Date,
): DebugPersistedState {
  const at = now.toISOString();
  const clipped = [...text.trim()].slice(0, DEBUG_LIMITS.questionChars).join("");
  return update(state, caseId, (item) => ({
    ...item,
    owner: "person",
    relay: { briefs: item.relay?.briefs ?? 0, ...item.relay, note: clipped },
    question: { text: clipped, reason: "relay_asked", askedAt: at },
    next: {
      action: "await_person",
      by: iso(now.getTime() + DEBUG_LIMITS.personRecheckMinutes * MINUTE_MS),
    },
    updatedAt: at,
  }));
}

/** A person hands an open case to Relay now: a fresh Relay budget, and no question. */
export function handToRelay(
  state: DebugPersistedState,
  caseId: string,
  now: Date,
): DebugPersistedState {
  const item = state.cases.find((entry) => entry.id === caseId);
  if (!item) throw new Error("Could not find that case. Refresh the Debugger.");
  if (item.state !== "open") throw new Error("This case is already resolved.");
  if (item.floor) throw new Error("Relay cannot do this step. Follow the next step shown.");
  const at = now.toISOString();
  return update(state, caseId, (current) => {
    const { question: _question, ...rest } = current;
    return {
      ...rest,
      owner: "relay",
      relay: {
        briefs: 0,
        handedAt: at,
        ...(current.relay?.note ? { note: current.relay.note } : {}),
      },
      next: { action: "brief_relay", by: at },
      updatedAt: at,
    };
  });
}

/** After a recheck that did not clear a person's case: look again one interval from now. */
export function deferPersonRecheck(
  state: DebugPersistedState,
  caseId: string,
  now: Date,
): DebugPersistedState {
  return update(state, caseId, (item) =>
    item.next?.action === "await_person"
      ? {
          ...item,
          next: {
            action: "await_person",
            by: iso(now.getTime() + DEBUG_LIMITS.personRecheckMinutes * MINUTE_MS),
          },
        }
      : item,
  );
}

/** Breaches of the two ladder invariants, as fixed messages. Empty when the ladder is sound. */
export function ladderViolations(state: DebugPersistedState): string[] {
  const found: string[] = [];
  for (const item of state.cases) {
    if (item.state !== "open") {
      if (item.owner || item.next) found.push(`${item.id}: ended case still has an owner`);
      continue;
    }
    if (!item.owner || !item.next) {
      found.push(`${item.id}: open case has no owner or next step`);
      continue;
    }
    if (item.owner !== "person") continue;
    const reason = item.question?.reason;
    if (!reason) found.push(`${item.id}: with a person without a question`);
    else if (reason === "floor" && !item.floor)
      found.push(`${item.id}: marked floor without being a floor item`);
    else if ((reason === "relay_asked" || reason === "relay_budget") && !item.relay?.briefs)
      found.push(`${item.id}: with a person before Relay was briefed`);
  }
  return found;
}

function symptomCode(symptom: DebugCase["symptoms"][number]): string {
  if (symptom.source === "health-check") return `${symptom.checkId}:${symptom.status}`;
  return symptom.code;
}

/** What Relay may see of one case: codes, counts and the summaries redacted reports show. */
export function incidentBrief(
  item: DebugCase,
  autonomy: Readonly<Record<DebugAutonomyDomain, boolean>> | null,
  now: Date,
): IncidentBrief {
  const availability = debugRepairAvailability(item, autonomy, now);
  const repairId = availability.repairId;
  return {
    id: item.id,
    title: item.title,
    subject: item.subject.kind,
    owner: item.owner ?? "supervisor",
    openedAt: item.openedAt,
    symptoms: item.symptoms.slice(0, 4).map((symptom) => ({
      source: symptom.source,
      code: symptomCode(symptom),
      summary: symptom.summary,
      observedAt: symptom.observedAt,
    })),
    attempts: (item.attempts ?? []).slice(0, 4).map((attempt) => ({
      repair: attempt.repairId,
      outcome: attempt.outcome,
      endedAt: attempt.endedAt,
    })),
    repair: repairId
      ? {
          id: repairId,
          label: DEBUG_REPAIRS[repairId].label,
          available: availability.available,
          ...(availability.available ? {} : { reason: availability.reason }),
        }
      : null,
    floor: item.floor === true,
    briefsLeft: Math.max(0, DEBUG_LIMITS.relayBriefs - (item.relay?.briefs ?? 0)),
    ...(item.howToFix ? { howToFix: item.howToFix } : {}),
    ...(item.link ? { link: item.link.label } : {}),
    ...(item.question ? { question: item.question.text } : {}),
    ...(item.subject.kind === "spec" &&
    item.link?.kind === "spec" &&
    item.subject.id === item.link.id
      ? { spec: { id: item.link.id, projectId: item.link.projectId } }
      : {}),
  };
}

/**
 * The automatic prompt that starts a Relay turn for cases Code60 could not repair. Fixed wording
 * around the briefs; the briefs themselves are data.
 */
export function formatRelayBrief(briefs: readonly IncidentBrief[]): string {
  return renderIncidentBrief(briefs);
}
