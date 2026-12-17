import {
  type IncidentEvent,
  isSignInRequired,
  type Snapshot,
  type WorkflowOrigin,
  type WorkflowSnapshot,
} from "../bridge/index.js";
import type { EventsSettled } from "../debugger/index.js";
import type { FactoryAttention } from "./plugins/index.js";
import { everyRun } from "./run-summary.js";

/**
 * Failure sources for the Supervisor: what the scheduler, a workflow, the run list and the
 * Factory report as failing right now, and which earlier failures they saw end. A case clears only on that second
 * list: a failure that merely left a reporter's window stays open. Summaries are fixed wording
 * and fixed codes; a prompt, a path or provider output never enters a case this way.
 */
export interface IncidentReport {
  events: IncidentEvent[];
  settled: EventsSettled;
}

export const INCIDENT_ORIGINS = {
  scheduler: "scheduler",
  runs: "runs",
  factory: "factory",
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
  // A run refused before it started is a job that could not start, whatever status records it.
  const refused = entry.reason !== null && JOB_BLOCKS.has(entry.reason);
  if (entry.status === "failed") return refused ? "job_blocked" : "job_failed";
  if (entry.status === "timed_out") return "job_timed_out";
  if (entry.status === "interrupted") return "job_interrupted";
  if (entry.status === "skipped" && refused) return "job_blocked";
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
 * interrupted or was blocked. A later successful run ends the failure, and so does deleting the
 * job: pass the ids of the jobs that still exist as `automations` when they are known.
 */
export function collectSchedulerIncidents(
  executions: readonly SchedulerExecutionEntry[],
  automations?: ReadonlySet<string>,
): IncidentReport {
  const seen = new Set<string>();
  const events: IncidentEvent[] = [];
  const resolved: string[] = [];
  for (const entry of executions) {
    if (seen.has(entry.automationId)) continue;
    // Runs still going, and skips that say nothing about the job's health, decide nothing.
    if (entry.status === "claimed" || entry.status === "running") continue;
    if (entry.status === "cancelled") continue;
    if (entry.status === "skipped" && !(entry.reason && JOB_BLOCKS.has(entry.reason))) continue;
    seen.add(entry.automationId);
    const code = jobCode(entry);
    if (!code) {
      resolved.push(`job:${entry.automationId}`);
      continue;
    }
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
  return { events, settled: { resolved, ...(automations ? { subjects: automations } : {}) } };
}

/** Why a workflow failed, as fixed wording chosen from the engine's own reason. */
function workflowFailure(reason: string | undefined): string {
  if (reason?.endsWith("Fresh-session retry limit reached."))
    return "The workflow stopped after a task used up its repairs and retries.";
  if (reason?.startsWith("Workflow time limit of "))
    return "The workflow stopped because it reached its time limit.";
  return "The workflow stopped because of a failure it could not retry.";
}

/**
 * A workflow is failing while its run is in the failed state. A failed workflow has ended and
 * cannot be resumed, so the case stays until a person starts the work again and closes it.
 * A workflow the Factory started is Factory work: its failure moves the spec to Needs attention,
 * whose own case (`collectFactoryIncidents`) points at the spec and clears when the spec moves on.
 * Starting the workflow again by hand would go around the Factory, so it opens no case here, and
 * one it opened before is over.
 */
export function collectWorkflowIncidents(
  recordId: string,
  name: string,
  snapshot: WorkflowSnapshot,
  observedAt: string,
  origin?: WorkflowOrigin,
): IncidentReport {
  const key = `workflow:${recordId}`;
  if (snapshot.status !== "failed" || origin?.kind === "factory")
    return { events: [], settled: { resolved: [key] } };
  const signIn = isSignInRequired(snapshot.reason);
  return {
    events: [
      {
        key,
        subject: { kind: "workflow" },
        code: signIn ? "workflow_sign_in" : "workflow_failed",
        title: `Workflow: ${name}`,
        summary: signIn
          ? "The workflow stopped because its agent provider needs a sign-in."
          : workflowFailure(snapshot.reason),
        observedAt,
        howToFix: signIn
          ? "Sign in to the provider on Providers, then start the workflow again."
          : "Open the workflow to read why it stopped, then start it again.",
        link: { kind: "page", id: "workflows", label: "Workflows" },
      },
    ],
    settled: { resolved: [] },
  };
}

/**
 * One case per Factory spec in Needs attention or whose build waits on a question, keyed by the
 * spec. Each list is the whole of it in every known project, so a case about a spec in neither is
 * over: the spec was queued again, continued, answered, moved Back to Ready or deleted, its
 * Factory was turned off, or its project was forgotten. A spec is never in both lists: the
 * Factory clears the question when it sends a spec to Needs attention, and its case then gets
 * that newer symptom and its repair. The wording is fixed: the note the Factory saved can hold
 * text from GitHub or the workflow, which never enters a case (SEC-2.3.6).
 */
export function collectFactoryIncidents(
  attention: readonly FactoryAttention[],
  waiting: readonly FactoryAttention[],
  observedAt: string,
): IncidentReport {
  const event = (
    spec: FactoryAttention,
    fixed: Pick<IncidentEvent, "code" | "title" | "summary" | "howToFix">,
  ): IncidentEvent => ({
    key: `spec:${spec.specId}`,
    subject: { kind: "spec", id: spec.specId },
    observedAt,
    link: { kind: "spec", id: spec.specId, projectId: spec.projectId, label: "Open spec" },
    ...fixed,
  });
  return {
    events: [
      ...attention.map((spec) =>
        event(spec, {
          code: "factory_attention",
          title: `Spec needs attention: ${spec.title}`,
          summary: "The Factory stopped on this spec and moved it to Needs attention.",
          howToFix:
            "Open the spec to read why the Factory stopped, then choose Continue, or Back to Ready and Add to Factory queue.",
        }),
      ),
      ...waiting.map((spec) =>
        event(spec, {
          code: "factory_waiting",
          title: `Spec waits for an answer: ${spec.title}`,
          summary:
            "The Factory's build of this spec waits for an answer and cannot go on until it gets one.",
          howToFix:
            "Open the spec's build workflow and answer its question, or move the spec Back to Ready.",
        }),
      ),
    ],
    settled: {
      resolved: [],
      subjects: new Set([...attention, ...waiting].map((spec) => spec.specId)),
    },
  };
}

const RUN_CODES = {
  failed: "run_failed",
  timed_out: "run_timed_out",
} as const;

/**
 * Project workers that failed or timed out since the Supervisor started. Relay's own workers
 * are left out: Relay already receives their results. Continuing or discarding a run ends its
 * failure; a failure from before this start, or beyond the newest ten, is neither reported again
 * nor treated as over.
 */
export function collectRunIncidents(
  snapshot: Pick<Snapshot, "runs" | "knownProjects">,
  since: string,
): IncidentReport {
  const events: IncidentEvent[] = [];
  const resolved: string[] = [];
  for (const run of everyRun(snapshot)) {
    if (run.relay) continue;
    const status = run.view?.status ?? run.record.status;
    const code = RUN_CODES[status as keyof typeof RUN_CODES];
    if (!code || run.record.discardedAt) {
      resolved.push(`run:${run.record.id}`);
      continue;
    }
    const endedAt = run.record.endedAt;
    if (!endedAt || endedAt < since) continue;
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
  return {
    events: events.sort((a, b) => b.observedAt.localeCompare(a.observedAt)).slice(0, RUN_LIMIT),
    settled: { resolved },
  };
}
