import { type AgentHandle, generateAgentHandle } from "../bridge/index.js";
import type { ApplicationAgents } from "./application-agents.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { Projects } from "./host-project-state.js";

/**
 * Collects every handle currently assigned to loaded project chats, project workers,
 * and Relay/Custom Assistant workers, then generates the next unused handle.
 */
export function assignAgentHandle(
  projects: Projects,
  relay?: Pick<ApplicationAgents, "workerSnapshot">,
): AgentHandle {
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
  return generateAgentHandle(used);
}

/** Assigns a handle to a regular project chat (excluding workstreams) if it does not have one. */
export function ensureChatHandle(
  session: ChatSession,
  projects: Projects,
  relay?: Pick<ApplicationAgents, "workerSnapshot">,
): boolean {
  if (session.handle || session.workstream) return false;
  session.handle = assignAgentHandle(projects, relay);
  return true;
}

/** Backfills handles for regular project chats restored from disk without one. */
export function backfillChatHandles(
  projects: Projects,
  relay: Pick<ApplicationAgents, "workerSnapshot"> | undefined,
  save: (session: ChatSession) => Promise<void>,
): void {
  for (const session of projects.current.state.conversations.sessions) {
    if (session.saved && ensureChatHandle(session, projects, relay)) {
      void save(session).catch(() => {});
    }
  }
}
