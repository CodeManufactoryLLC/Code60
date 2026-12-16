import { describe, expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../bridge/index.js";
import {
  animationFrames,
  askFocusLifecycle,
  askRelayChat,
  closesOnEscape,
  connectedProviders,
  focusToReturn,
  openingFocus,
} from "./ask-drawer-model.js";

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

describe("closesOnEscape", () => {
  const target = (owner: string | null = null, expanded: string | null = null) => ({
    closest: (selector: string) => (owner && selector.includes(owner) ? {} : null),
    getAttribute: (name: string) => (name === "aria-expanded" ? expanded : null),
  });
  const pressed = { key: "Escape", defaultPrevented: false, target: target() };

  it("closes on a plain Escape in the drawer", () => {
    expect(closesOnEscape(pressed)).toBe(true);
    expect(closesOnEscape({ ...pressed, target: { closest: () => null } })).toBe(true);
  });

  it("leaves Escape to other keys, handled events, IME and controls that use it", () => {
    expect(closesOnEscape({ ...pressed, key: "Enter" })).toBe(false);
    expect(closesOnEscape({ ...pressed, defaultPrevented: true })).toBe(false);
    expect(closesOnEscape({ ...pressed, isComposing: true })).toBe(false);
    expect(closesOnEscape({ ...pressed, target: target("menu") })).toBe(false);
    expect(closesOnEscape({ ...pressed, target: target("listbox") })).toBe(false);
    expect(closesOnEscape({ ...pressed, target: target("dialog") })).toBe(false);
    expect(closesOnEscape({ ...pressed, target: target(null, "true") })).toBe(false);
    expect(closesOnEscape({ ...pressed, target: target(null, "false") })).toBe(true);
  });
});

describe("focus", () => {
  const focusable = (connected = true) => ({ focus: vi.fn(), isConnected: connected });

  it("returns focus only from inside the drawer, or when it was lost, to an element still shown", () => {
    const previous = focusable();
    const inside = {};
    const body = {};
    const inDrawer = (element: unknown) => element === inside;
    expect(focusToReturn(previous, inside, inDrawer, body)).toBe(previous);
    expect(focusToReturn(previous, body, inDrawer, body)).toBe(previous);
    expect(focusToReturn(previous, null, inDrawer, body)).toBe(previous);
    expect(focusToReturn(previous, {}, inDrawer, body)).toBeUndefined();
    expect(focusToReturn(focusable(false), inside, inDrawer, body)).toBeUndefined();
    expect(focusToReturn(null, inside, inDrawer, body)).toBeUndefined();
  });

  it("opens on the message box when it takes text, else on the drawer", () => {
    const textarea = focusable();
    const root = { ...focusable(), querySelector: vi.fn(() => textarea) };
    expect(openingFocus(root)).toBe(textarea);
    expect(root.querySelector).toHaveBeenCalledWith("textarea:not([disabled])");
    const empty = { ...focusable(), querySelector: () => null };
    expect(openingFocus(empty)).toBe(empty);
  });

  it("moves focus in on the next frame and back out on close", () => {
    const previous = focusable();
    const textarea = focusable();
    const page = { activeElement: previous as unknown, body: {} };
    const root = {
      ...focusable(),
      querySelector: () => textarea,
      contains: (element: unknown) => element === textarea,
    };
    const queued: (() => void)[] = [];
    const frames = {
      request: vi.fn((callback: () => void) => queued.push(callback)),
      cancel: vi.fn(),
    };
    const close = askFocusLifecycle(root, page, frames);
    expect(textarea.focus).not.toHaveBeenCalled();
    for (const callback of queued) callback();
    expect(textarea.focus).toHaveBeenCalled();
    page.activeElement = textarea;
    close();
    expect(frames.cancel).toHaveBeenCalledWith(1);
    expect(previous.focus).toHaveBeenCalled();
  });

  it("leaves focus alone when it already moved elsewhere", () => {
    const previous = focusable();
    const page = { activeElement: previous as unknown, body: {} };
    const root = { ...focusable(), querySelector: () => null, contains: () => false };
    const close = askFocusLifecycle(root, page, { request: () => 7, cancel: () => {} });
    page.activeElement = {};
    close();
    expect(previous.focus).not.toHaveBeenCalled();
  });
});

describe("animationFrames", () => {
  it("asks the browser for frames and cancels them", () => {
    const request = vi.fn(() => 7);
    const cancel = vi.fn();
    vi.stubGlobal("requestAnimationFrame", request);
    vi.stubGlobal("cancelAnimationFrame", cancel);
    try {
      const callback = () => {};
      expect(animationFrames.request(callback)).toBe(7);
      expect(request).toHaveBeenCalledWith(callback);
      animationFrames.cancel(7);
      expect(cancel).toHaveBeenCalledWith(7);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
