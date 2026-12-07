import { expect, it, vi } from "vitest";
import type { ChatChangesView } from "../bridge/index.js";
import { ChatChanges, type ChatChangesState, chatChangesNotices } from "./chat-changes.js";

const view = (extra: Partial<ChatChangesView> = {}): ChatChangesView => ({
  available: true,
  worktree: "/work/chat",
  branch: "code60/chat-1",
  pending: [],
  pendingCount: 0,
  undoable: false,
  conflicts: [],
  recovery: false,
  ...extra,
});
const state = (extra: Partial<ChatChangesState> = {}): ChatChangesState => ({
  view: view(),
  applied: undefined,
  busy: false,
  error: "",
  ...extra,
});
const ids = (value: ChatChangesState) => chatChangesNotices(value).map((notice) => notice.id);
const address = { project: "/project", chatId: "chat-1" };

it("shows nothing until the conversation has a working tree with unapplied files", () => {
  expect(ids(state({ view: undefined }))).toEqual([]);
  expect(ids(state({ view: view({ available: false, pendingCount: 3 }) }))).toEqual([]);
  expect(ids(state())).toEqual([]);
  expect(ids(state({ view: undefined, error: "Offline" }))).toEqual(["changes-error"]);
});

it("names unapplied files and offers the one action that resolves each state", () => {
  const pending = chatChangesNotices(state({ view: view({ pending: ["a.ts"], pendingCount: 1 }) }));
  expect(pending).toEqual([
    {
      id: "changes-pending",
      tone: "info",
      text: "1 file changed in this conversation's working tree and not in the project folder: a.ts.",
    },
  ]);
  const many = ["a", "b", "c", "d", "e", "f", "g"];
  expect(
    chatChangesNotices(state({ view: view({ pending: many, pendingCount: 7 }) }))[0]?.text,
  ).toContain("7 files changed");
  expect(
    chatChangesNotices(state({ view: view({ pending: many, pendingCount: 7 }) }))[0]?.text,
  ).toContain("a, b, c, d, e and 2 more.");
  // A conflict outranks the pending count: nothing was written, and Apply alone will not help.
  const conflict = chatChangesNotices(
    state({
      view: view({
        pending: ["a.ts"],
        pendingCount: 1,
        conflicts: [{ path: "a.ts", reason: "conflict" }],
      }),
    }),
  );
  expect(conflict.map((notice) => [notice.id, notice.tone])).toEqual([
    ["changes-conflict", "warning"],
  ]);
  expect(conflict[0]?.text).toContain("Nothing was applied: 1 file");
  expect(ids(state({ view: view({ recovery: true, pendingCount: 2 }), error: "x" }))).toEqual([
    "changes-error",
    "changes-recover",
  ]);
  // Undo is offered only for an application made from this page that is still the latest.
  expect(ids(state({ applied: 2, view: view({ undoable: true }) }))).toEqual(["changes-applied"]);
  expect(ids(state({ applied: 2, view: view({ undoable: false }) }))).toEqual([]);
  expect(ids(state({ view: view({ undoable: true }) }))).toEqual([]);
});

it("reads status, applies once at a time and keeps the applied count until files change again", async () => {
  let release!: (value: ChatChangesView) => void;
  const chatChanges = vi
    .fn<(request: { type: string }) => Promise<ChatChangesView>>()
    .mockResolvedValueOnce(view({ pending: ["a.ts"], pendingCount: 1 }))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
  const changes = new ChatChanges({ chatChanges }, address);
  const seen = vi.fn();
  const stop = changes.subscribe(seen);
  await changes.refresh();
  expect(changes.snapshot().view?.pendingCount).toBe(1);
  const applying = changes.run("apply");
  expect(changes.snapshot().busy).toBe(true);
  // A second click and a pushed refresh wait for the write in flight.
  await changes.run("apply");
  await changes.refresh();
  expect(chatChanges).toHaveBeenCalledTimes(2);
  release(view({ applied: 1, undoable: true }));
  await applying;
  expect(changes.snapshot()).toMatchObject({ busy: false, applied: 1, error: "" });
  expect(chatChanges).toHaveBeenLastCalledWith({ ...address, type: "apply" });
  chatChanges.mockResolvedValueOnce(view({ undoable: true }));
  await changes.refresh();
  expect(changes.snapshot().applied).toBe(1);
  chatChanges.mockResolvedValueOnce(view({ pending: ["b.ts"], pendingCount: 1, undoable: true }));
  await changes.refresh();
  expect(changes.snapshot().applied).toBeUndefined();
  chatChanges.mockResolvedValueOnce(view());
  await changes.run("undo");
  expect(changes.snapshot().applied).toBeUndefined();
  expect(seen).toHaveBeenCalled();
  stop();
});

it("reports failures as a notice and ignores results after disposal or without an address", async () => {
  const chatChanges = vi
    .fn<() => Promise<ChatChangesView>>()
    .mockRejectedValueOnce(new Error("Wait for the current task operation"))
    .mockRejectedValueOnce(new Error("Status failed"))
    .mockResolvedValue(view({ pendingCount: 4 }));
  const changes = new ChatChanges({ chatChanges }, address);
  await changes.run("apply");
  expect(changes.snapshot()).toMatchObject({
    busy: false,
    error: "Wait for the current task operation.",
  });
  await changes.refresh();
  expect(changes.snapshot().error).toBe("Status failed.");
  changes.dispose();
  await changes.refresh();
  expect(changes.snapshot().view).toBeUndefined();
  const idle = new ChatChanges({ chatChanges }, undefined);
  await idle.refresh();
  await idle.run("apply");
  expect(chatChanges).toHaveBeenCalledTimes(3);
});
