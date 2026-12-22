import { describe, expect, it, vi } from "vitest";
import { renderChatRules, type SavedChat } from "../bridge/index.js";
import { savedChatOf, takeSavedChat } from "./chat-saved.js";
import { type ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";
import {
  noteDirectMessage,
  reopenOwner,
  takeDirectNotes,
  workstreamChats,
} from "./host-workstreams.js";

const id = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10";
const coordinator = () =>
  new ConversationCoordinator({
    directory: () => "/project",
    view: () => undefined,
    closing: () => false,
    changed: () => {},
    formatUpdates: JSON.stringify,
    deliver: () => Promise.resolve(true),
    mail: () => ({}) as never,
  });
function owner() {
  const conversations = coordinator();
  const session = conversations.create();
  session.workstream = { id };
  return { conversations, session };
}

describe("a workstream's Work Owner", () => {
  it("hears once, in its next turn, what the person told a subagent", () => {
    const { conversations, session } = owner();
    const tell = (generation: number | undefined) =>
      noteDirectMessage(conversations.sessions, generation, "claude-1", "Use blue");
    expect(tell(-1)).toBeUndefined();
    expect(tell(session.chatGeneration)).toBe(session);
    // The same turn may build its context more than once.
    for (let build = 0; build < 2; build++)
      expect(
        renderChatRules({ workstream: { id }, directNotes: takeDirectNotes(session, 4) }),
      ).toContain('{"subagent":"claude-1","text":"Use blue"}');
    expect(takeDirectNotes(session, 5)).toEqual([]);
    expect(renderChatRules({ workstream: { id }, directNotes: [] })).not.toContain("Direct");
  });

  it("says nothing for a plain chat's subagent", () => {
    const { conversations, session } = owner();
    session.workstream = undefined;
    noteDirectMessage(conversations.sessions, session.chatGeneration, "claude-1", "Hi");
    expect(session.directNotes).toEqual([]);
  });

  it("keeps its workstream and unheard messages across a restart", () => {
    const { conversations, session } = owner();
    noteDirectMessage(conversations.sessions, session.chatGeneration, "claude-1", "Use blue");
    const saved: SavedChat = savedChatOf(session, {
      directoryId: id,
      runId: "claude-0",
      provider: "claude",
      commandHash: "a".repeat(64),
    });
    const restored = coordinator().create();
    takeSavedChat(restored, saved);
    expect(restored.workstream).toEqual({ id });
    expect(restored.directNotes).toEqual([{ runId: "claude-1", text: "Use blue" }]);
  });

  it("is the one the workstream already has, opened again", async () => {
    const { conversations, session } = owner();
    session.archived = true;
    conversations.create();
    const save = vi.fn(async () => undefined);
    expect(await reopenOwner(conversations, id, save)).toBe(session);
    expect(session.archived).toBe(false);
    expect(conversations.current).toBe(session);
    expect(await reopenOwner(conversations, "other", save)).toBeUndefined();
  });

  it("closes and stops everything it started when archived", async () => {
    const { conversations, session } = owner();
    const stopWorkers = vi.fn(async () => undefined);
    const closeMcpGateway = vi.fn(async (_session: ChatSession) => undefined);
    const saved: boolean[] = [];
    const chats = workstreamChats(
      {
        withProject: (_id: string, run: () => Promise<unknown>) => run(),
        exclusive: (run: () => Promise<unknown>) => run(),
        projects: {
          byId: () => ({}),
          run: (_owner: unknown, run: () => Promise<unknown>) => run(),
          current: { state: { conversations } },
        },
        chatTools: { stopWorkers },
        changed: vi.fn(),
      } as never,
      {
        saveChat: async (chat) => {
          saved.push(chat.archived);
        },
        closeMcpGateway,
      },
    );
    await chats.archived("p", id);
    expect(saved).toEqual([true]);
    expect(stopWorkers).toHaveBeenCalledWith(session);
    expect(closeMcpGateway).toHaveBeenCalledWith(session);
    stopWorkers.mockRejectedValueOnce(new Error("busy"));
    await expect(chats.archived("p", id)).rejects.toThrow("could not be stopped");
  });
});
