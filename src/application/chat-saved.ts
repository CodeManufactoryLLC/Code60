import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { SavedChat } from "../bridge/index.js";
import type { ChatSession } from "./conversation-coordinator.js";
import { restoreQueue, savedQueue } from "./message-queue.js";

type Identity = Pick<SavedChat, "directoryId" | "runId" | "provider" | "commandHash">;

/** What a project chat's file keeps of its session. */
export function savedChatOf(session: ChatSession, identity: Identity): SavedChat {
  const queue = savedQueue(session);
  return {
    // Format 3 holds everything format 2 does, and the time an archived chat was archived.
    format:
      session.archived && session.archivedAt
        ? 3
        : queue.some((item) => item.images?.length)
          ? 2
          : 1,
    ...identity,
    ...(session.title === undefined ? {} : { title: session.title }),
    ...(session.title && session.titleSource ? { titleSource: session.titleSource } : {}),
    archived: session.archived,
    ...(session.archived && session.archivedAt ? { archivedAt: session.archivedAt } : {}),
    selectedAt: session.selectedAt,
    tasks: session.tasks,
    ...(session.taskId ? { taskId: session.taskId } : {}),
    ...(session.retiredWorkers.size
      ? { retiredWorkers: [...session.retiredWorkers].slice(-10_000) }
      : {}),
    ...(session.integration ? { integration: session.integration } : {}),
    ...(session.campaign ? { campaign: session.campaign } : {}),
    ...(session.handle ? { handle: session.handle } : {}),
    ...(session.directNotes.length ? { directNotes: session.directNotes } : {}),
    ...(queue.length ? { queue } : {}),
  };
}

/**
 * Whether a saved chat is closed. A chat of a spec or workflow an earlier Code60 had starts
 * closed, so those do not fill the chat list; opened again, it is saved as an ordinary chat.
 */
export const savedArchived = (saved: SavedChat): boolean =>
  saved.archived || saved.spec !== undefined || saved.workflow !== undefined;

/** Archives or restores a chat. An archived one keeps when it was archived; a restored one not. */
export function setArchived(
  session: Pick<ChatSession, "archived" | "archivedAt">,
  archived: boolean,
  at = Date.now(),
): void {
  session.archived = archived;
  session.archivedAt = archived ? at : undefined;
}

/** Builds a `SavedChat` from a live session and its provider command. */
export function buildSavedChat(
  session: ChatSession,
  runId: string,
  provider: string,
  commandHash?: string,
  command?: readonly string[],
): SavedChat {
  return savedChatOf(session, {
    directoryId: basename(session.chatDirectory ?? ""),
    runId,
    provider,
    commandHash:
      commandHash ??
      session.saved?.commandHash ??
      createHash("sha256").update(JSON.stringify(command)).digest("hex"),
  });
}

/** Takes a saved chat's file into its new session. */
export function takeSavedChat(session: ChatSession, saved: SavedChat): void {
  session.saved = saved;
  session.title = saved.title;
  // A title saved before sources were recorded may be a person's rename, so protect it.
  session.titleSource = saved.titleSource ?? (saved.title ? "person" : undefined);
  session.archived = savedArchived(saved);
  session.archivedAt = saved.archivedAt;
  // Drop what chats saved with a tactic still carry.
  session.tasks = saved.tasks.map(({ tactic: _tactic, cleared: _cleared, ...task }) => task);
  for (const id of saved.retiredWorkers ?? []) session.retiredWorkers.add(id);
  session.taskId = saved.taskId;
  session.campaign = saved.campaign;
  session.handle = saved.handle;
  session.directNotes = saved.directNotes ?? [];
  session.integration = saved.integration;
  session.selectedAt = saved.selectedAt;
  session.restored = true;
  session.updatesPaused = true;
  restoreQueue(session, saved.queue);
}
