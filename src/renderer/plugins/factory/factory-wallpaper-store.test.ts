import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeWallpaper, saveWallpaper, useFactoryWallpaper } from "./factory-wallpaper.js";

// The hook runs outside React: its state and its one effect are recorded here.
const hooks = vi.hoisted(() => ({
  value: undefined as unknown,
  effect: undefined as (() => undefined | (() => void)) | undefined,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [
    hooks.value,
    (next: unknown) => {
      hooks.value = next;
    },
  ],
  useEffect: (effect: () => undefined | (() => void)) => {
    hooks.effect = effect;
  },
}));

class FakeRequest {
  result: unknown;
  error: unknown = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
}

/** An in-memory IndexedDB with one database and one object store, enough for the wallpaper. */
function fakeIndexedDb(fail: { open?: boolean; write?: boolean } = {}) {
  const data = new Map<unknown, unknown>();
  const stores = new Set<string>();
  const refused = { opens: 0 };
  const finished = (result: unknown) => Object.assign(new FakeRequest(), { result });
  const database = {
    createObjectStore: (name: string) => stores.add(name),
    close: vi.fn(),
    transaction(name: string, mode: IDBTransactionMode) {
      if (!stores.has(name)) throw new Error(`No store ${name}.`);
      const transaction = {
        error: null as unknown,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        objectStore: () => ({
          get: (key: unknown) => finished(data.get(key)),
          put: (value: unknown, key: unknown) => {
            data.set(key, value);
            return finished(key);
          },
          delete: (key: unknown) => {
            data.delete(key);
            return finished(undefined);
          },
        }),
      };
      queueMicrotask(() => {
        if (fail.write && mode === "readwrite") {
          transaction.error = new Error("The disk is full.");
          transaction.onerror?.();
        } else transaction.oncomplete?.();
      });
      return transaction;
    },
  };
  const factory = {
    open() {
      const request = new FakeRequest();
      queueMicrotask(() => {
        if (fail.open) {
          request.error = new Error("Storage is blocked.");
          request.onerror?.();
          refused.opens++;
          return;
        }
        request.result = database;
        if (stores.size === 0) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
  return { data, database, factory, refused };
}

const png = () => new Blob(["picture"], { type: "image/png" });

beforeEach(() => {
  hooks.value = undefined;
  hooks.effect = undefined;
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps one wallpaper, shows it, follows each change and lets go of old images", async () => {
  const store = fakeIndexedDb();
  vi.stubGlobal("indexedDB", store.factory);
  const revoked = vi.spyOn(URL, "revokeObjectURL");
  expect(useFactoryWallpaper()).toBeUndefined();
  const cleanup = hooks.effect?.();
  // Nothing saved yet: the page keeps its grid.
  await vi.waitFor(() => expect(store.database.close).toHaveBeenCalled());
  expect(hooks.value).toBeUndefined();

  await saveWallpaper(png());
  expect(store.data.get("image")).toBeInstanceOf(Blob);
  await vi.waitFor(() => expect(hooks.value).toMatch(/^blob:/));
  const first = hooks.value;

  await saveWallpaper(new Blob(["another"], { type: "image/jpeg" }));
  await vi.waitFor(() => expect(hooks.value).not.toBe(first));
  // The replaced image's URL is let go once its successor shows.
  expect(revoked).toHaveBeenCalledWith(first);
  const second = hooks.value;

  await removeWallpaper();
  await vi.waitFor(() => expect(hooks.value).toBeUndefined());
  expect(store.data.has("image")).toBe(false);
  expect(revoked).toHaveBeenCalledWith(second);

  // Unmounted, it no longer listens or shows anything.
  await saveWallpaper(png());
  await vi.waitFor(() => expect(hooks.value).toMatch(/^blob:/));
  const third = hooks.value;
  cleanup?.();
  expect(revoked).toHaveBeenCalledWith(third);
  window.dispatchEvent(new Event("code60.factoryWallpaper.changed"));
  await removeWallpaper();
  expect(hooks.value).toBe(third);
});

it("refuses a file that is not an image before touching storage", async () => {
  const store = fakeIndexedDb();
  vi.stubGlobal("indexedDB", store.factory);
  await expect(saveWallpaper(new Blob(["%PDF"], { type: "application/pdf" }))).rejects.toThrow(
    "Choose an image file.",
  );
  expect(store.data.size).toBe(0);
});

it("says so when storage refuses the image, and keeps the page's own background", async () => {
  vi.stubGlobal("indexedDB", fakeIndexedDb({ write: true }).factory);
  await expect(saveWallpaper(png())).rejects.toThrow("The disk is full.");

  const blocked = fakeIndexedDb({ open: true });
  vi.stubGlobal("indexedDB", blocked.factory);
  await expect(saveWallpaper(png())).rejects.toThrow("Storage is blocked.");
  useFactoryWallpaper();
  hooks.effect?.();
  await vi.waitFor(() => expect(blocked.refused.opens).toBe(2));
  expect(hooks.value).toBeUndefined();
});

it("does without a wallpaper where the browser has no IndexedDB", async () => {
  vi.stubGlobal("indexedDB", undefined);
  useFactoryWallpaper();
  expect(hooks.effect?.()).toBeUndefined();
  expect(hooks.value).toBeUndefined();
  await expect(saveWallpaper(png())).rejects.toThrow("This browser cannot keep a wallpaper.");
  await expect(removeWallpaper()).resolves.toBeUndefined();
});
