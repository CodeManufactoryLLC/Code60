import {
  buildOwnerReview,
  isReviewRoundDecision,
  parseOwner,
  type SavedEscalation,
  type WorkflowRecord,
  type WorkflowSnapshot,
} from "../bridge/index.js";
/** "Stage 2, Lane A" for a task of a plan with stages; empty for other plans. */
export const workflowTaskPlace = (
  task: { stage?: number | undefined; lane?: string | undefined } | undefined,
): string =>
  task?.stage === undefined ? "" : `Stage ${task.stage}${task.lane ? `, ${task.lane}` : ""}`;

/** True while a task is being worked on or waits for an answer. */
export const workflowTaskIsCurrent = (state: string | undefined): boolean =>
  ["implementing", "verifying", "repairing", "needs_input", "pausing", "paused"].includes(
    state ?? "",
  );

const ENDED_STATUSES: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"]);

/**
 * Whether a workflow waits for an answer from the conversation that owns it. False while it has
 * no snapshot, is stopping or has ended.
 */
export function workflowWaitsForAnswer(
  record: Pick<WorkflowRecord, "snapshot" | "stopPending">,
): boolean {
  const snapshot = record.snapshot;
  if (!snapshot || record.stopPending || ENDED_STATUSES.has(snapshot.status)) return false;
  return snapshot.status === "needs_input" || !!snapshot.decisions?.length || !!snapshot.decision;
}

/** What a Factory build that waits for an answer waits on, while its holder is not known. */
export const WAITING_ON_WORK_OWNER = "Waiting on its Work Owner";

/** Names the views know and an owner address does not carry. */
export interface WaitingNames {
  /** A Custom Assistant's name by its id; absent, it is named by what it is. */
  assistantName?: ((id: string) => string | undefined) | undefined;
}

/** A local time of day as "14:20"; empty for a time that cannot be read. */
function clockText(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

/**
 * Who holds a waiting item and when it moves on (REQ-4.7), in one line: "Waiting on the Work
 * Owner, Relay next at 14:20", "Waiting on Relay, you next at 14:50" or "Waiting on you". Relay
 * comes after a spec's Work Owner and the person after anyone else, as the chain orders them.
 */
export function holderWaitingText(
  held: Pick<SavedEscalation, "holder" | "movesAt">,
  names: WaitingNames = {},
): string {
  if (held.holder === null) return "Waiting on you";
  let owner: ReturnType<typeof parseOwner>;
  try {
    owner = parseOwner(held.holder);
  } catch {
    return "Waiting for an answer";
  }
  const who =
    owner.kind === "spec"
      ? "the Work Owner"
      : owner.kind === "relay"
        ? "Relay"
        : owner.kind === "assistant"
          ? (names.assistantName?.(owner.id) ?? "its Custom Assistant")
          : "the chat that started it";
  const at = held.movesAt ? clockText(held.movesAt) : "";
  return at
    ? `Waiting on ${who}, ${owner.kind === "spec" ? "Relay" : "you"} next at ${at}`
    : `Waiting on ${who}`;
}

/**
 * What a waiting workflow waits on, in one line: who holds its question now and when it moves on.
 * With several questions, one at the person comes first, then the one that moves on soonest.
 * Until a holder is saved it names the workflow's owner, or for an older record what started it.
 * Factory workers and verifiers consult the Work Owner first.
 */
export function workflowWaitingText(
  record: Pick<WorkflowRecord, "origin" | "owner" | "escalations" | "snapshot">,
  names: WaitingNames = {},
): string {
  if (record.snapshot?.budget?.extensionId) return "Waiting for you to extend the budget or stop";
  if (record.snapshot?.decisions?.some(isReviewRoundDecision))
    return "Waiting for you to continue reviews or stop the build";
  const reviews =
    record.snapshot?.decisions?.map((d) => buildOwnerReview(record.snapshot, d)) ?? [];
  if (reviews.some((r) => r?.status === "person"))
    return "Reply to the Work Owner in the capability chat";
  if (reviews.some((r) => r?.status === "unavailable")) return "Work Owner unavailable";
  if (reviews.some((r) => r?.status === "reviewing"))
    return "The Work Owner is resolving a build question";
  if (record.snapshot?.budget) return "Waiting for your input";
  const held = record.escalations ?? [];
  const first =
    held.find((entry) => entry.holder === null) ??
    [...held].sort((a, b) => (a.movesAt ?? "").localeCompare(b.movesAt ?? ""))[0];
  if (first) return holderWaitingText(first, names);
  if (record.origin?.kind === "factory") return WAITING_ON_WORK_OWNER;
  if (record.owner) return holderWaitingText({ holder: record.owner, movesAt: null }, names);
  if (record.origin?.kind === "chat") return "Waiting on the chat that started it";
  return "Waiting for an answer";
}

/**
 * The run's limits as rows for the player's details: what is used of what is allowed, and how
 * much of that a person allowed after the plan's own limit was reached.
 */
export function workflowLimitRows(
  snapshot: Pick<WorkflowSnapshot, "limits" | "budget"> | undefined,
  tasks: readonly { name: string }[],
): { label: string; value: string }[] {
  return (snapshot?.limits ?? []).map((limit) => {
    const units = (value: number) =>
      limit.kind === "time"
        ? `${value} minute${value === 1 ? "" : "s"}`
        : `${value} ${value === 1 ? "retry" : "retries"}`;
    const task = limit.taskIndex === undefined ? "" : (tasks[limit.taskIndex]?.name ?? "");
    return {
      label:
        limit.kind === "time"
          ? snapshot?.budget
            ? "Agent time"
            : "Running time"
          : task
            ? `Retries: ${task}`
            : "Retries",
      value: `${limit.used} of ${units(limit.allowed)}${limit.added > 0 ? ` (${units(limit.added)} added)` : ""}`,
    };
  });
}

/**
 * What was done with the run's finished work, as rows for the player's details: one per step
 * after the build (push and pull request, review, repair, merge), with its latest note.
 */
export function workflowDeliveryRows(
  snapshot: Pick<WorkflowSnapshot, "delivery"> | undefined,
): { label: string; value: string }[] {
  return (snapshot?.delivery ?? []).map((step, index) => ({
    label: `After the build ${index + 1}: ${step.stage}`,
    value: step.note,
  }));
}
