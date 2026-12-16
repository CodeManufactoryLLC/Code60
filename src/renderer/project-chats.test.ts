import { describe, expect, it, vi } from "vitest";
import type { OrchestrationChat, Snapshot } from "../bridge/index.js";
import { projectChatList, projectChatsApi } from "./project-chats.js";

const stored = "01900000-0000-4000-8000-000000000010";
const instance = "01900000-0000-4000-8000-000000000110";
const chat = (id: string, extra: Partial<OrchestrationChat> = {}) =>
  ({ kind: "project", projectId: instance, run: { id }, ...extra }) as OrchestrationChat;
const snapshot = (chats: OrchestrationChat[], loaded = true) =>
  ({
    chats,
    knownProjects: [
      {
        id: stored,
        path: "/code/app",
        openedAt: "2026-12-01T00:00:00.000Z",
        ...(loaded
          ? { instanceId: instance, loaded: { active: true, chatIds: [], workerIds: [] } }
          : {}),
      },
    ],
  }) as unknown as Pick<Snapshot, "chats" | "knownProjects">;

describe("a project's chats", () => {
  it("lists the open project's chats as the chat history names them, without archived ones", () => {
    const chats = [
      chat("run-1"),
      chat("run-2", { title: "Fix login" }),
      chat("run-3", { archived: true }),
      chat("other", { projectId: "another" }),
      { kind: "relay", conversationId: "relay" } as OrchestrationChat,
    ];
    expect(projectChatList(snapshot(chats), stored)).toEqual([
      { id: "run-1", title: "Chat 1" },
      { id: "run-2", title: "Fix login" },
    ]);
    expect(projectChatList(snapshot([]), stored)).toEqual([]);
  });

  it("has no list for a project that is not open", () => {
    expect(projectChatList(snapshot([chat("run-1")], false), stored)).toBeUndefined();
    expect(projectChatList(snapshot([chat("run-1")]), "unknown")).toBeUndefined();
  });

  it("lists and opens through the window, and is absent outside the app shell", () => {
    expect(projectChatsApi(snapshot([]), undefined)).toBeUndefined();
    const open = vi.fn();
    const api = projectChatsApi(snapshot([chat("run-1")]), open);
    expect(api?.list(stored)).toEqual([{ id: "run-1", title: "Chat 1" }]);
    api?.open("run-1");
    expect(open).toHaveBeenCalledWith("run-1");
  });
});
