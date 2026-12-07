import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { OrchestrationChat, RelayHistoryMessage, RelayHistoryPage } from "../bridge/index.js";
import {
  canLoadOlder,
  emptyScrollback,
  keptScrollTop,
  nearTop,
  prependPage,
  scrollbackItems,
  scrollbackKey,
  scrollbackStatus,
} from "./relay-scrollback.js";
import { activitySummary, SavedMessage } from "./saved-message.js";

const message = (id: string, text = id, extra: Partial<RelayHistoryMessage> = {}) => ({
  id,
  role: "human" as const,
  at: "2026-12-05T09:00:00.000Z",
  text,
  ...extra,
});
const page = (messages: RelayHistoryMessage[], cursor: string | null): RelayHistoryPage => ({
  messages,
  cursor,
  incomplete: false,
  damaged: false,
});

it("keys scroll-back to the Relay conversation, connection and rewind only", () => {
  const relay = { kind: "relay", conversationId: "c", generation: 2 } as OrchestrationChat;
  expect(scrollbackKey(relay)).toBe(JSON.stringify(["c", 2, 0]));
  expect(scrollbackKey({ ...relay, rewindRevision: 1 })).toBe(JSON.stringify(["c", 2, 1]));
  expect(scrollbackKey({ ...relay, kind: "project" })).toBeNull();
  const { conversationId: _id, ...unsaved } = relay;
  expect(scrollbackKey(unsaved)).toBeNull();
  expect(scrollbackKey(undefined)).toBeNull();
});

it("prepends older pages, joins a message split across pages and stops at the display limit", () => {
  let state = prependPage(emptyScrollback("k"), page([message("c"), message("d")], "p1"), 4);
  expect(state.messages.map((item) => item.id)).toEqual(["c", "d"]);
  expect(canLoadOlder(state, 4)).toBe(true);
  // The older page ends with the start of "c": its text goes in front.
  state = prependPage(
    { ...state, messages: [{ ...message("c", "end"), partial: true }, message("d")] },
    page([message("b"), message("c", "start ")], "p2"),
    4,
  );
  expect(state.messages).toEqual([message("b"), message("c", "start end"), message("d")]);
  state = prependPage(state, page([message("z"), message("a")], "p3"), 4);
  expect(state.messages.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
  expect(state).toMatchObject({ capped: true, cursor: "p3", loading: false });
  expect(canLoadOlder(state, 4)).toBe(false);
  expect(scrollbackStatus(state, 4)?.text).toContain("latest 4 saved messages");
});

it("keeps a still-partial joined message partial and reaches the start without a cap", () => {
  const state = prependPage(
    { ...emptyScrollback("k"), messages: [message("c", "end")], cursor: "p" },
    page([message("c", "middle ", { partial: true })], null),
  );
  expect(state.messages).toEqual([message("c", "middle end", { partial: true })]);
  expect(state).toMatchObject({ capped: false, cursor: null });
  expect(canLoadOlder(state)).toBe(false);
  expect(scrollbackStatus(state)).toBeUndefined();
});

it("describes loading, failures, damage and saving gaps at the top", () => {
  const base = emptyScrollback("k");
  expect(canLoadOlder(base)).toBe(true);
  expect(scrollbackStatus({ ...base, loading: true })?.text).toBe("Loading earlier messages…");
  expect(canLoadOlder({ ...base, loading: true })).toBe(false);
  expect(scrollbackStatus({ ...base, error: "Offline." })).toMatchObject({
    tone: "warning",
    text: expect.stringContaining("Scroll up to try again. Offline."),
  });
  expect(canLoadOlder({ ...base, error: "Offline." })).toBe(true);
  const damaged = prependPage(base, { ...page([], null), damaged: true });
  expect(canLoadOlder(damaged)).toBe(false);
  expect(scrollbackStatus(damaged)?.text).toContain("Health Check");
  const gaps = prependPage(base, { ...page([message("a")], null), incomplete: true });
  expect(scrollbackStatus(gaps)?.text).toContain("gaps");
  expect(scrollbackStatus({ ...gaps, cursor: "more" })).toBeUndefined();
});

it("places the status above saved messages as transcript rows", () => {
  const state = { ...emptyScrollback("k"), loading: true, messages: [message("a")] };
  expect(scrollbackItems(state)).toEqual([
    {
      kind: "notice",
      id: "scrollback",
      notice: { id: "scrollback", tone: "info", text: "Loading earlier messages…" },
    },
    { kind: "saved", id: "saved:a", message: message("a") },
  ]);
  expect(scrollbackItems(emptyScrollback("k"))).toEqual([]);
});

it("treats the top band as reaching the top and keeps the reader on their row", () => {
  expect(nearTop(0)).toBe(true);
  expect(nearTop(240)).toBe(true);
  expect(nearTop(241)).toBe(false);
  expect(keptScrollTop({ top: 10, offset: 40 }, 640)).toBe(610);
  expect(keptScrollTop({ top: 10, offset: 40 }, 20)).toBe(10);
});

it("renders saved messages read-only and folds automatic activity", () => {
  const openLink = async () => true;
  const human = renderToStaticMarkup(
    <SavedMessage message={message("a", "Hello there")} openLink={openLink} />,
  );
  expect(human).toContain("Hello there");
  expect(human).toContain('aria-label="You"');
  expect(human).not.toContain("Copy");
  const reply = renderToStaticMarkup(
    <SavedMessage
      message={{ ...message("b", "Long reply"), role: "assistant", partial: true }}
      openLink={openLink}
    />,
  );
  expect(reply).toContain('aria-label="Assistant"');
  expect(reply).toContain("Only the end of this long message is shown.");
  const activity = renderToStaticMarkup(
    <SavedMessage
      message={{ ...message("c", "Worker update\nDetails"), role: "activity" }}
      openLink={openLink}
    />,
  );
  expect(activity).toContain("Earlier activity");
  expect(activity).toContain("Worker update");
  expect(activity).toContain("<pre>Worker update\nDetails</pre>");
  expect(activitySummary("x".repeat(200))).toHaveLength(160);
  expect(activitySummary("   ")).toBe("Activity");
});
