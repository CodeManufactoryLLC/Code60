import { Tag } from "@carbon/react";
import type { WorkflowRecord } from "../bridge/index.js";
import { ErrorNotice } from "./error-notice.js";

export type WorkflowStageStatus =
  | "accepted"
  | "active"
  | "paused"
  | "failed"
  | "cancelled"
  | "pending";

export interface WorkflowStageSegment {
  index: number;
  name: string;
  status: WorkflowStageStatus;
}

const IN_PROGRESS_SNAPSHOT_STATUSES = new Set(["running", "pausing", "paused", "needs_input"]);
const TERMINAL_SNAPSHOT_STATUSES = new Set(["completed", "failed", "cancelled"]);

export function isWorkflowInProgress(record: WorkflowRecord): boolean {
  if (record.stopPending) return true;
  const snapshotStatus = record.snapshot?.status;
  if (snapshotStatus) {
    if (IN_PROGRESS_SNAPSHOT_STATUSES.has(snapshotStatus)) return true;
    if (TERMINAL_SNAPSHOT_STATUSES.has(snapshotStatus)) return false;
  }
  return record.state !== "preparation_failed";
}

function recordTimestampMs(record: WorkflowRecord): number {
  const created = Date.parse(record.createdAt);
  if (Number.isFinite(created)) return created;
  const updated = record.updatedAt ? Date.parse(record.updatedAt) : Number.NaN;
  return Number.isFinite(updated) ? updated : 0;
}

export function partitionMissionControlWorkflows(entries: readonly WorkflowRecord[]): {
  inProgress: WorkflowRecord[];
  history: WorkflowRecord[];
} {
  const inProgress: WorkflowRecord[] = [];
  const history: WorkflowRecord[] = [];
  for (const entry of entries) {
    if (isWorkflowInProgress(entry)) inProgress.push(entry);
    else history.push(entry);
  }
  const byNewest = (a: WorkflowRecord, b: WorkflowRecord) =>
    recordTimestampMs(b) - recordTimestampMs(a);
  inProgress.sort(byNewest);
  history.sort(byNewest);
  return { inProgress, history };
}

function mapSnapshotTaskState(
  state: NonNullable<WorkflowRecord["snapshot"]>["tasks"][number]["state"],
): WorkflowStageStatus {
  switch (state) {
    case "accepted":
      return "accepted";
    case "implementing":
    case "verifying":
    case "repairing":
    case "pausing":
      return "active";
    case "paused":
    case "needs_input":
      return "paused";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "pending";
  }
}

/** A workflow's tasks, each with its state: from its snapshot once it runs, else its definition. */
export function workflowStages(record: WorkflowRecord): WorkflowStageSegment[] {
  const snapshotTasks = record.snapshot?.tasks;
  if (snapshotTasks && snapshotTasks.length > 0) {
    return snapshotTasks.map((task) => ({
      index: task.index,
      name: task.name,
      status: mapSnapshotTaskState(task.state),
    }));
  }

  const definedTasks = record.definition.tasks;
  return definedTasks.map((task, index) => {
    let status: WorkflowStageStatus = "pending";
    if (index === 0) {
      if (record.state === "preparation_failed") status = "failed";
      else if (record.state === "uncertain") status = "paused";
      else if (record.state === "preparing" || record.state === "starting") status = "active";
    }
    return { index, name: task.name, status };
  });
}

const STAGE_STATUS_LABELS: Record<WorkflowStageStatus, string> = {
  accepted: "Completed",
  active: "In progress",
  paused: "Paused",
  failed: "Failed",
  cancelled: "Cancelled",
  pending: "Pending",
};

function formatWorkflowTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const date = new Date(ms);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * A workflow's progress: a segment per task, colored by its state, the running task pulsing.
 * Mission Control's Workflows list and the Factory's spec cards both show it.
 */
export function WorkflowStagesBar({ record, name }: { record: WorkflowRecord; name: string }) {
  const stages = workflowStages(record);
  const acceptedCount = stages.filter((stage) => stage.status === "accepted").length;
  return (
    <div
      className="mission-control-workflow-stages"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={stages.length}
      aria-valuenow={acceptedCount}
      aria-label={`${name}: ${acceptedCount} of ${stages.length} stages completed`}
    >
      {stages.map((stage) => (
        <span
          key={stage.index}
          className="mission-control-workflow-stage"
          data-stage-status={stage.status}
          title={`${stage.name}: ${STAGE_STATUS_LABELS[stage.status]}`}
        />
      ))}
    </div>
  );
}

function WorkflowRow({ record }: { record: WorkflowRecord }) {
  const timestamp = record.createdAt;
  const fullTimestamp = Number.isFinite(Date.parse(timestamp))
    ? new Date(timestamp).toLocaleString()
    : timestamp;

  return (
    <li className="mission-control-workflow-row" data-workflow-id={record.id}>
      <div className="mission-control-workflow-meta">
        <span className="mission-control-workflow-name" title={record.name}>
          {record.name}
        </span>
        {(record.origin?.kind === "chat" || record.origin?.kind === "scheduled") && (
          <Tag size="sm" type={record.origin.kind === "chat" ? "purple" : "blue"}>
            {record.origin.kind === "chat" ? "Chat" : "Scheduled"}
          </Tag>
        )}
        <time className="mission-control-workflow-time" dateTime={timestamp} title={fullTimestamp}>
          {formatWorkflowTime(timestamp)}
        </time>
      </div>
      <WorkflowStagesBar record={record} name={record.name} />
    </li>
  );
}

export function MissionControlWorkflows({
  entries,
  loading,
  error = "",
}: {
  entries: readonly WorkflowRecord[];
  loading: boolean;
  /** Set only when the first read failed, so there is no list to show. */
  error?: string;
}) {
  const { inProgress, history } = partitionMissionControlWorkflows(entries);

  return (
    <section className="mission-control-workflows-pane" aria-label="Workflows">
      <div className="mission-control-workflows-body">
        {error && entries.length === 0 ? (
          <ErrorNotice message={error} />
        ) : entries.length === 0 ? (
          <div className="mission-control-workflows-empty">
            {loading ? "Loading workflows…" : "No workflows yet"}
          </div>
        ) : (
          <>
            {inProgress.length > 0 && (
              <div className="mission-control-workflow-group" data-workflow-group="in-progress">
                <div className="mission-control-workflow-group-header">In progress</div>
                <ul className="mission-control-workflow-list">
                  {inProgress.map((record) => (
                    <WorkflowRow key={record.id} record={record} />
                  ))}
                </ul>
              </div>
            )}

            {history.length > 0 && (
              <div className="mission-control-workflow-group" data-workflow-group="history">
                <ul className="mission-control-workflow-list">
                  {history.map((record) => (
                    <WorkflowRow key={record.id} record={record} />
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
