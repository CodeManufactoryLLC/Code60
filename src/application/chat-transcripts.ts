import type { ChatSession } from "./conversation-coordinator.js";

/**
 * Restored chats that keep their loaded transcript in memory once no view shows them, most
 * recently opened first. Older ones reload from their saved files when opened again.
 */
export const RETAINED_TRANSCRIPTS = 3;

/**
 * The chats whose loaded transcripts to free (#677): every archived one, and read-only restored
 * ones beyond the few most recently opened. `releasable` says a chat has no live session, its
 * saved files hold everything and nobody is reading it. The current chat always stays loaded.
 */
export function transcriptsToRelease(
  sessions: readonly ChatSession[],
  current: ChatSession,
  releasable: (session: ChatSession) => boolean,
): ChatSession[] {
  const idle = sessions.filter((session) => session !== current && releasable(session));
  const read = idle
    .filter((session) => !session.archived)
    .sort((a, b) => b.selectedAt - a.selectedAt)
    .slice(RETAINED_TRANSCRIPTS);
  return [...idle.filter((session) => session.archived), ...read];
}

/** Frees a chat's loaded transcript; opening, sending or rewinding loads it again. */
export function releaseTranscript(session: ChatSession): void {
  // Reloaded events carry the newest revision a view could have, so a kept copy never repeats.
  session.releasedRevision = session.chatEvents.at(-1)?.revision ?? session.releasedRevision;
  session.chatEvents = [];
  session.chatPending = [];
  session.historyLoaded = false;
  session.activity.invalidate();
}
