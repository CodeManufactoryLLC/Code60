import { type AgentHandle, generateAgentHandle } from "../bridge/index.js";
import type { ApplicationAgents } from "./application-agents.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { Projects } from "./host-project-state.js";

/** What handle assignment reads of Relay and the assistants: their workers and the side chats. */
type HandleHolders = Pick<ApplicationAgents, "workerSnapshot"> &
  Partial<Pick<ApplicationAgents, "summaries">>;

/**
 * Collects every handle currently assigned to loaded project chats, project workers,
 * Relay/Custom Assistant workers and campaign side chats (archived ones too), then generates
 * the next unused handle.
 */
export function assignAgentHandle(projects: Projects, relay?: HandleHolders): AgentHandle {
  const used: AgentHandle[] = [];
  for (const owner of projects.all()) {
    for (const session of owner.state.conversations.sessions) {
      if (session.handle) used.push(session.handle);
    }
    for (const run of owner.state.history) {
      if (run.record.handle) used.push(run.record.handle);
    }
  }
  for (const run of relay?.workerSnapshot(true)?.runs ?? []) {
    if (run.record.handle) used.push(run.record.handle);
  }
  for (const agent of relay?.summaries?.() ?? []) {
    if (agent.agentHandle) used.push(agent.agentHandle);
  }
  return generateAgentHandle(used);
}

/** Assigns a handle to a regular project chat (excluding campaigns) if it does not have one. */
export function ensureChatHandle(
  session: ChatSession,
  projects: Projects,
  relay?: HandleHolders,
): boolean {
  if (session.handle || session.campaign) return false;
  session.handle = assignAgentHandle(projects, relay);
  return true;
}

/** Backfills handles for regular project chats restored from disk without one. */
export function backfillChatHandles(
  projects: Projects,
  relay: HandleHolders | undefined,
  save: (session: ChatSession) => Promise<void>,
): void {
  for (const session of projects.current.state.conversations.sessions) {
    if (session.saved && ensureChatHandle(session, projects, relay)) {
      void save(session).catch(() => {});
    }
  }
}
