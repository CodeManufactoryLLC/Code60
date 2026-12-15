import {
  type ActivitySnapshot,
  type ActivityState,
  DEFAULT_PROMPT_TEMPLATES,
  type DesktopRun,
  renderPrompt,
} from "../bridge/index.js";
import type { RunEvent, RunStatus, RunView } from "../core/index.js";
import { statusSpec } from "./session-presentation.js";

/** An exited owner is normal for saved history, not an actionable chat failure. */
export function chatFailureReason(status: RunStatus | undefined, reason: string | undefined) {
  return status === "interrupted" && /^the owning process \(PID \d+\) is gone$/.test(reason ?? "")
    ? undefined
    : reason;
}

export function sessionStatus(run: Pick<RunView, "status" | "turns" | "stopping" | "pending">) {
  if (run.stopping) return { ...statusSpec.cancelled, label: "Stopping" };
  if (run.pending.length > 0 || run.status === "waiting")
    return { ...statusSpec.waiting, label: "Approval needed" };
  if (run.status === "running" && run.turns === 0)
    return { ...statusSpec.queued, label: "Connecting" };
  if (run.status === "idle") return { ...statusSpec.idle, label: "Awaiting input" };
  return statusSpec[run.status];
}

export function delegatedActivity(ids: readonly string[], runs: readonly DesktopRun[]): string {
  const active = runs.flatMap(({ record, view }) =>
    ids.includes(record.id) &&
    view &&
    (view.stopping || ["queued", "running", "waiting"].includes(view.status))
      ? [view]
      : [],
  );
  if (!active.length) return "";
  const label = active.some((run) => run.pending.length || run.status === "waiting")
    ? "Waiting for approval"
    : active.every((run) => run.stopping)
      ? "Stopping"
      : active.every((run) => run.status === "queued" || run.turns === 0)
        ? "Connecting"
        : "Working";
  return `${active.length} subagent${active.length === 1 ? "" : "s"}: ${label.toLowerCase()}`;
}

export function durationText(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours
    ? `${hours}h ${minutes}m ${seconds % 60}s`
    : minutes
      ? `${minutes}m ${seconds % 60}s`
      : `${seconds}s`;
}

export function messageAgeText(at: number, now: number): string {
  if (!Number.isFinite(at) || !Number.isFinite(now)) return "Time unavailable";
  const seconds = Math.floor(Math.max(0, now - at) / 1000);
  if (seconds >= 86400) return `${Math.floor(seconds / 86400)}d ago`;
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ago`;
  return `${seconds}s ago`;
}

/** A resumed detail read can contain replies that arrived while the view was hidden. */
export function isLiveMessage(at: string | undefined, visibleSince: number) {
  return at !== undefined && Date.parse(at) >= visibleSince;
}

export function newestMessage(events: readonly RunEvent[]): number | null | undefined {
  let newest: number | undefined;
  let invalid = false;
  for (const event of events) {
    if (event.type !== "message" || !event.text.length) continue;
    const at = Date.parse(event.at);
    if (!Number.isFinite(at)) invalid = true;
    else newest = Math.max(newest ?? -Infinity, at);
  }
  return invalid ? null : newest;
}

/**
 * Newest agent text across a project's runs. Pages that do not show transcripts do not read
 * them, so a run whose saved transcript is not loaded counts its end time instead: a finished
 * run ends just after its last reply.
 */
export function newestProjectMessage(
  runs: readonly { record: { id: string; endedAt?: string | undefined } }[],
  events: Readonly<Record<string, readonly RunEvent[]>>,
): number | null | undefined {
  let newest: number | undefined;
  for (const { record } of runs) {
    const loaded = events[record.id];
    const at = loaded
      ? newestMessage(loaded)
      : record.endedAt === undefined
        ? undefined
        : Date.parse(record.endedAt);
    if (at === null || (at !== undefined && !Number.isFinite(at))) return null;
    if (at !== undefined) newest = Math.max(newest ?? -Infinity, at);
  }
  return newest;
}

export interface TurnTiming {
  key: string;
  turn: number;
  start: number;
  end?: number;
  outcome?: string;
  active: boolean;
}
/** Each prompt starts its own group. Missing crash completion never runs a timer forever. */
export function turnTimings(
  events: readonly RunEvent[],
  status: RunStatus,
): Map<string, TurnTiming> {
  const groups = new Map<string, TurnTiming>();
  let current: TurnTiming | undefined;
  for (const [index, event] of events.entries()) {
    if (event.type === "prompt") {
      current = {
        key: String(index),
        turn: event.turn,
        start: Date.parse(event.at),
        active: false,
      };
      groups.set(current.key, current);
    } else if (current && event.type === "turnEnd" && event.turn === current.turn) {
      current.end = Date.parse(event.completedAt ?? event.at);
      current.outcome =
        event.outcome ??
        (event.stopReason === "end_turn"
          ? "finished"
          : event.stopReason === "cancelled"
            ? "cancelled"
            : "failed");
    } else if (
      current &&
      event.type === "status" &&
      event.status === "idle" &&
      event.reason === `turn ${current.turn} ended: cancelled (turn timed out)`
    ) {
      current.outcome = "timed_out";
    } else if (
      current &&
      event.type === "status" &&
      event.status === "timed_out" &&
      current.outcome === "cancelled"
    ) {
      // Legacy headless timeouts recorded only "cancelled" on turnEnd.
      current.outcome = "timed_out";
    } else if (
      current &&
      event.type === "status" &&
      !["queued", "running", "waiting", "idle"].includes(event.status) &&
      current.end === undefined
    ) {
      current.outcome = event.status;
      // Old terminal records include process cleanup, not an exact turn completion.
      if (event.turn === current.turn && event.completedAt)
        current.end = Date.parse(event.completedAt);
    }
  }
  if (
    current &&
    current.end === undefined &&
    !current.outcome &&
    ["running", "waiting"].includes(status)
  )
    current.active = true;
  return groups;
}

export function timingText(timing: TurnTiming, now: number): string {
  const end = timing.active ? now : timing.end;
  const outcome = timing.outcome
    ? ` (${timing.outcome === "limited" ? statusSpec.limited.label : timing.outcome.replaceAll("_", " ")})`
    : "";
  if (
    !Number.isFinite(timing.start) ||
    end === undefined ||
    !Number.isFinite(end) ||
    end < timing.start
  )
    return `Timing unavailable${timing.active ? "" : " / incomplete"}${outcome}`;
  return `${timing.active ? "Working" : "Worked"} for ${durationText(end - timing.start)}${outcome}`;
}

/** Limit names as the core writes them; the renderer does not import core runtime code. */
const LIMIT_NAMES = {
  max_tokens: "output token limit",
  max_turn_requests: "turn request limit",
} as const;
type LimitStopReason = keyof typeof LIMIT_NAMES;

export interface LimitStop {
  turn: number;
  stopReason: LimitStopReason;
  /** Readable limit name, such as "output token limit". */
  limit: string;
}

/**
 * The limit stop the chat should offer to continue: the last `turnEnd` stopped at a limit and
 * no prompt has started a later turn. Legacy records (no `outcome`, or `failed` for
 * `max_tokens`) never match, so they read as they always have.
 */
export function limitStop(events: readonly RunEvent[]): LimitStop | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event?.type === "prompt") return undefined;
    if (event?.type !== "turnEnd") continue;
    if (event.outcome !== "limited" || !(event.stopReason in LIMIT_NAMES)) return undefined;
    const stopReason = event.stopReason as LimitStopReason;
    return { turn: event.turn, stopReason, limit: LIMIT_NAMES[stopReason] };
  }
  return undefined;
}

export function limitNoticeText(stop: LimitStop): string {
  return `Turn ${stop.turn} stopped at the ${stop.limit}. The session is still open.`;
}

/** The prompt Continue sends: the user's `task.continue-after-limit` template, else the default. */
export function continueAfterLimitText(
  stop: LimitStop,
  template: string = DEFAULT_PROMPT_TEMPLATES["task.continue-after-limit"],
): string {
  return renderPrompt("task.continue-after-limit", template, { limit: stop.limit });
}

function activityLabel(state: ActivityState): string {
  if (state === "waiting_for_workers") return "Monitoring subagents";
  const words = state.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The one live status a chat shows, as the last transcript row. */
export interface LiveStatus {
  state: ActivityState;
  label: string;
  /** Work is in progress: show the spinner and elapsed time. */
  active: boolean;
  /** Attribution and counts for the accessible description. */
  detail: string;
}

const hostActions: Record<string, [ActivityState, string]> = {
  cancel: ["stopping", "Stopping"],
  stop: ["stopping", "Stopping"],
  "switch-provider": ["connecting", "Switching provider"],
  restart: ["connecting", "Connecting"],
  send: ["sending", "Sending"],
  continue: ["connecting", "Resuming session"],
  reply: ["sending", "Sending"],
};
const settled = new Set<ActivityState>([
  "idle",
  "finished",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);

/**
 * Local requests outrank the snapshot, the snapshot outranks run status. Settled
 * states return null: outcomes belong to turn timing and notices, not a live row.
 */
export function liveStatus({
  run,
  activity,
  pending,
  latest,
  delegated = "",
}: {
  run: Pick<RunView, "status" | "turns" | "stopping"> | null | undefined;
  activity?: ActivitySnapshot | undefined;
  pending?: string | null | undefined;
  latest?: RunEvent["type"] | undefined;
  delegated?: string;
}): LiveStatus | null {
  const attribute = (source: string, name: string, extra: (string | null)[] = []) =>
    [`${source} activity: ${name}`, ...extra, delegated || null].filter(Boolean).join(", ");
  const host = (state: ActivityState, label: string): LiveStatus => ({
    state,
    label,
    active: true,
    detail: attribute("Host", label),
  });
  if (run?.stopping) return host("stopping", "Stopping");
  const action = pending ? hostActions[pending] : undefined;
  if (action) return host(...action);
  if (run?.status === "queued" || (run?.status === "running" && run.turns === 0))
    return host("connecting", "Connecting");
  if (activity && !settled.has(activity.state) && activity.state !== "connecting") {
    const label = activityLabel(activity.state);
    return {
      state: activity.state,
      label,
      active:
        activity.active ||
        activity.state === "waiting_for_workers" ||
        activity.state === "waiting_for_approval",
      detail: attribute(
        activity.source === "declared"
          ? "Agent-reported"
          : activity.source === "observed"
            ? "Observed"
            : "Host",
        label,
        [
          activity.declaration ? `Agent-reported purpose: ${activity.declaration.label}` : null,
          activity.otherOperations
            ? `${activity.otherOperations} other operation${activity.otherOperations === 1 ? "" : "s"}`
            : null,
        ],
      ),
    };
  }
  if (run?.status === "waiting") return host("waiting_for_approval", "Waiting for approval");
  if (run?.status === "running")
    return latest === "message"
      ? host("responding", "Responding")
      : latest === "toolCall" || latest === "scriptCall" || latest === "permission"
        ? host("working", "Working")
        : host("working", "Thinking");
  return null;
}

/** The newest event that says what the agent is doing, ignoring bookkeeping records. */
export function latestActivityEvent(events: readonly RunEvent[]): RunEvent["type"] | undefined {
  return events.findLast(
    (event) => !["status", "turnEnd", "acp", "sessionState"].includes(event.type),
  )?.type;
}
