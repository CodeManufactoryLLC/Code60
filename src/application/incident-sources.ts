import {
  type DebugLoop,
  type IncidentEvent,
  isSignInRequired,
  type Snapshot,
  type WorkflowSnapshot,
} from "../bridge/index.js";

/**
 * Failure sources for the Supervisor: what the scheduler, a workflow and the run list report as
 * failing right now. Each collector returns the complete list for its origin, so a failure that
 * is no longer listed clears its case. Summaries are fixed wording and fixed codes; a prompt, a
 * path or provider output never enters a case this way.
 */
export const INCIDENT_ORIGINS = {
  scheduler: "scheduler",
  runs: "runs",
  workflow: (recordId: string) => `workflow:${recordId}`.slice(0, 80).toLowerCase(),
} as const;

const RUN_LIMIT = 10;

/** One scheduler history entry, newest first, as `history` returns it. */
export interface SchedulerExecutionEntry {
  automationId: string;
  automationName: string;
  status: string;
  reason: string | null;
  endedAt: string | null;
  claimedAt: string;
}

const JOB_BLOCKS = new Set([
  "handler_unavailable",
  "provider_missing",
  "provider_changed",
  "repository_missing",
  "repository_replaced",
  "base_missing",
  "low_disk",
  "persistence_failed",
  "preparation_failed",
]);

const REASON = /^[a-z_]{1,40}$/;

function jobCode(entry: SchedulerExecutionEntry): IncidentEvent["code"] | undefined {
  if (entry.status === "failed") return "job_failed";
  if (entry.status === "timed_out") return "job_timed_out";
  if (entry.status === "interrupted") return "job_interrupted";
  if (entry.status === "skipped" && entry.reason && JOB_BLOCKS.has(entry.reason))
    return "job_blocked";
  return undefined;
}

const JOB_SUMMARIES: Readonly<Record<string, string>> = {
  job_failed: "The last run of this scheduled job failed.",
  job_timed_out: "The last run of this scheduled job ran out of time.",
  job_interrupted: "The last run of this scheduled job was interrupted.",
  job_blocked: "This scheduled job could not start.",
};

/**
 * A scheduled job is failing when its most recent run that actually tried to start failed, was
 * interrupted or was blocked. A later successful run clears it.
 */
export function collectSchedulerIncidents(
  executions: readonly SchedulerExecutionEntry[],
): IncidentEvent[] {
  const seen = new Set<string>();
  const events: IncidentEvent[] = [];
  for (const entry of executions) {
    if (seen.has(entry.automationId)) continue;
    // Runs still going, and skips that say nothing about the job's health, decide nothing.
    if (entry.status === "claimed" || entry.status === "running") continue;
    if (entry.status === "cancelled") continue;
    if (entry.status === "skipped" && !(entry.reason && JOB_BLOCKS.has(entry.reason))) continue;
    seen.add(entry.automationId);
    const code = jobCode(entry);
    if (!code) continue;
    const reason = entry.reason && REASON.test(entry.reason) ? ` Reason: ${entry.reason}.` : "";
    events.push({
      key: `job:${entry.automationId}`,
      subject: { kind: "job", id: entry.automationId },
      code,
      title: `Scheduled job: ${entry.automationName}`,
      summary: `${JOB_SUMMARIES[code]}${reason}`,
      observedAt: entry.endedAt ?? entry.claimedAt,
      link: { kind: "page", id: "automations", label: "Scheduled Jobs" },
    });
  }
  return events;
}

/** A workflow is failing while its run is in the failed state. Resuming or restarting clears it. */
export function collectWorkflowIncidents(
  recordId: string,
  name: string,
  snapshot: WorkflowSnapshot,
  observedAt: string,
): IncidentEvent[] {
  if (snapshot.status !== "failed") return [];
  const signIn = isSignInRequired(snapshot.reason);
  return [
    {
      key: `workflow:${recordId}`,
      subject: { kind: "workflow" },
      code: signIn ? "workflow_sign_in" : "workflow_failed",
      title: `Workflow: ${name}`,
      summary: signIn
        ? "The workflow stopped because its agent provider needs a sign-in."
        : "The workflow stopped after a task used up its repairs and retries.",
      observedAt,
      ...(signIn
        ? { howToFix: "Sign in to the provider on Providers, then resume the workflow." }
        : {}),
      link: { kind: "page", id: "workflows", label: "Workflows" },
    },
  ];
}

/**
 * A workflow task that is repairing or retrying right now, for the Debugger's live list. Only a
 * running task that has used a repair or a fresh-session retry counts; a paused run, a question
 * for a person and an ended run return null, so the row leaves the list. It is never a case:
 * the engine is still handling it, so nothing briefs Relay or asks a person.
 */
export function collectWorkflowLoop(
  recordId: string,
  name: string,
  snapshot: WorkflowSnapshot,
  observedAt: string,
): DebugLoop | null {
  const loop = snapshot.loop;
  const index = snapshot.activeTaskIndex;
  if (snapshot.status !== "running" || !loop || index === null) return null;
  if (loop.repairsUsed === 0 && loop.retriesUsed === 0) return null;
  const task = snapshot.tasks[index];
  if (!task) return null;
  return {
    workflowId: recordId,
    name,
    task: task.name,
    taskIndex: index,
    taskCount: snapshot.tasks.length,
    phase: snapshot.phase ?? "worker",
    repairsUsed: loop.repairsUsed,
    repairsAllowed: loop.repairsAllowed,
    retriesUsed: loop.retriesUsed,
    retriesAllowed: loop.retriesAllowed,
    reason: loop.lastReason ?? null,
    since: observedAt,
    updatedAt: observedAt,
  };
}

const RUN_CODES = {
  failed: "run_failed",
  timed_out: "run_timed_out",
} as const;

/**
 * Project workers that failed or timed out since the Supervisor started. Relay's own workers
 * are left out: Relay already receives their results. Continuing or discarding a run clears it.
 */
export function collectRunIncidents(
  snapshot: Pick<Snapshot, "runs">,
  since: string,
): IncidentEvent[] {
  const events: IncidentEvent[] = [];
  for (const run of snapshot.runs) {
    const status = run.view?.status ?? run.record.status;
    const code = RUN_CODES[status as keyof typeof RUN_CODES];
    const endedAt = run.record.endedAt;
    if (!code || run.relay || run.record.discardedAt || !endedAt || endedAt < since) continue;
    events.push({
      key: `run:${run.record.id}`,
      subject: { kind: "run", id: run.record.id },
      code,
      title: `Agent run ${run.record.id} (${run.record.agent})`,
      summary:
        code === "run_failed"
          ? "This worker's last turn failed."
          : "This worker's last turn ran out of time.",
      observedAt: endedAt,
      howToFix: "Open the session to read what happened, then continue it or start a new worker.",
    });
  }
  return events.sort((a, b) => b.observedAt.localeCompare(a.observedAt)).slice(0, RUN_LIMIT);
}
