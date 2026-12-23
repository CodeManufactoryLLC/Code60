import { expect, it } from "vitest";
import { historyTabChoice } from "./chat-history-panel.js";

const item = (kind: string, id: string) => ({
  getAttribute: (name: string) =>
    ({ "data-command-item": kind, "data-command-item-id": id })[name] ?? null,
});
const event = (
  type: string,
  path: unknown[],
  change: { button?: number; metaKey?: boolean; ctrlKey?: boolean } = {},
) => ({
  type,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  ...change,
  composedPath: () => path as EventTarget[],
});
const chat = [{}, item("conversation", "chat-1"), { nodeType: 9 }];

it("asks nothing of the tabs for a plain click on a chat", () => {
  expect(historyTabChoice(event("click", chat))).toEqual({
    how: undefined,
    id: "chat-1",
    open: false,
  });
});

it("keeps the tab on a double-click and opens a new one on a modified or middle click", () => {
  expect(historyTabChoice(event("dblclick", chat))?.how).toBe("keep");
  expect(historyTabChoice(event("click", chat, { metaKey: true }))?.how).toBe("new");
  expect(historyTabChoice(event("click", chat, { ctrlKey: true }))?.how).toBe("new");
  // Only a middle click opens the chat itself: the history ignores that button.
  expect(historyTabChoice(event("auxclick", chat, { button: 1 }))).toEqual({
    how: "new",
    id: "chat-1",
    open: true,
  });
  expect(historyTabChoice(event("auxclick", chat, { button: 2 }))).toBeUndefined();
});

it("ignores clicks that are not on a chat", () => {
  expect(historyTabChoice(event("click", [{}, item("project", "p")]))).toBeUndefined();
  expect(historyTabChoice(event("dblclick", []))).toBeUndefined();
});
