import { describe, expect, it } from "vitest";
import {
  RETAINED_TRANSCRIPTS,
  releaseTranscript,
  transcriptsToRelease,
} from "./chat-transcripts.js";
import { ChatSession } from "./conversation-coordinator.js";

function chat(selectedAt: number, archived = false): ChatSession {
  const session = new ChatSession(selectedAt);
  session.selectedAt = selectedAt;
  session.archived = archived;
  return session;
}

describe("chat transcript release", () => {
  it("frees every archived transcript and read ones beyond the most recently opened", () => {
    const current = chat(100);
    const read = [1, 5, 3, 4, 2].map((at) => chat(at));
    const archived = chat(50, true);
    const kept = chat(0);
    const released = transcriptsToRelease(
      [current, ...read, archived, kept],
      current,
      (session) => session !== kept,
    );
    expect(released[0]).toBe(archived);
    expect(released.slice(1).map((session) => session.selectedAt)).toEqual([2, 1]);
    expect(read.length - (released.length - 1)).toBe(RETAINED_TRANSCRIPTS);
    expect(released).not.toContain(current);
    expect(released).not.toContain(kept);
  });

  it("keeps the newest revision views saw so a reload does not repeat it", () => {
    const session = chat(1);
    session.historyLoaded = true;
    session.chatEvents = [
      { revision: 4, event: { type: "status", runId: "r", at: "", status: "idle" } },
      { revision: 9, event: { type: "status", runId: "r", at: "", status: "idle" } },
    ];
    session.chatPending = [...session.chatEvents];
    releaseTranscript(session);
    expect(session).toMatchObject({
      chatEvents: [],
      chatPending: [],
      historyLoaded: false,
      releasedRevision: 9,
    });
    releaseTranscript(session);
    expect(session.releasedRevision).toBe(9);
  });
});
