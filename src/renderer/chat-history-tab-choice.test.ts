import { expect, it, vi } from "vitest";
import { historyTabChoice, watchTabChoices } from "./chat-history-panel.js";

const item = (kind: string, id: string) => ({
  getAttribute: (name: string) =>
    ({ "data-command-item": kind, "data-command-item-id": id })[name] ?? null,
});
const event = (type: string, path: unknown[], button = 0) => ({
  type,
  button,
  composedPath: () => path as EventTarget[],
});
const chat = [{}, item("conversation", "chat-1"), { nodeType: 9 }];

it("identifies a clicked or middle-clicked chat, opening it itself only on middle-click", () => {
  expect(historyTabChoice(event("click", chat))).toEqual({ id: "chat-1", open: false });
  expect(historyTabChoice(event("dblclick", chat))).toBeUndefined();
  // Only a middle click opens the chat itself: the history ignores that button.
  expect(historyTabChoice(event("auxclick", chat, 1))).toEqual({ id: "chat-1", open: true });
  expect(historyTabChoice(event("auxclick", chat, 2))).toBeUndefined();
});

it("ignores clicks that are not on a chat", () => {
  expect(historyTabChoice(event("click", [{}, item("project", "p")]))).toBeUndefined();
  expect(historyTabChoice(event("click", []))).toBeUndefined();
});

it("reports choices while it watches the history, and opens a middle-clicked chat itself", () => {
  const listeners = new Map<string, (event: Event) => void>();
  const rail = {
    addEventListener: (type: string, listener: unknown) =>
      listeners.set(type, listener as (event: Event) => void),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const choose = vi.fn();
  const open = vi.fn();
  const stop = watchTabChoices(rail, choose, open);
  const send = (type: string, path: unknown[], button = 0) =>
    listeners.get(type)?.(event(type, path, button) as unknown as Event);
  send("click", chat);
  send("auxclick", chat, 1);
  send("click", [{}]);
  expect(choose.mock.calls).toEqual([["chat-1"], ["chat-1"]]);
  expect(open.mock.calls).toEqual([["chat-1"]]);
  stop();
  send("click", chat);
  expect(choose).toHaveBeenCalledTimes(2);
});
