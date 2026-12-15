import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../bridge/index.js";
import {
  relayStatus,
  type SpecChatContext,
  specChat,
  specPage,
  specPageLabel,
} from "./spec-chat.js";

const SPEC = "00000000-0000-4000-8000-000000000002";
const relayChat = (run: Record<string, unknown> | null = { status: "idle" }) =>
  ({
    kind: "relay",
    conversationId: "relay-conv",
    run: run && { id: "relay-run", pending: [], stopping: false, modeChanging: false, ...run },
  }) as unknown as OrchestrationChat;

const context = (relay: OrchestrationChat | undefined) => {
  const ask = { setOpen: vi.fn() };
  const api = { orchestrationChatAction: vi.fn(async () => ({})) };
  return {
    ask,
    api,
    context: {
      api,
      state: { snapshot: { chats: relay ? [relay] : [] }, chatEventsByRun: {} },
      ask,
    } as unknown as SpecChatContext,
  };
};

describe("the Specs page's one assistant", () => {
  it("names the spec, or a new one, by its project folder", () => {
    expect(specPage("/repo", SPEC)).toEqual({ kind: "spec", project: "/repo", specId: SPEC });
    expect(specPage("/repo", undefined)).toEqual({ kind: "spec", project: "/repo" });
    expect(specPageLabel("JSON output")).toBe("Spec: JSON output");
    expect(specPageLabel(undefined)).toBe("New spec");
  });

  it("is Relay, which takes a request while it works and waits only while it changes", () => {
    expect(relayStatus(undefined)).toBe("none");
    expect(relayStatus(relayChat(null))).toBe("none");
    expect(relayStatus(relayChat({ status: "running" }))).toBe("ready");
    expect(relayStatus(relayChat({ stopping: true }))).toBe("busy");
    expect(relayStatus(relayChat({ modeChanging: true }))).toBe("busy");
  });

  it("opens the drawer to start", async () => {
    const shown = context(relayChat());
    await specChat(shown.context, true).start("/repo", SPEC);
    expect(shown.ask.setOpen).toHaveBeenCalledWith(true);
    expect(shown.api.orchestrationChatAction).not.toHaveBeenCalled();
  });

  it("sends a step request to Relay with the spec as its page, and shows the reply", async () => {
    const shown = context(relayChat());
    await specChat(shown.context, true).send("/repo", SPEC, "Write the design.");
    expect(shown.api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "send",
      id: "relay-run",
      text: "Write the design.",
      page: { kind: "spec", project: "/repo", specId: SPEC },
    });
    expect(shown.ask.setOpen).toHaveBeenCalledWith(true);
  });

  it("refuses to send while Relay is not connected", async () => {
    const shown = context(undefined);
    await expect(specChat(shown.context, true).send("/repo", SPEC, "x")).rejects.toThrow(
      "Relay is not ready.",
    );
  });

  it("renders nothing in the page: the spec shows in the drawer", () => {
    const shown = context(relayChat());
    const bar = specChat(shown.context, true).bar("/repo", SPEC, { title: "T", actions: [] });
    expect(renderToStaticMarkup(<>{bar}</>)).toBe("");
  });
});
