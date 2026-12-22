import type { SavedChat } from "../bridge/index.js";
import type { ChatSession } from "./conversation-coordinator.js";
import { restoreQueue } from "./message-queue.js";

type Identity = Pick<SavedChat, "directoryId" | "runId" | "provider" | "commandHash">;

/** What a project chat's file keeps of its session. */
export function savedChatOf(session: ChatSession, identity: Identity): SavedChat {
  return {
    format: 1,
    ...identity,
    ...(session.title === undefined ? {} : { title: session.title }),
    ...(session.title && session.titleSource ? { titleSource: session.titleSource } : {}),
    archived: session.archived,
    selectedAt: session.selectedAt,
    tasks: session.tasks,
    ...(session.taskId ? { taskId: session.taskId } : {}),
    ...(session.retiredWorkers.size
      ? { retiredWorkers: [...session.retiredWorkers].slice(-10_000) }
      : {}),
    ...(session.integration ? { integration: session.integration } : {}),
    ...(session.spec ? { spec: session.spec } : {}),
    ...(session.workflow ? { workflow: session.workflow } : {}),
    ...(session.workstream ? { workstream: session.workstream } : {}),
    ...(session.directNotes.length ? { directNotes: session.directNotes } : {}),
    ...(session.queue.length ? { queue: session.queue } : {}),
  };
}

/** Takes a saved chat's file into its new session. */
export function takeSavedChat(session: ChatSession, saved: SavedChat): void {
  session.saved = saved;
  session.title = saved.title;
  // A title saved before sources were recorded may be a person's rename, so protect it.
  session.titleSource = saved.titleSource ?? (saved.title ? "person" : undefined);
  session.archived = saved.archived;
  // Drop what chats saved with a tactic still carry.
  session.tasks = saved.tasks.map(({ tactic: _tactic, cleared: _cleared, ...task }) => task);
  for (const id of saved.retiredWorkers ?? []) session.retiredWorkers.add(id);
  session.taskId = saved.taskId;
  session.spec = saved.spec;
  session.workflow = saved.workflow;
  session.workstream = saved.workstream;
  session.directNotes = saved.directNotes ?? [];
  session.integration = saved.integration;
  session.selectedAt = saved.selectedAt;
  session.restored = true;
  session.updatesPaused = true;
  restoreQueue(session, saved.queue);
}
