import type {
  AlertTarget,
  DesktopRun,
  HealthDeepLink,
  HealthSnapshot,
  OrchestrationChat,
  OwnerAddress,
  Snapshot,
  WorkflowSnapshot,
} from "../bridge/index.js";
import {
  buildOwnerReview,
  FINISHED_ALERT_PREFIX,
  isSignInRequired,
  pages,
  settingsSections,
} from "../bridge/index.js";
import type { AlertInput } from "./alerts.js";
import type { FactoryAttention, HostPlugins } from "./plugins/index.js";
import { everyRun } from "./run-summary.js";

const PAGE_ID_SET = new Set<string>(pages.map((page) => page.id));
const SETTINGS_ID_SET = new Set<string>(settingsSections.map((section) => section.id));

export const ALERT_PREFIXES = {
  approval: "live:approval:",
  planDraft: "live:plan-draft:",
  workspace: "live:workspace:",
  automation: "live:automation:",
  health: "live:health:",
  signIn: "live:sign-in:",
  factory: "live:factory:",
  workflowPrefix: (recordId: string) => `live:workflow:${recordId}:`,
  // Its own prefix: syncing a workflow's live alerts must not clear its record alert.
  workflowRecord: "live:workflow-record:",
  workflowRecordPrefix: (recordId: string) => `live:workflow-record:${recordId}:`,
} as const;

function chatIdentifier(chat: OrchestrationChat): string | undefined {
  return chat.run?.id ?? (chat.kind === "relay" ? chat.conversationId : undefined);
}

function chatAlertTarget(chat: OrchestrationChat): AlertTarget | undefined {
  if (chat.kind === "relay") {
    if (chat.customAgentId) return { kind: "custom-agent", id: chat.customAgentId };
    return { kind: "relay" };
  }
  const id = chatIdentifier(chat);
  return id ? { kind: "conversation", id } : undefined;
}

function chatDisplayLabel(chat: OrchestrationChat): string {
  if (chat.title?.trim()) return chat.title.trim();
  if (chat.kind === "relay" && !chat.customAgentId) return "Relay";
  return "Chat";
}

function workerDisplayLabel(run: DesktopRun, chats: readonly OrchestrationChat[]): string {
  for (const chat of chats) {
    const label = chat.workerLabels?.[run.record.id];
    if (label?.trim()) return label.trim();
  }
  return run.view?.agent || run.record.agent || "Worker";
}

export function collectApprovalAlerts(snapshot: Snapshot): AlertInput[] {
  const alerts: AlertInput[] = [];
  const seen = new Set<string>();

  for (const chat of snapshot.chats) {
    const run = chat.run;
    const target = chatAlertTarget(chat);
    if (!run || !target || !run.pending.length) continue;
    const label = chatDisplayLabel(chat);
    for (const permission of run.pending) {
      const dedupeKey = `${ALERT_PREFIXES.approval}${run.id}:${permission.id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      alerts.push({
        dedupeKey,
        source: "approval",
        severity: "warning",
        title: `Approval needed: ${label}`,
        detail: permission.title,
        target,
      });
    }
  }

  for (const worker of everyRun(snapshot)) {
    const view = worker.view;
    if (!view?.pending.length) continue;
    const label = workerDisplayLabel(worker, snapshot.chats);
    for (const permission of view.pending) {
      const dedupeKey = `${ALERT_PREFIXES.approval}${view.id}:${permission.id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      alerts.push({
        dedupeKey,
        source: "approval",
        severity: "warning",
        title: `Approval needed: ${label}`,
        detail: permission.title,
        target: { kind: "conversation", id: worker.record.id },
      });
    }
  }

  return alerts;
}

export function collectDraftPlanAlerts(snapshot: Snapshot): AlertInput[] {
  const alerts: AlertInput[] = [];
  for (const chat of snapshot.chats) {
    const keyId = chat.conversationId ?? chat.run?.id;
    const target = chatAlertTarget(chat);
    if (!keyId || !target || !chat.plans?.length) continue;
    const chatLabel = chatDisplayLabel(chat);
    for (const plan of chat.plans) {
      if (plan.state !== "draft") continue;
      alerts.push({
        dedupeKey: `${ALERT_PREFIXES.planDraft}${keyId}:${plan.id}:${plan.proposalRevision}`,
        source: "plan",
        severity: "info",
        title: `Plan ready for review: ${plan.title}`,
        detail: chatLabel,
        target,
      });
    }
  }
  return alerts;
}

/**
 * Which chats finished a turn while this backend watched, and are still waiting for the user.
 * `statuses` is each chat run's last seen status; `waiting` maps a run to the turn it finished.
 */
export interface FinishedTurns {
  statuses: ReadonlyMap<string, string>;
  waiting: ReadonlyMap<string, number>;
}

export const NO_FINISHED_TURNS: FinishedTurns = { statuses: new Map(), waiting: new Map() };

const ACTIVE_RUN = new Set(["queued", "running"]);
const RESTING_RUN = new Set(["idle", "finished"]);

/**
 * Tracks chats whose agent finished a turn and now waits for the next message. Only a change
 * seen from working to resting counts, so chats already resting at startup raise nothing, and
 * the alert clears once the chat works again, closes, or asks for approval.
 */
export function collectFinishedAlerts(
  previous: FinishedTurns,
  snapshot: Snapshot,
): { state: FinishedTurns; alerts: AlertInput[] } {
  const statuses = new Map<string, string>();
  const waiting = new Map<string, number>();
  const alerts: AlertInput[] = [];
  for (const chat of snapshot.chats) {
    const run = chat.run;
    const target = chatAlertTarget(chat);
    if (!run || !target) continue;
    statuses.set(run.id, run.status);
    const resting = RESTING_RUN.has(run.status) && run.pending.length === 0;
    if (!resting) continue;
    const before = previous.statuses.get(run.id);
    const turn =
      before !== undefined && ACTIVE_RUN.has(before) ? run.turns : previous.waiting.get(run.id);
    if (turn === undefined) continue;
    waiting.set(run.id, turn);
    alerts.push({
      dedupeKey: `${FINISHED_ALERT_PREFIX}${run.id}:${turn}`,
      source: "chat",
      severity: "info",
      title: `Finished: ${chatDisplayLabel(chat)}`,
      target,
    });
  }
  return { state: { statuses, waiting }, alerts };
}

export function collectFailedPlanAlerts(snapshot: Snapshot): AlertInput[] {
  const alerts: AlertInput[] = [];
  for (const chat of snapshot.chats) {
    const keyId = chat.conversationId ?? chat.run?.id;
    const target = chatAlertTarget(chat);
    if (!keyId || !target || !chat.plans?.length) continue;
    const chatLabel = chatDisplayLabel(chat);
    for (const plan of chat.plans) {
      if (plan.state !== "failed") continue;
      alerts.push({
        dedupeKey: `event:plan-failed:${keyId}:${plan.id}:${plan.revision}`,
        source: "plan",
        severity: "error",
        title: `Plan failed: ${plan.title}`,
        detail: chatLabel,
        target,
      });
    }
  }
  return alerts;
}

export function collectWorkspaceAlerts(snapshot: Snapshot): AlertInput[] {
  const alerts: AlertInput[] = [];
  if (snapshot.databaseError) {
    alerts.push({
      dedupeKey: `${ALERT_PREFIXES.workspace}database-error`,
      source: "workspace",
      severity: "error",
      title: "Database connection error",
      detail: snapshot.databaseError,
      target: { kind: "page", id: "health-check" },
    });
  }
  const relayHistoryUnavailable = snapshot.chats.some(
    (chat) => chat.kind === "relay" && !chat.customAgentId && chat.historySaving === "unavailable",
  );
  if (relayHistoryUnavailable) {
    alerts.push({
      dedupeKey: `${ALERT_PREFIXES.workspace}relay-history-saving`,
      source: "workspace",
      severity: "warning",
      title: "Relay history is not being saved",
      target: { kind: "relay" },
    });
  }
  return alerts;
}

const FAILED_STATUSES = new Set(["failed", "timed_out", "interrupted"]);

/**
 * One alert per provider that a chat, subagent or worker could not use because it needs sign-in.
 * It leads to Providers and clears itself once no session reports the failure.
 */
export function collectSignInAlerts(snapshot: Snapshot): AlertInput[] {
  const reasons = [
    ...snapshot.chats.map(
      (chat) =>
        chat.error ??
        (chat.run && FAILED_STATUSES.has(chat.run.status) ? chat.run.reason : undefined),
    ),
    ...everyRun(snapshot).map((run) =>
      FAILED_STATUSES.has(run.view?.status ?? run.record.status)
        ? (run.view?.reason ?? run.record.reason)
        : undefined,
    ),
  ];
  const byProvider = new Map<string, string>();
  for (const reason of reasons) {
    if (!reason || !isSignInRequired(reason)) continue;
    const provider = reason.slice(0, reason.indexOf(" is not signed in.")).trim() || "Provider";
    if (!byProvider.has(provider)) byProvider.set(provider, reason);
  }
  return [...byProvider].map(([provider, reason]) => ({
    dedupeKey: `${ALERT_PREFIXES.signIn}${provider}`.slice(0, 200),
    source: "provider",
    severity: "error",
    title: `Sign-in needed: ${provider}`.slice(0, 160),
    detail: reason.slice(0, 240),
    target: { kind: "page", id: "providers" },
  }));
}

/**
 * One alert per spec the Factory stopped on. It opens the spec and clears itself once the spec
 * leaves Needs attention.
 */
export function collectFactoryAlerts(specs: readonly FactoryAttention[]): AlertInput[] {
  return specs.map((spec) => ({
    dedupeKey: `${ALERT_PREFIXES.factory}${spec.projectId}:${spec.specId}`,
    source: "factory",
    severity: "warning",
    title: `Spec needs attention: ${spec.title}`.slice(0, 160),
    target: { kind: "spec", projectId: spec.projectId, specId: spec.specId },
  }));
}

/** The Factory's Needs attention specs and the specs whose build waits on a question. */
export interface FactoryLists {
  attention: FactoryAttention[];
  waiting: FactoryAttention[];
}

/**
 * Reads the Factory's Needs attention column and its waiting builds again only when the database,
 * a Projects or Factory write, or the open projects may have changed them. Returns undefined while nothing changed
 * or no database can be read, so the alerts and Debugger cases already shown stay as they are.
 */
export function factoryAttentionReader(
  plugins: Pick<
    HostPlugins,
    "factoryAttention" | "factoryWaiting" | "factoryOpenedRevision" | "revisions"
  >,
) {
  let last: string | undefined;
  return (databaseEpoch: number | undefined, holderRevision = 0): FactoryLists | undefined => {
    const revisions = plugins.revisions();
    const key = `${databaseEpoch}:${revisions.tasks ?? 0}:${revisions.factory ?? 0}:${plugins.factoryOpenedRevision()}:${holderRevision}`;
    if (key === last) return undefined;
    try {
      const lists = { attention: plugins.factoryAttention(), waiting: plugins.factoryWaiting() };
      last = key;
      return lists;
    } catch {
      return undefined;
    }
  };
}

/**
 * The Factory's alerts, read again only after a change (see `factoryAttentionReader`). Only
 * Needs attention specs alert: a waiting build's question goes to its spec's Work Owner, which
 * asks the person in its chat when it cannot answer.
 */
export function factoryAlertReader(plugins: Parameters<typeof factoryAttentionReader>[0]) {
  const read = factoryAttentionReader(plugins);
  return (databaseEpoch: number | undefined): AlertInput[] | undefined => {
    const lists = read(databaseEpoch);
    return lists && collectFactoryAlerts(lists.attention);
  };
}

/**
 * Who holds one question of a workflow, by the question's id: an owner address while an earlier
 * step of its chain holds it, `null` once it is at the person, undefined while it is not placed.
 */
type WorkflowQuestionHolder = (questionId: string) => OwnerAddress | null | undefined;

/**
 * The Inbox alert for a workflow that waits on a question (REQ-6.3). It is raised only once the
 * question is at the person, whoever owns the workflow, and never while an earlier step of the
 * chain holds it. A permission request, and a wait that names no question, is put to
 * nobody else, so it is at the person from the start of the wait. A question the router has not placed yet
 * raises none: the router places it and the alerts are read again.
 */
export function collectWorkflowLiveAlerts(
  recordId: string,
  name: string,
  snapshot: WorkflowSnapshot,
  holderOf: WorkflowQuestionHolder = () => undefined,
): AlertInput[] {
  if (["completed", "failed", "cancelled"].includes(snapshot.status)) return [];
  // A workflow the engine paused for a question waits for the person as one that needs input.
  const waits =
    snapshot.status === "needs_input" ||
    (snapshot.status === "paused" && snapshot.decision !== undefined);
  const open: (NonNullable<WorkflowSnapshot["decision"]> & { kind?: string | undefined })[] =
    snapshot.decisions?.length ? snapshot.decisions : snapshot.decision ? [snapshot.decision] : [];
  // A question at the person alerts even while other tasks of the workflow still run. An older
  // record does not say which kind a decision is; treat it as a permission.
  // A worker's question is private to the Work Owner. Surface only its own request
  // or a failure to reach it. Budget extensions always remain with the person.
  const atPerson = open.filter((decision) => {
    const review = buildOwnerReview(snapshot, decision);
    if (review)
      return (
        !snapshot.budget?.extensionId &&
        review.status !== "reviewing" &&
        snapshot.status !== "paused"
      );
    return decision.kind === "question" || decision.kind === "choice"
      ? !!snapshot.budget || holderOf(decision.id) === null
      : waits;
  });
  if (atPerson.length === 0 && !(waits && open.length === 0)) return [];
  // The question the workflow shows first, when the person holds it; else the first they hold.
  const shown = atPerson.find((decision) => decision.id === snapshot.decision?.id) ?? atPerson[0];
  const review = buildOwnerReview(snapshot, shown);
  const detail =
    review?.status === "person"
      ? review.question + "\n" + review.recommendation
      : review?.status === "unavailable"
        ? "Open Delivery to retry the Work Owner."
        : shown?.text;
  const decisionKey = shown?.id ?? String(snapshot.eventCursor);
  return [
    {
      dedupeKey: `${ALERT_PREFIXES.workflowPrefix(recordId)}needs-input:${decisionKey}`,
      source: "workflow",
      severity: "warning",
      title:
        review?.status === "person"
          ? `Work Owner needs your input: ${name}`
          : review?.status === "unavailable"
            ? `Work Owner unavailable: ${name}`
            : isSignInRequired(shown?.text)
              ? `Workflow needs sign-in: ${name}`
              : `Workflow needs input: ${name}`,
      ...(detail ? { detail } : {}),
      target: { kind: "workflow", id: recordId },
    },
  ];
}

/** What `workflowLiveAlertSync` reads and writes: the workflows, the router and the Inbox. */
export interface WorkflowLiveAlertPorts {
  workflowIds(): readonly string[];
  snapshot(recordId: string): WorkflowSnapshot | undefined;
  name(recordId: string): string | undefined;
  /** Who holds an item now, by `${recordId}:${questionId}`; undefined when it is not open. */
  holderOf(itemId: string): { holder: OwnerAddress | null } | undefined;
  sync(keyPrefix: string, alerts: readonly AlertInput[]): Promise<void>;
  /** Told of a sync that failed; the next change reads again. */
  failed(error: unknown): void;
}

/**
 * Keeps each workflow's live alerts in step with who holds its questions (REQ-6.3, REQ-4.6).
 * Until the router has started nobody knows the holders, so nothing is synced: an alert saved
 * before a restart stays, and every workflow that changed meanwhile, or waits, is read once the
 * router runs. After that a workflow is read when it changes, and every waiting one when the
 * router moves or settles a question.
 */
export function workflowLiveAlertSync(ports: WorkflowLiveAlertPorts) {
  let routing = false;
  const early = new Set<string>();
  const read = (recordId: string, snapshot: WorkflowSnapshot): Promise<void> => {
    if (!routing) {
      early.add(recordId);
      return Promise.resolve();
    }
    return ports.sync(
      ALERT_PREFIXES.workflowPrefix(recordId),
      collectWorkflowLiveAlerts(
        recordId,
        ports.name(recordId) ?? "Workflow",
        snapshot,
        (questionId) => ports.holderOf(`${recordId}:${questionId}`)?.holder,
      ),
    );
  };
  const readAll = (also: ReadonlySet<string> = new Set()) => {
    for (const recordId of ports.workflowIds()) {
      const snapshot = ports.snapshot(recordId);
      if (!snapshot) continue;
      const waits = !!snapshot.decisions?.length || !!snapshot.decision;
      if (!waits && !also.has(recordId)) continue;
      void read(recordId, snapshot).catch(ports.failed);
    }
  };
  return {
    /** A workflow changed. */
    changed: read,
    /** The router moved, delivered or settled a question. */
    moved: () => readAll(),
    /** The router has started and knows every holder, saved ones included. */
    started: () => {
      routing = true;
      const seen = new Set(early);
      early.clear();
      readAll(seen);
    },
  };
}

/** The Inbox alert for a workflow whose record could not be saved; none once it saves again. */
export function collectWorkflowRecordAlerts(
  recordId: string,
  name: string,
  issue: string | null,
): AlertInput[] {
  if (issue === null) return [];
  return [
    {
      dedupeKey: `${ALERT_PREFIXES.workflowRecordPrefix(recordId)}not-saved`,
      source: "workflow",
      severity: "error",
      title: `Workflow record not saved: ${name}`,
      detail: `This workflow's record could not be saved: ${issue}`,
      target: { kind: "workflow", id: recordId },
    },
  ];
}

export function collectWorkflowFailureAlert(
  recordId: string,
  name: string,
  snapshot: WorkflowSnapshot,
): AlertInput | null {
  if (snapshot.status !== "failed") return null;
  return {
    dedupeKey: `event:workflow-failed:${recordId}:${snapshot.runId}`,
    source: "workflow",
    severity: "error",
    title: isSignInRequired(snapshot.reason)
      ? `Workflow needs sign-in: ${name}`
      : `Workflow failed: ${name}`,
    ...(snapshot.reason ? { detail: snapshot.reason } : {}),
    target: { kind: "workflow", id: recordId },
  };
}

export interface SchedulerExecutionNotice {
  id: string;
  automationName: string;
  status: string;
  reason: string | null;
}

export function schedulerExecutionAlertKey(executionId: string): string {
  return `event:automation-exec:${executionId}`;
}

export function collectSchedulerLiveAlerts(schedulerError: string | null): AlertInput[] {
  if (!schedulerError) return [];
  return [
    {
      dedupeKey: `${ALERT_PREFIXES.automation}unavailable`,
      source: "automation",
      severity: "error",
      title: "Scheduled jobs unavailable",
      detail: schedulerError,
      target: { kind: "page", id: "system-manager" },
    },
  ];
}

export function collectSchedulerExecutionAlerts(
  executions: readonly SchedulerExecutionNotice[],
): AlertInput[] {
  const alerts: AlertInput[] = [];
  for (const execution of executions) {
    const isLowDisk = execution.reason === "low_disk";
    const isFailed = execution.status === "failed" || execution.status === "interrupted";
    if (!isLowDisk && !isFailed) continue;
    const title = isLowDisk
      ? `Scheduled job blocked (low disk): ${execution.automationName}`
      : execution.status === "interrupted"
        ? `Scheduled job interrupted: ${execution.automationName}`
        : `Scheduled job failed: ${execution.automationName}`;
    alerts.push({
      dedupeKey: schedulerExecutionAlertKey(execution.id),
      source: "automation",
      severity: "error",
      title,
      ...(execution.reason && !isLowDisk ? { detail: execution.reason } : {}),
      target: { kind: "page", id: "schedules" },
    });
  }
  return alerts;
}

function mapHealthDeepLink(deepLink?: HealthDeepLink): AlertTarget {
  if (!deepLink) return { kind: "page", id: "health-check" };
  if (deepLink.kind === "relay") return { kind: "relay" };
  if (deepLink.kind === "settings" && SETTINGS_ID_SET.has(deepLink.id)) {
    return {
      kind: "settings",
      id: deepLink.id as (typeof settingsSections)[number]["id"],
    };
  }
  if (deepLink.kind === "page" && PAGE_ID_SET.has(deepLink.id)) {
    return { kind: "page", id: deepLink.id as (typeof pages)[number]["id"] };
  }
  return { kind: "page", id: "health-check" };
}

/** Checks already emitted directly by dedicated producers to prevent duplicate alerts. */
const DEDICATED_PRODUCER_HEALTH_CHECKS = new Set<string>([
  "database-health",
  "relay-health",
  "scheduler-status",
]);

export function collectHealthAlerts(snapshot: HealthSnapshot): AlertInput[] {
  const alerts: AlertInput[] = [];
  for (const check of snapshot.checks) {
    if (check.status !== "error" && check.status !== "unavailable") continue;
    if (DEDICATED_PRODUCER_HEALTH_CHECKS.has(check.id)) continue;
    alerts.push({
      dedupeKey: `${ALERT_PREFIXES.health}${check.id}`,
      source: "health",
      severity: "error",
      title: check.summary,
      target: mapHealthDeepLink(check.deepLink),
    });
  }
  return alerts;
}
