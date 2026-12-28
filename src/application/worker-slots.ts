import {
  firstWaitReason,
  WORKER_SLOTS_NOTE,
  type WorkerRefusalReason,
  type WorkerSlotHolder,
  type WorkerSlotOwner,
  type WorkerSlotsSnapshot,
  type WorkerWaitReason,
  workerSlotStatus,
} from "../bridge/index.js";
import { ACTIVE_STATUSES, type RunView } from "../core/index.js";
import type { KnowledgeCaller } from "./knowledge.js";

/** One owner as gathered from scheduler state, before it is shaped for a caller. */
export interface GatheredSlotOwner {
  kind: WorkerSlotOwner["kind"];
  name: string;
  campaign: string | null;
  /** The project's id and folder name; null for Relay and Custom Assistants. */
  project: { id: string; name: string } | null;
  /** The Relay conversation that owns the slots; null for project owners. */
  conversationId: string | null;
  used: number;
  limit: number;
  holders: WorkerSlotHolder[];
  lastRefusal: { at: number; reason: WorkerRefusalReason } | null;
}

/**
 * A direct batch's runs as slot holders. The batch's admission keeps a started run's place until
 * it ends (a paused run keeps it too) and queues the rest, so a queued run waits for one of the
 * batch's own slots once they are all taken.
 */
export function batchSlots(
  runs: readonly RunView[],
  limit: number,
  startedAt: number | undefined,
  handle: (id: string) => string | undefined,
): { used: number; holders: WorkerSlotHolder[] } {
  const live = runs.filter((run) => ACTIVE_STATUSES.has(run.status) || run.status === "paused");
  const used = live.filter((run) => run.status !== "queued").length;
  const heldSince = startedAt === undefined ? null : new Date(startedAt).toISOString();
  return {
    used,
    holders: live.map((run): WorkerSlotHolder => {
      const queued = run.status === "queued";
      const applies: WorkerWaitReason[] = [];
      if (queued && used >= limit) applies.push("batch_slots_full");
      if (run.status === "paused") applies.push("paused_by_user");
      return {
        name: handle(run.id) ?? null,
        provider: run.agent,
        status: queued ? "queued" : workerSlotStatus(run.status),
        holdsSlot: !queued,
        heldSince: queued ? null : heldSince,
        waiting: firstWaitReason(applies),
      };
    }),
  };
}

/**
 * The worker slots view for one caller. Relay sees every owner by name. Any other caller sees
 * every owner's counts and holders, but names only for owners in projects it can already see
 * (`visibleProjects`) and for itself; other Relay-side owners show without a name.
 */
export function workerSlotsFor(
  caller: KnowledgeCaller,
  owners: readonly GatheredSlotOwner[],
  visibleProjects: ReadonlySet<string>,
  totals: { liveWorkers: number; lowDisk: boolean },
  now: number,
): WorkerSlotsSnapshot {
  const relay = caller.kind === "relay" && caller.assistant === undefined;
  const named = (owner: GatheredSlotOwner) =>
    relay ||
    owner.kind === "relay" ||
    (owner.project !== null && visibleProjects.has(owner.project.id)) ||
    (caller.kind === "relay" && owner.conversationId === caller.conversationId);
  return {
    at: new Date(now).toISOString(),
    totalLiveWorkers: totals.liveWorkers,
    owners: owners
      .filter((owner) => owner.holders.length > 0 || owner.lastRefusal !== null)
      .map((owner): WorkerSlotOwner => {
        const shown = named(owner);
        return {
          kind: owner.kind,
          name: shown ? owner.name : null,
          campaign: shown ? owner.campaign : null,
          project: owner.project && shown ? owner.project.name : null,
          used: owner.used,
          limit: owner.limit,
          holders: owner.holders,
          lastRefusal: owner.lastRefusal
            ? { at: new Date(owner.lastRefusal.at).toISOString(), reason: owner.lastRefusal.reason }
            : null,
        };
      }),
    scheduledJobs: { waiting: totals.lowDisk ? "low_disk" : null },
    note: WORKER_SLOTS_NOTE,
  };
}
