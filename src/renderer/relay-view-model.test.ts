import { describe, expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../bridge/index.js";
import {
  askRelayChat,
  connectedProviders,
  focusRelayLater,
  openingFocus,
  RELAY_VIEW_ID,
} from "./relay-view-model.js";

const chat = (fields: Partial<OrchestrationChat>) => fields as OrchestrationChat;

describe("askRelayChat", () => {
  it("picks the built-in Relay chat, not a Custom Assistant or project chat", () => {
    const relay = chat({ kind: "relay", conversationId: "relay" });
    const custom = chat({ kind: "relay", conversationId: "custom", customAgentId: "a" });
    const project = chat({ kind: "project", conversationId: "p" } as never);
    expect(askRelayChat([project, custom, relay])).toBe(relay);
    expect(askRelayChat([project, custom])).toBeUndefined();
  });
});

describe("connectedProviders", () => {
  it("lists enabled providers with their names and logos, falling back to the id", () => {
    expect(connectedProviders(undefined)).toEqual([]);
    expect(connectedProviders({ enabled: [], providers: [] })).toEqual([]);
    expect(
      connectedProviders({
        enabled: ["claude", "other"],
        providers: [{ id: "claude", name: "Claude", logo: "anthropic" }] as never,
      }),
    ).toEqual([
      { id: "claude", name: "Claude", logo: "anthropic" },
      { id: "other", name: "other", logo: "other" },
    ]);
  });
});

describe("focus", () => {
  const focusable = () => ({ focus: vi.fn() });

  it("focuses the message box when it takes text, else the view", () => {
    const textarea = focusable();
    const root = { ...focusable(), querySelector: vi.fn(() => textarea) };
    expect(openingFocus(root)).toBe(textarea);
    expect(root.querySelector).toHaveBeenCalledWith("textarea:not([disabled])");
    const empty = { ...focusable(), querySelector: () => null };
    expect(openingFocus(empty)).toBe(empty);
  });

  it("moves focus to the message box later, without scrolling, unless cancelled", () => {
    const textarea = focusable();
    const root = { ...focusable(), querySelector: () => textarea };
    const runs: (() => void)[] = [];
    const later = (run: () => void) => {
      runs.push(run);
    };
    focusRelayLater(() => root, later);
    expect(textarea.focus).not.toHaveBeenCalled();
    runs[0]?.();
    expect(textarea.focus).toHaveBeenCalledWith({ preventScroll: true });
    // Cancelled before it runs, or with the view gone, it focuses nothing.
    const cancelled = focusable();
    const stop = focusRelayLater(() => ({ ...focusable(), querySelector: () => cancelled }), later);
    stop();
    runs[1]?.();
    expect(cancelled.focus).not.toHaveBeenCalled();
    focusRelayLater(() => null, later);
    runs[2]?.();
  });
});

describe("RELAY_VIEW_ID", () => {
  it("names the Relay view, never the old drawer", () => {
    expect(RELAY_VIEW_ID).toBe("relay-view");
  });
});
