import { ChevronDown, Play } from "@carbon/icons-react";
import { Button } from "@carbon/react";
import { useState } from "react";
import {
  HEARTBEAT_ACTION_STATUS_LABELS,
  type HeartbeatRunRecord,
  type HeartbeatRunStatus,
  type HeartbeatSnapshot,
} from "../bridge/index.js";

const HEARTBEAT_STREAM_STATUS_LABELS: Readonly<Record<HeartbeatRunStatus, string>> = {
  running: "RUNNING",
  healthy: "CLEAR",
  remediated: "FIXED",
  warning: "WARNING",
  escalated: "WARNING",
  failed: "FAILED",
  cancelled: "CANCELLED",
};

export function collectHeartbeatStreamRuns(
  snapshot: HeartbeatSnapshot | null,
): HeartbeatRunRecord[] {
  if (!snapshot) return [];
  const byId = new Map<string, HeartbeatRunRecord>();
  if (snapshot.currentRun) byId.set(snapshot.currentRun.id, snapshot.currentRun);
  for (const run of snapshot.recentRuns) {
    if (!byId.has(run.id)) byId.set(run.id, run);
  }
  if (snapshot.lastCompletedRun && !byId.has(snapshot.lastCompletedRun.id)) {
    byId.set(snapshot.lastCompletedRun.id, snapshot.lastCompletedRun);
  }
  return [...byId.values()].sort((a, b) => {
    if (a.sequence !== b.sequence) return b.sequence - a.sequence;
    const aMs = Date.parse(a.startedAt);
    const bMs = Date.parse(b.startedAt);
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });
}

function formatHeartbeatTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const date = new Date(ms);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
  }
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function MissionControlHeartbeatSidebar({
  snapshot,
  loading,
  triggering,
  error,
  canRun,
  onRunNow,
}: {
  snapshot: HeartbeatSnapshot | null;
  loading: boolean;
  triggering: boolean;
  error: string | null;
  canRun: boolean;
  onRunNow(): void;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const runs = collectHeartbeatStreamRuns(snapshot);
  const isRunning = snapshot?.running === true || triggering;

  const toggleRun = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <aside
      id="mission-control-metrics-sidebar"
      className="mission-control-sidebar"
      aria-label="Heartbeat"
    >
      <div className="mission-control-sidebar-header">
        <span className="mission-control-sidebar-title">Heartbeat</span>
        <Button
          id="mission-control-heartbeat-run"
          type="button"
          kind="ghost"
          size="sm"
          renderIcon={Play}
          disabled={!canRun || isRunning}
          onClick={onRunNow}
        >
          {isRunning ? "Running…" : "Run now"}
        </Button>
      </div>

      {error && (
        <div className="mission-control-heartbeat-error" role="alert">
          {error}
        </div>
      )}

      <div className="mission-control-heartbeat-body">
        {runs.length === 0 ? (
          <div className="mission-control-heartbeat-empty">
            {loading ? "Loading heartbeats…" : "No heartbeats yet"}
          </div>
        ) : (
          <ul className="mission-control-heartbeat-list">
            {runs.map((run) => {
              const expanded = expandedIds.has(run.id);
              const fullTime = Number.isFinite(Date.parse(run.startedAt))
                ? new Date(run.startedAt).toLocaleString()
                : run.startedAt;
              return (
                <li
                  key={run.id}
                  className="mission-control-heartbeat-row"
                  data-heartbeat-status={run.status}
                >
                  <button
                    type="button"
                    className="mission-control-heartbeat-row-button"
                    aria-expanded={expanded}
                    onClick={() => toggleRun(run.id)}
                  >
                    <div className="mission-control-heartbeat-top">
                      <span className="mission-control-heartbeat-status-label">
                        {HEARTBEAT_STREAM_STATUS_LABELS[run.status]}
                      </span>
                      <span className="mission-control-heartbeat-top-end">
                        <time
                          className="mission-control-heartbeat-time"
                          dateTime={run.startedAt}
                          title={fullTime}
                        >
                          {formatHeartbeatTime(run.startedAt)}
                        </time>
                        <ChevronDown
                          size={14}
                          className="mission-control-heartbeat-chevron"
                          aria-hidden="true"
                        />
                      </span>
                    </div>
                  </button>

                  {expanded && run.actions.length > 0 && (
                    <ul className="mission-control-heartbeat-actions">
                      {run.actions.map((action) => (
                        <li
                          key={action.actionId}
                          className="mission-control-heartbeat-action"
                          data-action-status={action.status}
                        >
                          <div className="mission-control-heartbeat-action-top">
                            <span className="mission-control-heartbeat-action-title">
                              {action.title}
                            </span>
                            <span className="mission-control-heartbeat-action-status">
                              {HEARTBEAT_ACTION_STATUS_LABELS[action.status]}
                            </span>
                          </div>
                          {action.summary && (
                            <div className="mission-control-heartbeat-action-summary">
                              {action.summary}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
