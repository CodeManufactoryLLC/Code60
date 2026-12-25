import { describe, expect, it, vi } from "vitest";
import type { OrchestrationChat } from "../bridge/index.js";
import {
  chatAttention,
  nextRecord,
  parseUnreadRecords,
  type SeenRecord,
  showsUnread,
  trackedChats,
  UnreadStore,
  unreadKey,
  unreadRecordLimit,
  unreadStorageKey,
  unreadUnlistedLimitMs,
  watchWindowAttention,
  windowAttentive,
} from "./unread.js";

type ChatFields = Partial<Omit<OrchestrationChat, "run">> & {
  id?: string;
  pending?: string[];
};

/** A project chat whose run is `id`, with the reply summary and waits given. */
function chat({ id = "chat-a", pending = [], ...rest }: ChatFields = {}): OrchestrationChat {
  return {
    kind: "project",
    run: {
      id,
      agent: "claude",
      status: "idle",
      turns: 1,
      branch: null,
      worktree: "/w",
      pending: pending.map((request) => ({
        id: request,
        runId: id,
        toolCallId: `tool-${request}`,
        title: "Run a command",
        kind: "execute",
      })),
      stopping: false,
    },
    directory: null,
    error: null,
    events: [],
    updates: { paused: false, pending: 0 },
    ...rest,
  } as OrchestrationChat;
}

function memoryStorage(initial?: Record<string, string>) {
  const saved = new Map(Object.entries(initial ?? {}));
  return {
    saved,
    getItem: vi.fn((key: string) => saved.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void saved.set(key, value)),
  };
}

/** A store over `storage`, and a way to show it chats as a snapshot would. */
function harness(storage = memoryStorage()) {
  let now = 1_000;
  const store = new UnreadStore(
    () => storage,
    () => now++,
  );
  const show = (chats: OrchestrationChat[], open?: string, attentive = true) =>
    store.track(trackedChats(chats), open, attentive);
  return { store, storage, show };
}

describe("unread dot model", () => {
  it("takes a chat's attention from its reply summary, permission requests and option cards", () => {
    const attention = chatAttention(
      chat({
        generation: 2,
        rewindRevision: 1,
        replies: { count: 3, lastTurn: 4, finishedTurn: 3, failedTurn: 2 },
        pending: ["p1"],
        optionCards: [{ id: "o1" } as NonNullable<OrchestrationChat["optionCards"]>[number]],
      }),
    );
    expect(attention).toEqual({
      epoch: "2:1",
      reply: 3,
      failed: 2,
      waits: ["permission:p1", "options:o1"],
    });
    // Older backends send no finished or failed turn: nothing to show.
    expect(chatAttention(chat({ replies: { count: 2, lastTurn: 2 } }))).toMatchObject({
      reply: 0,
      failed: 0,
    });
  });

  it("shows the dot on Relay and project chats only", () => {
    expect(showsUnread(chat())).toBe(true);
    expect(showsUnread(chat({ kind: "relay", conversationId: "relay" }))).toBe(true);
    expect(showsUnread(chat({ kind: "relay", customAgentId: "assistant" }))).toBe(false);
    expect(
      showsUnread(chat({ campaign: { id: "c" } as NonNullable<OrchestrationChat["campaign"]> })),
    ).toBe(false);
    expect(showsUnread({ ...chat(), run: null })).toBe(false);
    // Relay's run changes between generations, so it is kept under its conversation.
    expect(unreadKey(chat({ kind: "relay", conversationId: "relay-1", id: "run-9" }))).toBe(
      "relay:relay-1",
    );
    expect(unreadKey(chat({ id: "run-1" }))).toBe("run-1");
  });

  it("sets the dot for a finished reply, a wait or a failure only while the chat is not seen", () => {
    const base = { seen: false, restored: false, now: 1 };
    const start = nextRecord(undefined, chatAttention(chat()), base);
    expect(start).toMatchObject({ r: 0, f: 0, w: [], u: false });
    if (!start) throw new Error("no record");
    const reply = chatAttention(chat({ replies: { count: 1, lastTurn: 1, finishedTurn: 1 } }));
    expect(nextRecord(start, reply, base)?.u).toBe(true);
    expect(nextRecord(start, reply, { ...base, seen: true })?.u).toBe(false);
    const waiting = chatAttention(chat({ pending: ["p1"] }));
    expect(nextRecord(start, waiting, base)?.u).toBe(true);
    const failed = chatAttention(chat({ replies: { count: 0, lastTurn: 0, failedTurn: 1 } }));
    expect(nextRecord(start, failed, base)?.u).toBe(true);
    // A reply still streaming, or an automatic prompt the agent did not answer, is no reply.
    const streaming = chatAttention(chat({ replies: { count: 1, lastTurn: 1 } }));
    expect(nextRecord(start, streaming, base)).toBe(start);
  });

  it("starts chats it has no record of as seen, except a new chat's first reply", () => {
    const options = { seen: false, now: 1 };
    const replied = chatAttention(chat({ replies: { count: 4, lastTurn: 4, finishedTurn: 4 } }));
    // The first launch with dots: a chat that already has replies is not lit.
    expect(nextRecord(undefined, replied, { ...options, restored: true })).toMatchObject({
      r: 4,
      u: false,
    });
    // A restored chat still loading its history keeps no record while it shows nothing.
    const quiet = chatAttention(chat());
    expect(nextRecord(undefined, quiet, { ...options, restored: true })).toBeUndefined();
    // A chat started in this session is recorded at once, so its first reply lights it.
    const fresh = nextRecord(undefined, quiet, { ...options, restored: false });
    if (!fresh) throw new Error("no record");
    const first = chatAttention(chat({ replies: { count: 1, lastTurn: 1, finishedTurn: 1 } }));
    expect(nextRecord(fresh, first, { ...options, restored: false })?.u).toBe(true);
  });

  it("starts a live chat first seen after its reply finished as unread, unless it is seen", () => {
    const options = { seen: false, restored: false, now: 1 };
    const replied = chatAttention(chat({ replies: { count: 1, lastTurn: 1, finishedTurn: 1 } }));
    expect(nextRecord(undefined, replied, options)).toMatchObject({ r: 1, u: true });
    const waiting = chatAttention(chat({ pending: ["p1"] }));
    expect(nextRecord(undefined, waiting, options)?.u).toBe(true);
    // Open in a focused window, it is seen at once.
    expect(nextRecord(undefined, replied, { ...options, seen: true })?.u).toBe(false);
    // The first launch with dots lights nothing, live chats included.
    expect(nextRecord(undefined, replied, { ...options, baseline: true })?.u).toBe(false);
  });

  it("never lowers its marks within an epoch, and counts again after an Undo or new generation", () => {
    const record: SeenRecord = { e: "0:0", r: 5, f: 0, w: [], u: false, t: 1 };
    const options = { seen: false, restored: true, now: 2 };
    // History not loaded yet after a restart: the chat reports nothing, and nothing changes.
    expect(nextRecord(record, chatAttention(chat()), options)).toBe(record);
    // Seen while loading, the marks stay where they were.
    expect(nextRecord(record, chatAttention(chat()), { ...options, seen: true })).toBe(record);
    // History loaded: the same five replies are not new.
    const loaded = chatAttention(chat({ replies: { count: 5, lastTurn: 5, finishedTurn: 5 } }));
    expect(nextRecord(record, loaded, options)).toBe(record);
    // After an Undo turn numbers start lower, so the record counts from there.
    const undone = chatAttention(
      chat({ rewindRevision: 1, replies: { count: 2, lastTurn: 2, finishedTurn: 2 } }),
    );
    const after = nextRecord(record, undone, options);
    expect(after).toMatchObject({ e: "0:1", r: 2, u: false });
    if (!after) throw new Error("no record");
    const next = chatAttention(
      chat({ rewindRevision: 1, replies: { count: 3, lastTurn: 3, finishedTurn: 3 } }),
    );
    expect(nextRecord(after, next, options)?.u).toBe(true);
  });

  it("reads only well-formed saved records", () => {
    const good: SeenRecord = { e: "0:0", r: 1, f: 0, w: ["permission:p"], u: true, t: 3 };
    const records = parseUnreadRecords(
      JSON.stringify({ a: good, b: { ...good, r: -1 }, c: { ...good, w: [1] }, d: "x" }),
    );
    expect([...records]).toEqual([["a", good]]);
    expect(parseUnreadRecords("{")).toEqual(new Map());
    expect(parseUnreadRecords("[]")).toEqual(new Map());
    expect(parseUnreadRecords(null)).toEqual(new Map());
  });
});

describe("unread store", () => {
  const replied = (turn: number, extra: ChatFields = {}) =>
    chat({ replies: { count: turn, lastTurn: turn, finishedTurn: turn }, ...extra });

  it("shows the dot for a reply, wait or failure in a chat that is not open, and opening clears it", () => {
    const { store, show } = harness();
    const listener = vi.fn();
    store.subscribe(listener);
    const other = (fields: ChatFields = {}) => chat({ id: "chat-b", ...fields });
    show([chat(), other()], "chat-a");
    show([replied(1), other()], "chat-a");
    // The open chat's reply is seen as it arrives.
    expect(store.unread("chat-a")).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    show([replied(1), other({ pending: ["p1"] })], "chat-a");
    expect(store.unread("chat-b")).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    const version = store.version();
    // More news in a chat that already shows the dot changes nothing on screen.
    show([replied(1), other({ pending: ["p1", "p2"] })], "chat-a");
    expect(store.version()).toBe(version);
    // Opening it, however it was opened, clears it.
    show([replied(1), other({ pending: ["p1", "p2"] })], "chat-b");
    expect(store.unread("chat-b")).toBe(false);
    expect(store.version()).toBe(version + 1);
    show([replied(1), other({ replies: { count: 0, lastTurn: 0, failedTurn: 1 } })], "chat-a");
    expect(store.unread("chat-b")).toBe(true);
  });

  it("does not show the dot for automatic updates the agent did not answer", () => {
    const { store, show } = harness();
    show([replied(1)], undefined);
    // A worker result arrives as an automatic prompt: a turn with no reply finishes nothing new.
    show([chat({ replies: { count: 1, lastTurn: 1, finishedTurn: 1 }, generation: 0 })], undefined);
    expect(store.unread("chat-a")).toBe(false);
    // The agent answers it: that is a reply.
    show([replied(2)], undefined);
    expect(store.unread("chat-a")).toBe(true);
  });

  it("treats the open chat as unseen while the window is unfocused or hidden", () => {
    const { store, show } = harness();
    show([chat()], "chat-a", true);
    show([replied(1)], "chat-a", false);
    expect(store.unread("chat-a")).toBe(true);
    // Focus returns with the chat open: the dot clears.
    show([replied(1)], "chat-a", true);
    expect(store.unread("chat-a")).toBe(false);
  });

  it("keeps the dot across a reload until the chat is opened", () => {
    const storage = memoryStorage();
    const first = harness(storage);
    first.show([chat(), chat({ id: "chat-b" })], undefined);
    first.show([replied(1), chat({ id: "chat-b" })], undefined);
    expect(first.store.unread("chat-a")).toBe(true);
    const saved = storage.saved.get(unreadStorageKey) ?? "";
    // Only ids, turn numbers and request ids are kept: never message text.
    expect(saved).not.toMatch(/claude|Run a command/);
    // Restart: the backend has not read the saved history yet, so the chat reports nothing.
    const second = harness(storage);
    expect(second.store.unread("chat-a")).toBe(true);
    second.show([chat({ restored: true }), chat({ id: "chat-b", restored: true })], undefined);
    expect(second.store.unread("chat-a")).toBe(true);
    second.show([replied(1, { restored: true })], undefined);
    expect(second.store.unread("chat-a")).toBe(true);
    second.show([replied(1, { restored: true })], "chat-a");
    expect(second.store.unread("chat-a")).toBe(false);
    expect(harness(storage).store.unread("chat-a")).toBe(false);
  });

  it("saves only when a record changes and drops the oldest records of chats no longer listed", () => {
    const storage = memoryStorage();
    const { show } = harness(storage);
    const many = Array.from({ length: unreadRecordLimit + 5 }, (_, index) =>
      chat({ id: `chat-${index}` }),
    );
    show(many, undefined);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    show(many, undefined);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    const saved = () => Object.keys(JSON.parse(storage.saved.get(unreadStorageKey) ?? "{}"));
    // Every listed chat keeps its record, even past the limit.
    expect(saved()).toHaveLength(unreadRecordLimit + 5);
    show([chat({ id: "new" })], undefined);
    expect(saved()).toHaveLength(unreadRecordLimit);
    expect(saved()).toContain("new");
    expect(saved()).not.toContain("chat-0");
    expect(saved()).toContain(`chat-${unreadRecordLimit + 4}`);
  });

  it("lights a live chat that appears with a finished reply, but not on the first launch", () => {
    const storage = memoryStorage();
    const first = harness(storage);
    // First launch: nothing saved yet, so every chat starts as seen.
    first.show([replied(3)], undefined);
    expect(first.store.unread("chat-a")).toBe(false);
    // Later a chat appears whose first reply already finished, while another chat is open.
    first.show([replied(3), replied(1, { id: "chat-b" })], "chat-a");
    expect(first.store.unread("chat-b")).toBe(true);
    // The same after a reload: the store is no longer new.
    const second = harness(storage);
    second.show([replied(3), replied(1, { id: "chat-b" }), replied(2, { id: "chat-c" })], "chat-c");
    expect(second.store.unread("chat-c")).toBe(false);
    expect(second.store.unread("chat-b")).toBe(true);
  });

  it("dismisses an archived chat's dot, so it does not come back when the chat is restored", () => {
    const { store, show } = harness();
    show([chat(), chat({ id: "chat-b" })], "chat-b");
    show([replied(1), chat({ id: "chat-b" })], "chat-b");
    expect(store.unread("chat-a")).toBe(true);
    // Archived, its dot goes, and replies while archived count as seen.
    show([replied(1, { archived: true }), chat({ id: "chat-b" })], "chat-b");
    expect(store.unread("chat-a")).toBe(false);
    show([replied(2, { archived: true }), chat({ id: "chat-b" })], "chat-b");
    show([replied(2), chat({ id: "chat-b" })], "chat-b");
    expect(store.unread("chat-a")).toBe(false);
    // A new reply after it is restored lights it again.
    show([replied(3), chat({ id: "chat-b" })], "chat-b");
    expect(store.unread("chat-a")).toBe(true);
  });

  it("keeps a chat missing from the list for a while, then drops its record", () => {
    const storage = memoryStorage();
    let now = 1_000;
    const store = new UnreadStore(
      () => storage,
      () => now,
    );
    const show = (chats: OrchestrationChat[]) => store.track(trackedChats(chats), undefined, true);
    show([chat(), chat({ id: "chat-b" })]);
    show([replied(1), chat({ id: "chat-b" })]);
    expect(store.unread("chat-a")).toBe(true);
    // Missing from the list (a restart still loading, another database): the dot waits.
    now += 60_000;
    show([chat({ id: "chat-b", replies: { count: 1, lastTurn: 1, failedTurn: 1 } })]);
    expect(store.unread("chat-a")).toBe(true);
    // Gone for longer than the limit: the record goes, and storage with it.
    now += unreadUnlistedLimitMs + 1;
    show([chat({ id: "chat-b", replies: { count: 2, lastTurn: 2, failedTurn: 2 } })]);
    expect(store.unread("chat-a")).toBe(false);
    expect(Object.keys(JSON.parse(storage.saved.get(unreadStorageKey) ?? "{}"))).toEqual([
      "chat-b",
    ]);
  });

  it("works for this page when storage is unavailable", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    const store = new UnreadStore(() => broken);
    store.track(trackedChats([chat()]), undefined, true);
    store.track(trackedChats([replied(1)]), undefined, true);
    expect(store.unread("chat-a")).toBe(true);
    const none = new UnreadStore(() => undefined);
    none.track(trackedChats([chat()]), undefined, true);
    expect(none.unread("chat-a")).toBe(false);
  });
});

describe("window attention", () => {
  it("is attentive only while visible and focused", () => {
    expect(windowAttentive({ visibilityState: "visible", hasFocus: () => true })).toBe(true);
    expect(windowAttentive({ visibilityState: "visible", hasFocus: () => false })).toBe(false);
    expect(windowAttentive({ visibilityState: "hidden", hasFocus: () => true })).toBe(false);
  });

  it("listens for focus, blur and visibility changes and stops", () => {
    const view = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const page = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const listener = () => {};
    const stop = watchWindowAttention(view, page, listener);
    expect(view.addEventListener.mock.calls.map(([type]) => type)).toEqual(["focus", "blur"]);
    expect(page.addEventListener).toHaveBeenCalledWith("visibilitychange", listener);
    stop();
    expect(view.removeEventListener).toHaveBeenCalledTimes(2);
    expect(page.removeEventListener).toHaveBeenCalledWith("visibilitychange", listener);
  });
});
