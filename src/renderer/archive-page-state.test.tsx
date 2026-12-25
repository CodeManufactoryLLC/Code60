import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArchivedItem } from "../bridge/index.js";

type Slot = { value?: unknown };
const hooks = vi.hoisted(() => {
  const state = {
    slots: [] as Slot[],
    index: 0,
    effects: [] as (() => void)[],
    slot(): Slot {
      const index = state.index++;
      state.slots[index] ??= {};
      return state.slots[index] as Slot;
    },
  };
  return state;
});

// The page's own state, without a DOM: each render reads the same slots in the same order.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "ar",
  useState: (initial: unknown) => {
    const slot = hooks.slot();
    if (!Object.hasOwn(slot, "value")) slot.value = initial;
    return [
      slot.value,
      (update: unknown) => {
        slot.value = typeof update === "function" ? update(slot.value) : update;
      },
    ];
  },
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void) => {
    hooks.effects.push(effect);
  },
}));

const { ArchivePage, STALE_ARCHIVE } = await import("./archive-page.js");

const chat: ArchivedItem = {
  kind: "chat",
  id: "chat-1",
  name: "Work Owner",
  project: { id: "11111111-1111-4111-8111-111111111111", path: "/work/shop" },
  archivedAt: null,
  campaign: { id: "c1", name: "Orders export", archived: true },
  folderMissing: false,
};

function page(api: Parameters<typeof ArchivePage>[0]["api"], active = true) {
  const notify = vi.fn();
  const database = { epoch: 1 };
  const render = () => {
    hooks.index = 0;
    hooks.effects = [];
    return ArchivePage({
      api,
      active,
      databaseEpoch: database.epoch,
      notify,
      onOpen: vi.fn(),
    }) as ReactElement<Record<string, (...args: unknown[]) => unknown> & Record<string, unknown>>;
  };
  return { render, notify, database };
}

beforeEach(() => {
  hooks.slots = [];
});

describe("the archive page's state", () => {
  it("reads the list when shown, asks before restoring both, then restores", async () => {
    const api = {
      archiveList: vi.fn(async () => ({ items: [chat], problems: [] })),
      archiveRestore: vi.fn(async () => ({
        name: chat.name,
        open: { kind: "custom-agent" as const, id: "a" },
      })),
      archiveDelete: vi.fn(async () => ({ deleted: true, notRemoved: ["left"] })),
    };
    const { render, notify } = page(api);
    render();
    for (const effect of hooks.effects) effect();
    await vi.waitFor(() => expect(render().props.list).toEqual({ items: [chat], problems: [] }));
    // An item of an archived campaign asks first, and Cancel restores nothing.
    render().props.onRestore?.(chat, false);
    expect(render().props.confirm).toEqual({ type: "both", item: chat });
    render().props.onCancel?.();
    expect(render().props.confirm).toBeUndefined();
    render().props.onRestore?.(chat, true);
    await vi.waitFor(() => expect(api.archiveRestore).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(render().props.busy).toBe(false));
    expect(notify).toHaveBeenCalledWith("Restored Work Owner.", "success", expect.any(Object));
    // A delete, confirmed by the backend, says what it left behind.
    render().props.onDelete?.(chat);
    await vi.waitFor(() =>
      expect(render().props.left).toEqual({ name: "Work Owner", lines: ["left"] }),
    );
    render().props.onProject?.("p");
    render().props.onQuery?.("q");
    expect(render().props).toMatchObject({ project: "p", query: "q" });
    render().props.onRefresh?.();
    await vi.waitFor(() => expect(api.archiveList).toHaveBeenCalledTimes(4));
  });

  it("says what failed to load, and what a failed restore said", async () => {
    const api = {
      archiveList: vi
        .fn()
        .mockRejectedValueOnce(new Error("Gone"))
        .mockResolvedValue({ items: [chat], problems: [] }),
      archiveRestore: vi.fn(async () => Promise.reject(new Error("The project folder is missing"))),
    };
    const { render, notify } = page(api);
    render();
    for (const effect of hooks.effects) effect();
    await vi.waitFor(() => expect(render().props.error).toBe("Gone."));
    render().props.onRefresh?.();
    await vi.waitFor(() => expect(render().props.error).toBe(""));
    render().props.onRestore?.(
      { ...chat, campaign: { id: "c1", name: "Orders export", archived: false } },
      false,
    );
    await vi.waitFor(() =>
      expect(notify).toHaveBeenCalledWith("The project folder is missing.", "error"),
    );
  });

  it("acts on no list read from another database, and reads it again (#1112)", async () => {
    const api = {
      archiveList: vi.fn(async () => ({ items: [chat], problems: [] })),
      archiveRestore: vi.fn(),
      archiveDelete: vi.fn(),
    };
    const { render, notify, database } = page(api);
    render();
    for (const effect of hooks.effects) effect();
    await vi.waitFor(() => expect(render().props.list).toEqual({ items: [chat], problems: [] }));
    // The database is reconnected while the page shows the old list.
    database.epoch = 2;
    render().props.onRestore?.(chat, false);
    expect(render().props.confirm).toBeUndefined();
    expect(notify).toHaveBeenLastCalledWith(STALE_ARCHIVE, "error");
    render().props.onDelete?.(chat);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    expect(notify).toHaveBeenLastCalledWith(STALE_ARCHIVE, "error");
    expect(api.archiveRestore).not.toHaveBeenCalled();
    expect(api.archiveDelete).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(api.archiveList).toHaveBeenCalledTimes(3));
    // Read again under the new database, the same item can be restored.
    await vi.waitFor(() => expect(render().props.busy).toBe(false));
    render().props.onRestore?.(chat, false);
    expect(render().props.confirm).toEqual({ type: "both", item: chat });
  });

  it("reads nothing while hidden or without an archive", () => {
    const api = { archiveList: vi.fn() };
    const { render } = page(api, false);
    render();
    for (const effect of hooks.effects) effect();
    expect(api.archiveList).not.toHaveBeenCalled();
    const none = page({});
    none.render();
    for (const effect of hooks.effects) effect();
    expect(none.render().props.list).toBeNull();
  });
});
