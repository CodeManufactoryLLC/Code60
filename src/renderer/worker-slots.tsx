import {
  StructuredListBody,
  StructuredListCell,
  StructuredListHead,
  StructuredListRow,
  StructuredListWrapper,
} from "@carbon/react";
import { useEffect, useState } from "react";
import {
  type ApplicationClient,
  WORKER_REFUSAL_MEMORY_MS,
  type WorkerRefusalReason,
  type WorkerSlotHolder,
  type WorkerSlotOwner,
  type WorkerSlotsSnapshot,
  type WorkerWaitReason,
} from "../bridge/index.js";
import { useTicker } from "./ticker.js";

const MINUTE = 60_000;

/** Owners in the order people think of them: Relay, then assistants, chats and batches. */
const KIND_ORDER: Record<WorkerSlotOwner["kind"], number> = {
  relay: 0,
  assistant: 1,
  project_chat: 2,
  batch: 3,
};

const KIND_LABELS: Record<WorkerSlotOwner["kind"], string> = {
  relay: "Relay",
  assistant: "Custom Assistant",
  project_chat: "Chat",
  batch: "Batch",
};

const STATUS_LABELS: Record<WorkerSlotHolder["status"], string> = {
  running: "Running",
  idle: "Idle",
  paused: "Paused",
  preparing: "Preparing",
  queued: "Queued",
};

/** Each wait reason code in plain words. */
const WAIT_REASON_TEXT: Record<WorkerWaitReason | "low_disk", string> = {
  batch_slots_full: "Waiting for a free batch slot",
  folder_stop_in_progress: "Waiting for a folder stop to finish",
  task_paused: "Its task is paused",
  preparing_baseline: "Capturing the base commit",
  checkpointing: "Saving a checkpoint",
  paused_by_user: "Paused by you",
  low_disk: "Scheduled jobs are held back: disk space is low",
};

const REFUSAL_TEXT: Record<WorkerRefusalReason, string> = {
  owner_slots_full: "all its slots were in use",
  host_stopping: "Code60 was stopping",
};

/** "Under 1 min", "4 min", "2 h 5 min". */
export function formatSpan(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / MINUTE);
  if (minutes < 1) return "Under 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

export interface WorkerSlotsView {
  owners: (WorkerSlotOwner & { refusal: string | null })[];
  total: number;
  scheduledJobs: string | null;
}

/**
 * What the section shows at `now`: owners in their conceptual order, then by name, each with its
 * last refusal while it is under ten minutes old. An owner left with no workers and no recent
 * refusal is dropped.
 */
export function workerSlotsView(snapshot: WorkerSlotsSnapshot, now: number): WorkerSlotsView {
  const owners = snapshot.owners
    .map((owner) => {
      const at = owner.lastRefusal ? Date.parse(owner.lastRefusal.at) : Number.NaN;
      const recent = owner.lastRefusal && now - at < WORKER_REFUSAL_MEMORY_MS;
      return {
        ...owner,
        refusal:
          recent && owner.lastRefusal
            ? `Refused ${formatSpan(now - at).toLowerCase()} ago: ${REFUSAL_TEXT[owner.lastRefusal.reason]}`
            : null,
      };
    })
    .filter((owner) => owner.holders.length > 0 || owner.refusal !== null)
    .sort(
      (a, b) =>
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        (a.name ?? "").localeCompare(b.name ?? "") ||
        (a.project ?? "").localeCompare(b.project ?? ""),
    );
  return {
    owners,
    total: snapshot.totalLiveWorkers,
    scheduledJobs: snapshot.scheduledJobs.waiting
      ? WAIT_REASON_TEXT[snapshot.scheduledJobs.waiting]
      : null,
  };
}

function heldFor(holder: WorkerSlotHolder, now: number): string {
  if (!holder.holdsSlot || !holder.heldSince) return "";
  const since = Date.parse(holder.heldSince);
  return Number.isFinite(since) ? formatSpan(now - since) : "";
}

/** The Worker slots section at the top of Sessions, drawn from one snapshot. */
export function WorkerSlotsSection({
  snapshot,
  now,
}: {
  snapshot: WorkerSlotsSnapshot | null;
  now: number;
}) {
  if (!snapshot) return null;
  // The local clock ticks slowly, so a fresh read is never measured against an older time.
  const at = Date.parse(snapshot.at);
  const clock = Number.isFinite(at) ? Math.max(now, at) : now;
  const view = workerSlotsView(snapshot, clock);
  return (
    <section
      className="worker-slots"
      aria-labelledby="worker-slots-title"
      // A scrollable worker list needs keyboard access to every row.
      tabIndex={view.owners.length ? 0 : undefined}
    >
      <div className="worker-slots-heading">
        <h2 id="worker-slots-title" className="worker-slots-title">
          Worker slots
        </h2>
        {view.owners.length ? (
          <span className="worker-slots-total">Total live workers: {view.total}</span>
        ) : (
          <span className="worker-slots-quiet">No worker holds a slot.</span>
        )}
        {view.scheduledJobs && <span className="worker-slots-quiet">{view.scheduledJobs}.</span>}
      </div>
      {view.owners.length > 0 && (
        <StructuredListWrapper
          isCondensed
          isFlush
          aria-label="Worker slots by owner"
          className="worker-slots-list"
        >
          <StructuredListHead>
            <StructuredListRow head>
              <StructuredListCell head>Owner</StructuredListCell>
              <StructuredListCell head>Kind</StructuredListCell>
              <StructuredListCell head>Project</StructuredListCell>
              <StructuredListCell head>Slots</StructuredListCell>
              <StructuredListCell head>Worker</StructuredListCell>
              <StructuredListCell head>Provider</StructuredListCell>
              <StructuredListCell head>Status</StructuredListCell>
              <StructuredListCell head>Held for</StructuredListCell>
            </StructuredListRow>
          </StructuredListHead>
          <StructuredListBody>
            {view.owners.flatMap((owner, ownerIndex) => {
              const rows: (WorkerSlotHolder | null)[] = owner.holders.length
                ? owner.holders
                : [null];
              return rows.map((holder, index) => (
                <StructuredListRow
                  // Holders have no stable id; position within the owner is what is shown.
                  // biome-ignore lint/suspicious/noArrayIndexKey: see above
                  key={`${ownerIndex}:${index}`}
                  {...(index === 0 ? { className: "worker-slots-owner" } : {})}
                >
                  <StructuredListCell>
                    {index === 0 ? (owner.name ?? KIND_LABELS[owner.kind]) : ""}
                  </StructuredListCell>
                  <StructuredListCell>
                    {index === 0 ? KIND_LABELS[owner.kind] : ""}
                  </StructuredListCell>
                  <StructuredListCell>
                    {index === 0 ? (owner.project ?? "") : ""}
                  </StructuredListCell>
                  <StructuredListCell>
                    {index === 0 && (
                      <span className="worker-slots-stack">
                        <span>
                          {owner.used} / {owner.limit}
                        </span>
                        {owner.refusal && (
                          <span className="worker-slots-detail">{owner.refusal}</span>
                        )}
                      </span>
                    )}
                  </StructuredListCell>
                  <StructuredListCell>
                    {holder ? (holder.name ?? "Unnamed") : ""}
                  </StructuredListCell>
                  <StructuredListCell>{holder?.provider ?? ""}</StructuredListCell>
                  <StructuredListCell>
                    {holder && (
                      <span className="worker-slots-stack">
                        <span>{STATUS_LABELS[holder.status]}</span>
                        {holder.waiting && (
                          <span className="worker-slots-detail">
                            {WAIT_REASON_TEXT[holder.waiting]}
                          </span>
                        )}
                      </span>
                    )}
                  </StructuredListCell>
                  <StructuredListCell>{holder ? heldFor(holder, clock) : ""}</StructuredListCell>
                </StructuredListRow>
              ));
            })}
          </StructuredListBody>
        </StructuredListWrapper>
      )}
    </section>
  );
}

/**
 * Reads the snapshot again each time the app's pushed snapshot moves to a new revision while the
 * page shows, so the section follows the same live updates as the Sessions table, with no timer
 * of its own. A read that fails keeps the last one on show.
 */
export function readWorkerSlotsOnRevision(
  read: NonNullable<ApplicationClient["workerSlots"]>,
  setSnapshot: (snapshot: WorkerSlotsSnapshot) => void,
): { revision(): void; stop(): void } {
  let live = true;
  let pending = false;
  let again = false;
  const refresh = async () => {
    if (pending) {
      again = true;
      return;
    }
    pending = true;
    const sample = await read().then(
      (value) => value,
      () => undefined,
    );
    pending = false;
    if (!live) return;
    if (sample) setSnapshot(sample);
    if (again) {
      again = false;
      void refresh();
    }
  };
  return {
    revision: () => void refresh(),
    stop: () => {
      live = false;
    },
  };
}

export function LiveWorkerSlots({
  read,
  revision,
  visible,
}: {
  read: ApplicationClient["workerSlots"];
  revision: number | undefined;
  visible: boolean;
}) {
  const [snapshot, setSnapshot] = useState<WorkerSlotsSnapshot | null>(null);
  const [reader, setReader] = useState<ReturnType<typeof readWorkerSlotsOnRevision>>();
  useEffect(() => {
    if (!read) return;
    const next = readWorkerSlotsOnRevision(read, setSnapshot);
    setReader(next);
    return () => {
      next.stop();
    };
  }, [read]);
  useEffect(() => {
    if (visible && revision !== undefined) reader?.revision();
  }, [reader, revision, visible]);
  // Held-for times and the ten-minute refusal window move with the clock, not with reads.
  const now = useTicker(visible, 30_000);
  return <WorkerSlotsSection snapshot={snapshot} now={now} />;
}
