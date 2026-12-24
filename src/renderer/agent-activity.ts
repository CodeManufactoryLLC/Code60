import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { conversationId } from "./chats.js";

/**
 * What a conversation is doing, as its activity diamond shows it: taking its own turn, or idle
 * while agents it dispatched still work ("monitoring"). Its own turn wins over its agents.
 */
export type AgentActivity =
  { kind: "working" } | { kind: "monitoring"; agents: number } | { kind: "idle" };

/** A run that is starting or taking a turn; one waiting on an approval is not at work. */
export const isAtWork = (status: string | undefined): boolean =>
  status === "running" || status === "queued";

const runStatus = (run: DesktopRun) => run.view?.status ?? run.record.status;

/**
 * How many agents this conversation dispatched are at work now: the workers it lists, and Relay
 * workers it owns. Retired workers are over and do not count.
 */
export function monitoredAgents(
  chat: OrchestrationChat | undefined,
  runs: readonly DesktopRun[],
): number {
  const id = chat && conversationId(chat);
  if (!chat || !id) return 0;
  const listed = new Set(chat.workers ?? []);
  const retired = new Set(chat.retiredWorkers ?? []);
  let count = 0;
  for (const run of runs) {
    const runId = run.record.id;
    if (runId === id || retired.has(runId)) continue;
    const owned =
      listed.has(runId) ||
      (chat.conversationId !== undefined && run.relay?.conversationId === chat.conversationId);
    if (owned && isAtWork(runStatus(run))) count++;
  }
  return count;
}

export function agentActivity(working: boolean, monitoring: number): AgentActivity {
  if (working) return { kind: "working" };
  if (monitoring > 0) return { kind: "monitoring", agents: monitoring };
  return { kind: "idle" };
}

/** The activity in words, for its tooltip; nothing while idle. */
export function activityLabel(activity: AgentActivity): string | undefined {
  switch (activity.kind) {
    case "working":
      return "Working";
    case "monitoring":
      return `Monitoring ${activity.agents} ${activity.agents === 1 ? "agent" : "agents"}`;
    default:
      return undefined;
  }
}

/** Attributes that show the activity diamond; monitoring marks it so it can look calmer. */
export function activityAttributes(activity: AgentActivity): {
  "data-working"?: string;
  "data-activity"?: "working" | "monitoring";
} {
  return activity.kind === "idle" ? {} : { "data-working": "", "data-activity": activity.kind };
}

/** A row's tooltip: its activity first, then what else it already named (a handle's name). */
export function activityTooltip(
  activity: AgentActivity,
  rest: string | undefined,
): string | undefined {
  return [activityLabel(activity), rest].filter(Boolean).join(" · ") || undefined;
}
