import { expect, it } from "vitest";
import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import {
  builtinRelayId,
  canOpenChat,
  hasConversationRun,
  isSelectedConversation,
  projectChat,
} from "./chats.js";

const relay = { kind: "relay", directory: null, conversationId: "relay" } as OrchestrationChat;
const a = { ...relay, customAgentId: "a", conversationId: "a-chat" };
const b = { ...relay, customAgentId: "b", conversationId: "b-chat" };
it("persists read state only for a run identity, not an application's startup address", () => {
  expect(hasConversationRun([relay], [], undefined)).toBe(false);
  expect(hasConversationRun([relay], [], relay.conversationId)).toBe(false);
  const live = { ...relay, run: { id: "relay-run" } } as OrchestrationChat;
  expect(hasConversationRun([live], [], "relay-run")).toBe(true);
  expect(hasConversationRun([live], [], relay.conversationId)).toBe(false);
  const worker = { record: { id: "worker" } } as DesktopRun;
  expect(hasConversationRun([live], [worker], "worker")).toBe(true);
  expect(hasConversationRun([live], [worker], "missing")).toBe(false);
});
it("enables Relay navigation only after the built-in owner has an address", () => {
  expect(builtinRelayId([])).toBeUndefined();
  expect(builtinRelayId([a, b])).toBeUndefined();
  const { conversationId: _, ...disconnected } = relay;
  expect(builtinRelayId([disconnected, a])).toBeUndefined();
  expect(builtinRelayId([a, relay, b])).toBe("relay");
});
it.each([relay, a, b])("activates only the selected application conversation", (selected) => {
  expect([relay, a, b].filter((chat) => isSelectedConversation(chat, selected))).toEqual([
    selected,
  ]);
});
it("keeps disconnected application owners separate and preserves project path selection", () => {
  const { conversationId: aId, ...disconnectedA } = a;
  const { conversationId: bId, ...disconnectedB } = b;
  expect(aId).not.toBe(bId);
  expect(isSelectedConversation(disconnectedA, disconnectedB)).toBe(false);
  const project = { kind: "project", directory: "/repo" } as OrchestrationChat;
  expect(isSelectedConversation(project, { ...project })).toBe(true);
  expect(isSelectedConversation(a, project)).toBe(false);
  expect(isSelectedConversation(project, b)).toBe(false);
  expect(isSelectedConversation({ ...project, directory: "/other" }, project)).toBe(false);
});

it("picks the chat that shows a project's run: that chat, the chat that started it, else the one opened last", () => {
  const chat = (id: string, extra: Partial<OrchestrationChat> = {}) =>
    ({ kind: "project", projectId: "a", run: { id, pending: [] }, ...extra }) as OrchestrationChat;
  const archived = chat("archived", { archived: true, workers: ["w"] });
  const first = chat("first");
  const owner = chat("owner", { workers: ["w"] });
  const elsewhere = chat("elsewhere", { projectId: "b", workers: ["w"] });
  const chats = [relay, archived, elsewhere, first, owner];
  expect(projectChat(chats, "a", "w")).toBe(owner);
  expect(projectChat(chats, "a", "owner")).toBe(owner);
  expect(projectChat(chats, "a", "unknown")).toBe(first);
  expect(projectChat(chats, "a")).toBe(first);
  expect(projectChat([relay, archived], "a", "w")).toBeUndefined();
  // With no run named, the chat opened most recently shows, as the project was left.
  const recent = chat("recent", { projectId: "a", selectedAt: 2 });
  expect(projectChat([first, recent, owner], "a")).toBe(recent);
  expect(
    projectChat([recent, chat("later", { projectId: "a", selectedAt: 3 })], "a")?.run?.id,
  ).toBe("later");
  expect(canOpenChat(archived, "archived")).toBe(false);
  expect(
    canOpenChat(
      chat("waiting", { archived: true, run: { id: "waiting", pending: [{}] } } as never),
      "waiting",
    ),
  ).toBe(true);
});
