import { useEffect, useState } from "react";

/**
 * The Factory page's wallpaper: an image the person chose, kept in this browser's IndexedDB (an
 * image is too large for localStorage) and never sent to the backend. Every page and window of
 * this origin shows the same one and hears when it changes.
 */

const databaseName = "code60.factoryWallpaper";
const storeName = "wallpaper";
const imageKey = "image";
const changed = "code60.factoryWallpaper.changed";

/** The largest image kept: larger ones are refused rather than slowing every Factory visit. */
export const wallpaperMaxBytes = 20 * 1024 * 1024;

/** Why a file cannot be the wallpaper, or undefined when it can. */
export function wallpaperProblem(file: { type: string; size: number }): string | undefined {
  if (!file.type.startsWith("image/")) return "Choose an image file.";
  if (file.size > wallpaperMaxBytes) return "Choose an image of 20 MB or less.";
  return undefined;
}

function available() {
  return typeof indexedDB !== "undefined";
}

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open the wallpaper."));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  const database = await openStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = run(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result as T);
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("Could not save the wallpaper."));
    });
  } finally {
    database.close();
  }
}

/** The saved wallpaper, or undefined when there is none or this browser cannot keep one. */
export async function readWallpaper(): Promise<Blob | undefined> {
  if (!available()) return undefined;
  const value = await withStore<unknown>("readonly", (store) => store.get(imageKey));
  return value instanceof Blob ? value : undefined;
}

function announce() {
  window.dispatchEvent(new Event(changed));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(changed);
    channel.postMessage("changed");
    channel.close();
  }
}

/** Keeps the image as the wallpaper, in place of any earlier one. */
export async function saveWallpaper(image: Blob): Promise<void> {
  const problem = wallpaperProblem(image);
  if (problem) throw new Error(problem);
  if (!available()) throw new Error("This browser cannot keep a wallpaper.");
  await withStore("readwrite", (store) => store.put(image, imageKey));
  announce();
}

/** Removes the wallpaper; the Factory page shows its grid again. */
export async function removeWallpaper(): Promise<void> {
  if (!available()) return;
  await withStore("readwrite", (store) => store.delete(imageKey));
  announce();
}

/** An object URL for the saved wallpaper, kept current as it changes in any window. */
export function useFactoryWallpaper(): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!available()) return;
    let live = true;
    let current: string | undefined;
    const load = () =>
      readWallpaper().then(
        (image) => {
          if (!live) return;
          const next = image ? URL.createObjectURL(image) : undefined;
          if (current) URL.revokeObjectURL(current);
          current = next;
          setUrl(next);
        },
        // An unreadable wallpaper leaves the page's own background.
        () => undefined,
      );
    void load();
    window.addEventListener(changed, load);
    const channel =
      typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(changed);
    channel?.addEventListener("message", load);
    return () => {
      live = false;
      window.removeEventListener(changed, load);
      channel?.close();
      if (current) URL.revokeObjectURL(current);
    };
  }, []);
  return url;
}
