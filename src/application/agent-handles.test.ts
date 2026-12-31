import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentHandle } from "../bridge/index.js";
import { assignAgentHandle, backfillChatHandles, ensureChatHandle } from "./agent-handles.js";
import { buildSavedChat, takeSavedChat } from "./chat-saved.js";
import { ChatSession } from "./conversation-coordinator.js";
import type { Projects } from "./host-project-state.js";

describe("assignAgentHandle", () => {
  it("avoids collisions across loaded project chats, project workers, and Relay workers", () => {
    const chatHandle: AgentHandle = {
      name: "humble-dragonfly",
      animal: "dragonfly",
      color: "red",
    };
    const workerHandle: AgentHandle = {
      name: "calm-fox",
      animal: "fox",
      color: "blue",
    };
    const relayWorkerHandle: AgentHandle = {
      name: "wise-swan",
      animal: "swan",
      color: "green",
    };

    const projects = {
      all: () => [
        {
          state: {
            conversations: { sessions: [{ handle: chatHandle }] },
            history: [{ record: { handle: workerHandle } }],
          },
        },
      ],
    } as unknown as Projects;

    const relay = {
      workerSnapshot: () => ({
        runs: [{ record: { handle: relayWorkerHandle } }],
      }),
    } as unknown as Parameters<typeof assignAgentHandle>[1];

    const assigned = assignAgentHandle(projects, relay);
    expect(assigned).not.toEqual(chatHandle);
    expect(assigned).not.toEqual(workerHandle);
    expect(assigned).not.toEqual(relayWorkerHandle);
  });

  describe("with side chats", () => {
    afterEach(() => vi.restoreAllMocks());

    it("never gives out a handle a side chat holds, open or archived", () => {
      // The same draw each time, so the handle a side chat holds is the next one drawn.
      vi.spyOn(Math, "random").mockReturnValue(0);
      const projects = { all: () => [] } as unknown as Projects;
      const none = { workerSnapshot: () => ({ runs: [] }), summaries: () => [] };
      const held = assignAgentHandle(projects, none as never);
      const relay = {
        workerSnapshot: () => ({ runs: [] }),
        summaries: () => [
          { kind: "side", agentHandle: held, archived: true },
          // An assistant's handle is of another kind and takes none of these.
          { handle: { name: "bold-arrow", shape: "arrow", color: "red" } },
        ],
      };
      expect(assignAgentHandle(projects, relay as never)).not.toEqual(held);
    });
  });
});

it("assigns campaign Main Chat a handle once and backfills earlier saved owners", () => {
  const fresh = new ChatSession(1);
  fresh.campaign = { id: "campaign" };
  const old = new ChatSession(2);
  old.campaign = { id: "older" };
  old.saved = buildSavedChat(old, "older-owner", "codex", "hash");
  const current = { state: { conversations: { sessions: [fresh, old] }, history: [] } };
  const projects = { current, all: () => [current] } as unknown as Projects;
  expect(ensureChatHandle(fresh, projects)).toBe(true);
  const first = fresh.handle;
  expect(first?.animal).toBeTruthy();
  expect(ensureChatHandle(fresh, projects)).toBe(false);
  expect(fresh.handle).toEqual(first);

  const saved: ReturnType<typeof buildSavedChat>[] = [];
  const save = async (session: ChatSession) => {
    saved.push(buildSavedChat(session, "older-owner", "codex", "hash"));
  };
  backfillChatHandles(projects, undefined, save);
  backfillChatHandles(projects, undefined, save);
  expect(saved).toHaveLength(1);
  const restored = new ChatSession(3);
  const [record] = saved;
  if (!record) throw new Error("Missing saved owner");
  takeSavedChat(restored, record);
  expect(restored.campaign).toEqual(old.campaign);
  expect(restored.handle?.animal).toBeTruthy();
  expect(restored.handle).not.toEqual(first);
  expect(ensureChatHandle(restored, projects)).toBe(false);
  expect(restored.handle).toEqual(old.handle);
});
