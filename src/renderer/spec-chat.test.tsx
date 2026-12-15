import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../bridge/index.js";
import { type SpecChatContext, specChat } from "./spec-chat.js";

const specChatOf = (status: string) =>
  ({
    kind: "project",
    projectId: "p",
    spec: { id: "s" },
    conversationId: "spec-conv",
    run: { id: "spec-run", status, pending: [] },
  }) as unknown as OrchestrationChat;

const context = (chat: OrchestrationChat | undefined) => {
  const chats = chat ? [chat] : [];
  const ask = { showAssistant: vi.fn() };
  const navigation = { chatAction: vi.fn(async () => true), pending: false };
  const api = { orchestrationChatAction: vi.fn(async () => ({})) };
  return {
    ask,
    navigation,
    api,
    context: {
      api,
      state: { snapshot: { chat: chat ?? { kind: "relay" }, chats }, chatEventsByRun: {} },
      navigation,
      ask,
    } as unknown as SpecChatContext,
  };
};

describe("specChat in the Ask drawer", () => {
  it("starts a spec's chat and shows it in the drawer", async () => {
    const shown = context(undefined);
    await specChat(shown.context, true).start("p", "s");
    expect(shown.navigation.chatAction).toHaveBeenCalledWith(
      { type: "new", projectId: "p", spec: { id: "s" } },
      { stayOnPage: true },
    );
    expect(shown.ask.showAssistant).toHaveBeenCalledOnce();
  });

  it("shows a spec's chat that already exists instead of starting another", async () => {
    const shown = context(specChatOf("idle"));
    await specChat(shown.context, true).start("p", "s");
    expect(shown.navigation.chatAction).not.toHaveBeenCalled();
    expect(shown.ask.showAssistant).toHaveBeenCalledOnce();
  });

  it("says so when the chat could not start, and leaves the drawer alone", async () => {
    const shown = context(undefined);
    shown.navigation.chatAction.mockResolvedValue(false);
    await expect(specChat(shown.context, true).start("p", undefined)).rejects.toThrow(
      "Code60 could not start the chat.",
    );
    expect(shown.ask.showAssistant).not.toHaveBeenCalled();
  });

  it("shows the drawer once a step request is sent, for its reply", async () => {
    const shown = context(specChatOf("idle"));
    await specChat(shown.context, true).send("p", "s", "Write the design.");
    expect(shown.api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "send",
      id: "spec-run",
      text: "Write the design.",
    });
    expect(shown.ask.showAssistant).toHaveBeenCalledOnce();
  });

  it("renders the spec assistant into the drawer only, nothing in the page", () => {
    const shown = context(specChatOf("idle"));
    expect(renderToStaticMarkup(<>{specChat(shown.context, true).bar("p", "s")}</>)).toBe("");
  });
});
