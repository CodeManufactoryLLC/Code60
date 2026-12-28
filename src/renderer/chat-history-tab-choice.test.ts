import { expect, it, vi } from "vitest";
import { historyTabChoice, watchTabChoices } from "./chat-history-panel.js";

const item = (kind: string, id: string) => ({
  getAttribute: (name: string) =>
    ({ "data-command-item": kind, "data-command-item-id": id })[name] ?? null,
});
const campaignRow = (click = vi.fn()) => ({
  getAttribute: (name: string) => (name === "data-chat-tab-choice" ? "" : null),
  click,
});
const event = (
  type: string,
  path: unknown[],
  extra: { button?: number; metaKey?: boolean; ctrlKey?: boolean } = {},
) => ({
  type,
  button: extra.button ?? 0,
  metaKey: extra.metaKey ?? false,
  ctrlKey: extra.ctrlKey ?? false,
  composedPath: () => path as EventTarget[],
});
const chat = [{}, item("conversation", "chat-1"), { nodeType: 9 }];

it("identifies preview, keep and new-tab choices on chat history items", () => {
  expect(historyTabChoice(event("click", chat))).toEqual({
    how: undefined,
    id: "chat-1",
    open: false,
  });
  expect(historyTabChoice(event("dblclick", chat))).toEqual({
    how: "keep",
    id: "chat-1",
    open: false,
  });
  expect(historyTabChoice(event("click", chat, { metaKey: true }))).toEqual({
    how: "new",
    id: "chat-1",
    open: false,
  });
  expect(historyTabChoice(event("click", chat, { ctrlKey: true }))).toEqual({
    how: "new",
    id: "chat-1",
    open: false,
  });
  // Only a middle click opens the chat itself: the history ignores that button.
  expect(historyTabChoice(event("auxclick", chat, { button: 1 }))).toEqual({
    how: "new",
    id: "chat-1",
    open: true,
  });
  expect(historyTabChoice(event("auxclick", chat, { button: 2 }))).toBeUndefined();
});

it("identifies preview, keep and new-tab choices on campaign chat rows", () => {
  const click = vi.fn();
  const row = [{}, campaignRow(click)];
  expect(historyTabChoice(event("click", row))).toEqual({ how: undefined, id: "", open: false });
  expect(historyTabChoice(event("dblclick", row))).toEqual({ how: "keep", id: "", open: false });
  const middle = historyTabChoice(event("auxclick", row, { button: 1 }));
  expect(middle).toMatchObject({ how: "new", id: "", open: true });
  middle?.trigger?.();
  expect(click).toHaveBeenCalledOnce();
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
    listeners.get(type)?.(event(type, path, { button }) as unknown as Event);
  send("click", chat);
  send("dblclick", chat);
  send("auxclick", chat, 1);
  send("click", [{}]);
  const trigger = vi.fn();
  send("auxclick", [{}, campaignRow(trigger)], 1);
  expect(choose.mock.calls).toEqual([
    [undefined, "chat-1"],
    ["keep", "chat-1"],
    ["new", "chat-1"],
    ["new", ""],
  ]);
  expect(open.mock.calls).toEqual([["chat-1"]]);
  expect(trigger).toHaveBeenCalledOnce();
  stop();
  send("click", chat);
  expect(choose).toHaveBeenCalledTimes(4);
});
