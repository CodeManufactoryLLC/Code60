import { expect, it, vi } from "vitest";
import { workOwnerCards } from "../src/application/assistant-changes.js";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { HostChatTools, type HostChatToolsPorts } from "../src/application/host-chat-tools.js";
import { answerChatCard } from "../src/application/option-card-actions.js";
import type { AssistantChangeCard, DecisionRef } from "../src/bridge/index.js";

/** What answering a card gives the chat: the text for the agent and the decision it answers. */
const answered = (text: string, outcome: DecisionRef["outcome"] = "approved") => ({
  text,
  decision: { id: "c", kind: "assistant-change" as const, title: "Create assistant N", outcome },
});

// A project chat's call of an assistant tool: only a campaign's Work Owner gets through, and
// its campaign, provider and model come from its own session, never from the call.

function harness() {
  const workOwnerAssistantTool = vi.fn(async () => ({ status: "waiting" }));
  const ports = {
    projects: {
      current: {
        state: { conversations: { assertCurrent() {} }, workspace: { dir: "/repo" } },
      },
      databaseEpoch: 1,
    },
    assistants: () => ({ workOwnerAssistantTool }),
  } as unknown as HostChatToolsPorts;
  const tools = new HostChatTools(ports);
  const call = (session: Partial<ChatSession>, args: unknown = {}) =>
    tools.callChatTool("code60_change_assistant", args, session as ChatSession);
  return { call, workOwnerAssistantTool };
}

const run = {
  agent: "codex",
  sessionState: { settings: { controls: [{ category: "model", currentValue: "gpt-5" }] } },
};

it("passes a Work Owner's call on for its own campaign, with its provider and model", async () => {
  const { call, workOwnerAssistantTool } = harness();
  const args = { action: "create", name: "N", instructions: "n", campaign: "other" };
  expect(await call({ campaign: { id: "w" }, run } as unknown as ChatSession, args)).toEqual({
    status: "waiting",
  });
  expect(workOwnerAssistantTool).toHaveBeenCalledWith("w", "code60_change_assistant", args, {
    provider: "codex",
    model: "gpt-5",
  });
});

it("refuses a project chat outside a campaign, and a revoked Work Owner", async () => {
  const { call, workOwnerAssistantTool } = harness();
  await expect(call({})).rejects.toThrow("Only a campaign's Work Owner can use this tool.");
  await expect(
    call({ campaign: { id: "w" }, revoked: true } as unknown as ChatSession),
  ).rejects.toThrow("Only a campaign's Work Owner can use this tool.");
  expect(workOwnerAssistantTool).not.toHaveBeenCalled();
});

it("answers an assistant card in a Work Owner's chat, and none outside a campaign", async () => {
  const answer = vi.fn(async () => answered("Declined: Create assistant N", "declined"));
  const send = vi.fn(async (text: string, _decision: DecisionRef) => text);
  const chat = (campaign?: { id: string }) => ({
    session: () => ({ campaign, run: { id: "r" } }) as never,
    changes: { answer },
    send,
  });
  const request = {
    type: "answer-assistant-change" as const,
    id: "r",
    cardId: "c",
    confirmed: false,
  };
  expect(await answerChatCard(request, chat({ id: "w" }))).toContain("Declined");
  expect(answer).toHaveBeenCalledWith("campaign:w", "c", false);
  // The decision goes with the text, so the chat sends it as an answer on a card.
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "Declined: Create assistant N",
    expect.objectContaining({ id: "c", kind: "assistant-change", outcome: "declined" }),
  );
  await expect(answerChatCard(request, chat())).rejects.toThrow(
    "This chat has no assistant cards.",
  );
  expect(send).toHaveBeenCalledTimes(1);
});

it("shows and answers a campaign's cards only in its current Work Owner chat", async () => {
  const card = { id: "c" } as AssistantChangeCard;
  const changes = { cards: vi.fn(() => [card]), answer: vi.fn(async () => answered("Confirmed")) };
  const campaign = { id: "w" };
  expect(workOwnerCards({ campaign, archived: false, revoked: false }, changes)).toEqual([card]);
  expect(changes.cards).toHaveBeenCalledWith("campaign:w");
  for (const earlier of [
    { campaign, archived: true, revoked: false },
    { campaign, archived: false, revoked: true },
    { campaign: undefined, archived: false, revoked: false },
  ])
    expect(workOwnerCards(earlier, changes)).toEqual([]);

  const send = vi.fn(async (text: string, _decision: DecisionRef) => text);
  const request = {
    type: "answer-assistant-change" as const,
    id: "r",
    cardId: "c",
    confirmed: true,
  };
  await expect(
    answerChatCard(request, {
      session: () => ({ campaign, archived: true, revoked: false, run: { id: "r" } }) as never,
      changes,
      send,
    }),
  ).rejects.toThrow("This chat has no assistant cards.");
  expect(changes.answer).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("refuses an answer from a run that is no longer the chat's current one", async () => {
  const answer = vi.fn(async () => answered("Confirmed"));
  const send = vi.fn(async (text: string, _decision: DecisionRef) => text);
  const chat = {
    session: () =>
      ({ campaign: { id: "w" }, archived: false, revoked: false, run: { id: "new" } }) as never,
    changes: { answer },
    send,
  };
  const request = { type: "answer-assistant-change" as const, cardId: "c", confirmed: true };
  await expect(answerChatCard({ ...request, id: "old" }, chat)).rejects.toThrow(
    "This orchestration chat is no longer current",
  );
  expect(answer).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  await answerChatCard({ ...request, id: "new" }, chat);
  expect(answer).toHaveBeenCalledWith("campaign:w", "c", true);
});
