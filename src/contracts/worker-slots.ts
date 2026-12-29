/**
 * Worker slots: how Code60 throttles workers, as one read-only view (issue #923).
 *
 * There is no machine-wide pool. Each owner that can dispatch workers has its own limit: Relay and
 * each Custom Assistant (`ExecutionHost.dispatch`), each project chat
 * (`ConversationCoordinator.assertCapacity`), and each batch the person starts directly (its
 * `parallel`, or `maxParallel` without it). The view reads the same counts those checks read; it
 * never counts workers another way and grants nothing.
 *
 * This file must not construct Zod schemas; `index.ts` enables jitless mode before it builds them.
 */

/**
 * Why an accepted worker or dispatch is not running, in the order the first one that applies is
 * shown. Exactly one reason is given for each waiting item.
 */
export const WORKER_WAIT_REASONS = [
  /** A direct batch's run waits for one of the batch's own slots. */
  "batch_slots_full",
  /** A folder stop is in progress; preparation resumes once it ends. */
  "folder_stop_in_progress",
  /** Workers of this task and folder were paused; a new human request continues them. */
  "task_paused",
  /** Code60 is capturing the base commit for the worker's worktree. */
  "preparing_baseline",
  /** Code60 is saving a checkpoint of the folder before the worker starts. */
  "checkpointing",
  /** The person paused this worker; it never starts again on its own. */
  "paused_by_user",
] as const;
export type WorkerWaitReason = (typeof WORKER_WAIT_REASONS)[number];

/** Why Heartbeat holds scheduled jobs back. */
export type ScheduledJobWaitReason = "low_disk";

/**
 * Only two dispatch refusals are tracked. A project chat, Relay or assistant at its worker
 * limit records owner_slots_full. Relay and assistants also record host_stopping when their
 * execution host is stopping or closing. Direct batches queue surplus runs instead.
 */
export const WORKER_REFUSAL_REASONS = ["owner_slots_full", "host_stopping"] as const;
export type WorkerRefusalReason = (typeof WORKER_REFUSAL_REASONS)[number];

/** The latest tracked refusal per owner expires at ten minutes, even if no worker is left. */
export const WORKER_REFUSAL_MEMORY_MS = 10 * 60_000;

/** The one reason to show when several apply: the first in `WORKER_WAIT_REASONS`. */
export function firstWaitReason(applies: Iterable<WorkerWaitReason>): WorkerWaitReason | null {
  const set = new Set(applies);
  return WORKER_WAIT_REASONS.find((reason) => set.has(reason)) ?? null;
}

export type WorkerSlotOwnerKind = "relay" | "assistant" | "project_chat" | "batch";
export type WorkerSlotStatus = "running" | "idle" | "paused" | "preparing" | "queued";

/** A live or paused run's status as the view shows it. */
export function workerSlotStatus(status: string): WorkerSlotStatus {
  if (status === "paused" || status === "idle") return status;
  return status === "queued" ? "preparing" : "running";
}

export interface WorkerSlotHolder {
  /**
   * The worker's handle name, or the role label its owner gave it; null before it has either.
   * Outside the caller's scope only the handle is shown, even for the public Relay name.
   */
  name: string | null;
  /** Only catalog IDs are public. A custom ID is null outside the owner's scope. */
  provider: string | null;
  status: WorkerSlotStatus;
  /** Reservations hold slots. Queued runs do not. Only direct batches keep slots on pause. */
  holdsSlot: boolean;
  /** When its dispatch was accepted; null when Code60 did not record it. */
  heldSince: string | null;
  /** Why it is not running; null when it runs or is starting with nothing to wait for. */
  waiting: WorkerWaitReason | null;
}

export interface WorkerSlotOwner {
  kind: WorkerSlotOwnerKind;
  /** "Relay", the assistant's or side chat's name, or the chat title; null when hidden. */
  name: string | null;
  /** Campaign title for a visible assistant or side chat. Always null for project chats, including Work Owners. */
  campaign: string | null;
  /** The project's folder name (never its path); null for Relay and assistants. */
  project: string | null;
  /** Live workers plus dispatches still being prepared, as the owner's check counts them. */
  used: number;
  limit: number;
  holders: WorkerSlotHolder[];
  lastRefusal: { at: string; reason: WorkerRefusalReason } | null;
}

export interface WorkerSlotsSnapshot {
  at: string;
  /** Workers that have started and still hold a slot, including direct batches on pause. */
  totalLiveWorkers: number;
  owners: WorkerSlotOwner[];
  /** Scheduled jobs held back as a whole, with the one reason. */
  scheduledJobs: { waiting: ScheduledJobWaitReason | null };
  note: string;
}

export const WORKER_SLOTS_NOTE =
  "Each owner has its own limit. totalLiveWorkers counts workers that have started and still hold a slot. It is not a machine-wide limit. Idle workers keep their slots. On pause, only direct batch workers keep theirs. Only direct batches queue excess runs. Other owners refuse excess dispatches.";
