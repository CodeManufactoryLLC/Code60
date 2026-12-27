import type {
  AlertTarget,
  DecisionEntry,
  DesktopRun,
  HealthDeepLink,
  HealthSnapshot,
  OrchestrationChat,
  Snapshot,
} from "../bridge/index.js";
import {
  DECISION_KIND_LABELS,
  FINISHED_ALERT_PREFIX,
  isSignInRequired,
  pages,
  settingsSections,
} from "../bridge/index.js";
import type { AlertInput } from "./alerts.js";
import { everyRun } from "./run-summary.js";

const PAGE_ID_SET = new Set<string>(pages.map((page) => page.id));
const SETTINGS_ID_SET = new Set<string>(settingsSections.map((section) => section.id));

export const ALERT_PREFIXES = {
  approval: "live:approval:",
  decision: "live:decision:",
  workspace: "live:workspace:",
  automation: "live:automation:",
  health: "live:health:",
  signIn: "live:sign-in:",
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

/** What one campaign waits on from the person, as its plugin reports it. */
export interface CampaignWaiting {
  campaignId: string;
  title: string;
  conversationId?: string;
  entries: readonly DecisionEntry[];
}

/**
 * Every decision that waits for the person besides provider approvals: question cards and
 * assistant changes in a chat, and a campaign's questions, confirmations and rule proposals.
 * They go to the Inbox's Needs you list with the approvals, so nothing waits out of sight. An
 * answer that is already given and only waits to be sent is not waiting for the person.
 */
export function collectDecisionAlerts(
  snapshot: Snapshot,
  campaigns: readonly CampaignWaiting[] = [],
): AlertInput[] {
  const alerts: AlertInput[] = [];
  const seen = new Set<string>();
  const add = (entry: DecisionEntry, label: string, target: AlertTarget) => {
    const dedupeKey = `${ALERT_PREFIXES.decision}${entry.kind}:${entry.id}`.slice(0, 200);
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    alerts.push({
      dedupeKey,
      source: "decision",
      severity: "warning",
      title: `${DECISION_KIND_LABELS[entry.kind]} waiting: ${label}`.slice(0, 200),
      ...(entry.title.trim() ? { detail: entry.title.trim().slice(0, 500) } : {}),
      target,
    });
  };
  for (const chat of snapshot.chats) {
    const target = chatAlertTarget(chat);
    if (!target) continue;
    const label = chatDisplayLabel(chat);
    for (const card of chat.optionCards ?? [])
      if (!card.sending)
        add(
          { id: card.id, kind: "options", title: card.title, askedAt: card.askedAt },
          label,
          target,
        );
    for (const card of chat.assistantCards ?? [])
      add({ id: card.id, kind: "assistant-change", title: card.title }, label, target);
  }
  for (const campaign of campaigns) {
    // Without an open chat there is no card to go to yet: the campaign's own page shows it.
    if (!campaign.conversationId) continue;
    const target: AlertTarget = { kind: "conversation", id: campaign.conversationId };
    for (const entry of campaign.entries) add(entry, campaign.title, target);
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

/** Tells the person once which scheduled workflow jobs this version removed. */
export function collectRemovedJobsAlert(removedJobs: readonly string[]): AlertInput | null {
  if (!removedJobs.length) return null;
  const names = removedJobs.slice(0, 10).join(", ");
  const more = removedJobs.length > 10 ? ` and ${removedJobs.length - 10} more` : "";
  return {
    dedupeKey: "event:automation-removed-jobs",
    source: "automation",
    severity: "warning",
    title:
      removedJobs.length === 1
        ? "A scheduled workflow job was removed"
        : `${removedJobs.length} scheduled workflow jobs were removed`,
    detail: `Code60 no longer runs workflows: ${names}${more}. Prompt jobs are unchanged.`,
    target: { kind: "page", id: "schedules" },
  };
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
