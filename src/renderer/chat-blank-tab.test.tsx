import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { blankTabChoices, ChatBlankTab } from "./chat-blank-tab.js";

const chat = (id: string) => ({ id, label: `Chat ${id}`, role: "orchestrator" as const });

it("offers the chats not open in a tab, up to a limit", () => {
  const list = ["a", "b", "c", "d"].map(chat);
  expect(blankTabChoices(list, new Set(["b"])).map(({ id }) => id)).toEqual(["a", "c", "d"]);
  expect(blankTabChoices(list, new Set(), 2).map(({ id }) => id)).toEqual(["a", "b"]);
});

it("lists only chats, never a chat's views", () => {
  const html = renderToStaticMarkup(<ChatBlankTab choices={[chat("a")]} onOpen={() => {}} />);
  expect(html).toContain('aria-label="New tab"');
  expect(html).toContain("Open a chat");
  expect(html).toContain(">Chat a</button>");
  expect(html).not.toMatch(/Open (Files|Changes|Memory Recall|Terminal)/);
  expect(renderToStaticMarkup(<ChatBlankTab choices={[]} onOpen={() => {}} />)).toContain(
    "Every chat is already open in a tab.",
  );
});
