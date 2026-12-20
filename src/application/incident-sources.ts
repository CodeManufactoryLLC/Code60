import {
  type IncidentEvent,
  isSignInRequired,
  type OwnerAddress,
  type Snapshot,
  type WorkflowOrigin,
  type WorkflowSnapshot,
} from "../bridge/index.js";
import type { EventsSettled } from "../debugger/index.js";
import type { DebuggerService } from "./debugger.js";
import {
  attentionItemId,
  type EscalationHolder,
  type EscalationRecord,
  type EscalationRouter,
  type FactoryEscalationTask,
} from "./escalation-router.js";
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
      link: { kind: "page", id: "schedules", label: "Schedules" },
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

/** One open item of a Factory spec on its owner chain, and who holds it now. */
export interface FactoryChainItem {
  specId: string;
  itemId: string;
  kind: "question" | "attention";
  /** `null` is the person. */
  holder: OwnerAddress | null;
}

/**
 * Every open item of a Factory spec the escalation router follows: each question a spec's build
 * workflow waits on, and each Needs attention stop that has an escalation. The holder is the
 * router's; before the router has placed an item it is the one saved with the record, and failing
 * that, for a question, its owner, which is where every chain starts. A source that cannot be
 * read now adds nothing.
 */
export function factoryChainItems(ports: {
  /** The workflows' escalation records, as the router reads them. */
  workflows(): readonly EscalationRecord[];
  /** The spec a workflow builds, when the Factory started it. */
  specOf(workflowId: string): string | undefined;
  /** The Factory tasks the router follows; may throw when no database is open. */
  factory(): readonly FactoryEscalationTask[];
  holderOf(itemId: string): Pick<EscalationHolder, "holder"> | undefined;
}): FactoryChainItem[] {
  const holder = (
    itemId: string,
    saved: readonly { itemId: string; holder: OwnerAddress | null }[],
    owner: OwnerAddress | null,
  ) => {
    const placed = ports.holderOf(itemId) ?? saved.find((entry) => entry.itemId === itemId);
    return placed ? placed.holder : owner;
  };
  const read = <T>(source: () => readonly T[]): readonly T[] => {
    try {
      return source();
    } catch {
      return [];
    }
  };
  const items: FactoryChainItem[] = [];
  for (const record of read(ports.workflows)) {
    const specId = ports.specOf(record.recordId);
    if (!specId) continue;
    for (const item of record.items)
      if (item.kind === "question")
        items.push({
          specId,
          itemId: item.itemId,
          kind: "question",
          holder: holder(item.itemId, record.saved, item.owner),
        });
  }
  for (const task of read(ports.factory)) {
    if (!task.attention) continue;
    const itemId = attentionItemId(task.specId, task.attention.since);
    // A stop the router has not placed (an older task, or a router that is not running) is on no
    // chain yet: nobody was told, so it is not listed and its case opens as before (REQ-4.6).
    const placed =
      ports.holderOf(itemId) ?? (task.escalation?.itemId === itemId ? task.escalation : undefined);
    if (placed)
      items.push({ specId: task.specId, itemId, kind: "attention", holder: placed.holder });
  }
  return items;
}

/**
 * Which step of the owner chain holds a spec's items: `owner` while any step before Relay's (its
 * Work Owner) has them all, `relay` once one reached Relay, `person` once one reached the person.
 * Undefined when the spec has no item on a chain.
 */
export type FactoryChainStep = "owner" | "relay" | "person";

export function factoryChainStep(
  items: readonly FactoryChainItem[],
  specId: string,
  kind?: FactoryChainItem["kind"],
): FactoryChainStep | undefined {
  let step: FactoryChainStep | undefined;
  for (const item of items) {
    if (item.specId !== specId || (kind && item.kind !== kind)) continue;
    if (item.holder === null) return "person";
    if (item.holder === "relay") step = "relay";
    else step ??= "owner";
  }
  return step;
}

/**
 * One case per Factory spec in Needs attention or whose build waits on a question, keyed by the
 * spec. Each list is the whole of it in every known project, so a case about a spec in neither is
 * over: the spec was queued again, continued, answered, moved Back to Ready or deleted, its
 * Factory was turned off, or its project was forgotten. A spec is never in both lists: the
 * Factory clears the question when it sends a spec to Needs attention, and its case then gets
 * that newer symptom and its repair. The wording is fixed: the note the Factory saved can hold
 * text from GitHub or the workflow, which never enters a case (SEC-2.4.4).
 *
 * `questionStep` says which step of the owner chain holds a waiting build's question. While it is
 * `owner`, the spec's Work Owner has the question and there is no case, so the Supervisor cannot
 * brief Relay about it (REQ-5.1); a case left from an earlier stop of that spec is over. The case
 * opens once the question is at Relay's step or the person's. A build whose question is on no
 * chain (undefined) keeps its case as before, since nobody else was told.
 *
 * `attentionStep` says the same for a Needs attention stop, which goes to the spec's Work Owner
 * first too (REQ-3.1): no case while it is `owner`, so neither Relay nor a repair acts on a stop
 * the Work Owner holds (REQ-4.3). A stop with no escalation (undefined) keeps its case as before,
 * so nothing waits unseen (REQ-4.6).
 */
export function collectFactoryIncidents(
  attention: readonly FactoryAttention[],
  waiting: readonly FactoryAttention[],
  observedAt: string,
  questionStep: (specId: string) => FactoryChainStep | undefined = () => undefined,
  attentionStep: (specId: string) => FactoryChainStep | undefined = () => undefined,
): IncidentReport {
  const told = waiting.filter((spec) => questionStep(spec.specId) !== "owner");
  const stopped = attention.filter((spec) => attentionStep(spec.specId) !== "owner");
  const event = (
    spec: FactoryAttention,
    fixed: Pick<IncidentEvent, "code" | "title" | "summary" | "howToFix">,
  ): IncidentEvent => ({
    key: `spec:${spec.specId}`,
    subject: { kind: "spec", id: spec.specId },
    observedAt,
    link: { kind: "spec", id: spec.specId, projectId: spec.projectId, label: "Open spec" },
    ...fixed,
    summary: [
      fixed.summary,
      spec.workflowId && `Workflow ${spec.workflowId}.`,
      spec.pull && `PR #${spec.pull}.`,
      spec.step && `Step: ${spec.step}.`,
      spec.unreadableReview && "Unreadable review verdict.",
      spec.retries !== undefined && `Automatic retries granted for this step: ${spec.retries}.`,
    ]
      .filter(Boolean)
      .join(" "),
  });
  return {
    events: [
      ...stopped.map((spec) =>
        event(spec, {
          code: "factory_attention",
          title: `Spec needs attention: ${spec.title}`,
          summary: "The Factory stopped on this spec and moved it to Needs attention.",
          howToFix:
            "Open the spec to read why the Factory stopped, then choose Continue, or Back to Ready and Add to Factory queue.",
        }),
      ),
      ...told.map((spec) =>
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
      subjects: new Set([...stopped, ...told].map((spec) => spec.specId)),
    },
  };
}

/**
 * Joins the escalation router and the Supervisor for Factory specs, so both read one answer.
 * When an item moves (to Relay's step, to the person, or is settled) the Factory's cases are read
 * again at once, which opens, moves or ends the spec's case. When the Supervisor changes, an item
 * still at Relay's step whose case is with a person moves on to the person (Relay asked, or one
 * of its limits returned the case), and the router looks again, so a brief that was delivered or
 * a limit that now holds Relay is read without waiting for the next sweep (REQ-5.2). Returns the
 * function that ends both subscriptions.
 */
export function joinFactoryChain(ports: {
  router: Pick<EscalationRouter, "onChange" | "release" | "sweep">;
  supervisor: Pick<DebuggerService, "subscribe" | "specsWithPerson" | "observeEvents">;
  chain(): readonly FactoryChainItem[];
  /** The Factory's cases as they stand now, or undefined while they cannot be read. */
  incidents(): IncidentReport | undefined;
  failed?(cause: unknown): void;
}): () => void {
  const offRouter = ports.router.onChange(() => {
    const report = ports.incidents();
    if (!report) return;
    void ports.supervisor
      .observeEvents(INCIDENT_ORIGINS.factory, report.events, report.settled)
      .catch((cause: unknown) => ports.failed?.(cause));
  });
  const offSupervisor = ports.supervisor.subscribe(() => {
    const withPerson = new Set(ports.supervisor.specsWithPerson());
    if (withPerson.size)
      for (const item of ports.chain())
        if (item.holder === "relay" && withPerson.has(item.specId))
          ports.router.release(item.itemId, "relay");
    ports.router.sweep();
  });
  return () => {
    offRouter();
    offSupervisor();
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
