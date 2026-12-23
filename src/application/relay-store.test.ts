import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPrivateDirectory, createPrivateFileSync, hostPlatform } from "../platform/index.js";
import { relayHistoryWindow } from "./relay-history.js";
import * as storage from "./relay-storage.js";
import { type RelaySourceCursor, RelayStore } from "./relay-store.js";

/** A tool that ships with Windows, by its full path so the search path cannot replace it. */
const windowsTool = (name: string) =>
  `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\${name}.exe`;

const onWindows = process.platform === "win32";
/**
 * `chmod` on POSIX. Windows has no mode bits, so there the same intent goes into the access list:
 * an entry for everyone when the mode lets others read or write, and none when it does not.
 */
async function setMode(path: string, mode: number) {
  if (!onWindows) return chmod(path, mode);
  const change =
    mode & 0o077 ? ["/grant", `*S-1-1-0:${mode & 0o022 ? "M" : "R"}`] : ["/remove", "*S-1-1-0"];
  execFileSync(windowsTool("icacls"), [path, ...change], { stdio: "ignore", windowsHide: true });
}
/**
 * Asserts a path's POSIX mode. On Windows a mode proves nothing, so there a private mode is
 * checked as what it means, access for the owner alone, which the host port judges.
 */
async function expectMode(path: string, mode: number) {
  const entry = await stat(path);
  if (!onWindows) expect(entry.mode & 0o777).toBe(mode);
  else if ((mode & 0o077) === 0) expect(hostPlatform().ownerOnly(path, entry)).toBe(true);
}

let directory: string;
let stores: RelayStore[];
beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "code60-relay-")));
  stores = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.allSettled(stores.map((store) => store.close()));
  await rm(directory, { recursive: true, force: true });
});

it("keeps the owned checkpoint boundary without trusting externally changed history", async () => {
  const store = await open();
  const at = new Date().toISOString();
  await store.append({ id: randomUUID(), role: "human", at, text: "Owned" });
  const boundary = await store.boundary();
  await appendFile(join(store.root, "history.frames"), "outside");
  expect(await store.boundary()).toBe(boundary);
  expect(await store.history()).toMatchObject({ damaged: true, messages: [] });
  await expect(
    store.append({ id: randomUUID(), role: "human", at, text: "Not replayed" }),
  ).rejects.toThrow();
  expect(await store.boundary()).toBe(boundary);
});

it.each(["open", "validate", "write", "sync", "close"] as const)(
  "retains the %s failure stage and allowlisted code",
  async (stage) => {
    const store = await open();
    const original = storage.relayFile;
    vi.spyOn(storage, "relayFile").mockImplementation(async (...args) => {
      const error = Object.assign(new Error("private source /private/path"), { code: "EIO" });
      if (stage === "open") throw error;
      const handle = await original(...args);
      if (stage === "validate") vi.spyOn(handle, "stat").mockRejectedValueOnce(error);
      if (stage === "write") vi.spyOn(handle, "write").mockRejectedValueOnce(error);
      if (stage === "sync") vi.spyOn(handle, "sync").mockRejectedValueOnce(error);
      const close = handle.close.bind(handle);
      if (stage === "close" || stage === "write")
        vi.spyOn(handle, "close").mockImplementationOnce(async () => {
          await close();
          throw Object.assign(new Error("later close failure"), { code: "EBUSY" });
        });
      return handle;
    });
    await expect(
      store.append({
        id: randomUUID(),
        role: "human",
        at: new Date().toISOString(),
        text: "Source",
      }),
    ).rejects.toMatchObject({ stage, code: stage === "close" ? "EBUSY" : "EIO" });
  },
);

it("revalidates complete owned frames after sync failure without replaying or accepting outside edits", async () => {
  const store = await open();
  const id = randomUUID();
  const at = new Date().toISOString();
  await store.append({ id, role: "human", at, text: "Original\n" });
  const before = await store.history();
  const position = before.messages[0]?.sourceEnd;
  if (!position) throw new Error("Missing source fixture");
  const cursor: RelaySourceCursor = { direction: "backward", position, bound: before.sourceBound };
  const original = storage.relayFile;
  const spy = vi.spyOn(storage, "relayFile").mockImplementationOnce(async (...args) => {
    const handle = await original(...args);
    vi.spyOn(handle, "sync").mockRejectedValueOnce(
      Object.assign(new Error("sync failed"), { code: "EIO" }),
    );
    return handle;
  });
  await expect(
    store.append({ id: randomUUID(), role: "assistant", at, text: "Complete 😀文" }),
  ).rejects.toMatchObject({ stage: "sync", code: "EIO" });
  spy.mockRestore();
  await store.markIncomplete();
  const after = await store.history();
  expect(after.damaged).toBe(false);
  expect(after.incomplete).toBe(true);
  expect(after.messages.map((message) => message.text)).toEqual(["Original\n", "Complete 😀文"]);
  expect(await store.source(id, cursor)).toMatchObject({ text: "Original\n", next: null });
  await store.append({ id: randomUUID(), role: "human", at, text: "Next turn" });
  expect((await store.history()).messages.map((message) => message.text)).toEqual([
    "Original\n",
    "Complete 😀文",
    "Next turn",
  ]);
  await appendFile(join(store.root, "history.frames"), "outside");
  expect((await store.history()).damaged).toBe(true);
  await expect(store.source(id, cursor)).rejects.toThrow("outside changes");
});

it("preserves a partial write and never accepts a retry over its changed journal", async () => {
  const store = await open();
  const original = storage.relayFile;
  const spy = vi.spyOn(storage, "relayFile").mockImplementationOnce(async (...args) => {
    const handle = await original(...args);
    const write = handle.write.bind(handle);
    vi.spyOn(handle, "write").mockImplementationOnce(async () => {
      await write(Buffer.from('{"id":"par'), 0, 10, 0);
      throw Object.assign(new Error("write interrupted"), { code: "ENOSPC" });
    });
    return handle;
  });
  const message = {
    id: randomUUID(),
    role: "human" as const,
    at: new Date().toISOString(),
    text: "Source",
  };
  await expect(store.append(message)).rejects.toMatchObject({ stage: "write", code: "ENOSPC" });
  spy.mockRestore();
  const originalBytes = await readFile(join(store.root, "history.frames"));
  expect(originalBytes.length).toBe(10);
  await expect(store.append(message)).rejects.toMatchObject({
    stage: "validate",
    failure: "identity",
  });
  expect(await readFile(join(store.root, "history.frames"))).toEqual(originalBytes);
});
async function open() {
  const store = await RelayStore.open(join(directory, "code60", "relay"));
  stores.push(store);
  return store;
}
it("retains one identity and workspace across generations and excludes competing writers", async () => {
  const first = await open();
  await expect(open()).rejects.toThrow("already open");
  await first.beginGeneration("run-one");
  await first.append({
    id: randomUUID(),
    role: "human",
    at: new Date().toISOString(),
    text: "Keep this source\n",
  });
  await first.close();
  const second = await open();
  expect(second.id).toBe(first.id);
  expect(second.generation).toBe(1);
  expect(second.workspace).toBe(first.workspace);
  expect((await second.history()).messages[0]?.text).toBe("Keep this source\n");
  expect(await stat(join(second.workspace, ".git")).catch(() => null)).toBeNull();
  await expectMode(second.workspace, 0o700);
  await expectMode(join(second.root, "state.json"), 0o600);
});
it("reads a bounded tail of a long-lived journal and preserves oversized Unicode source", async () => {
  const store = await open();
  const at = new Date().toISOString();
  const text = "😀文".repeat(150_000);
  await store.append({ id: randomUUID(), role: "assistant", at, text });
  const bytes = (await stat(join(store.root, "history.frames"))).size;
  const recent = await store.history();
  expect(recent.characters).toBeLessThanOrEqual(64_000);
  expect(recent.characters).toBeGreaterThan(32_000);
  expect(recent.older).toBe(true);
  expect(recent.messages[0]?.partial).toBe(true);
  expect(recent.bytesRead).toBeLessThan(512_000);
  expect(recent.bytesRead).toBeLessThan(bytes);
  expect((await stat(join(store.root, "history.frames"))).size).toBe(bytes);
  const older = await store.history(recent.cursor);
  expect(older.characters).toBeLessThanOrEqual(64_000);
  expect(older.bytesRead).toBeLessThan(512_000);
});
it("shows corrupt/incomplete tails and never appends across them", async () => {
  const store = await open();
  await appendFile(join(store.root, "history.frames"), "incomplete");
  expect((await store.history()).incomplete).toBe(true);
  await expect(
    store.append({ id: randomUUID(), role: "human", at: new Date().toISOString(), text: "new" }),
  ).rejects.toThrow("incomplete tail");
  expect(await readFile(join(store.root, "history.frames"), "utf8")).toBe("incomplete");
});
it("does not silently recreate missing workspaces or malformed metadata", async () => {
  const store = await open();
  await store.close();
  await rm(store.workspace, { recursive: true });
  await expect(open()).rejects.toThrow();
  await mkdir(store.workspace, { mode: 0o700 });
  await writeFile(join(store.root, "state.json"), "{}");
  await expect(open()).rejects.toThrow();
});
it("refuses unsafe permissions and symbolic links", async () => {
  const store = await open();
  await store.close();
  await setMode(store.workspace, 0o755);
  await expect(open()).rejects.toThrow("permissions");
  await setMode(store.workspace, 0o700);
  const state = join(store.root, "state.json");
  const original = await readFile(state);
  await rm(state);
  const other = join(directory, "other");
  await writeFile(other, original, { mode: 0o600 });
  await symlink(other, state);
  await expect(open()).rejects.toThrow("Unsafe");
});
it("never displaces an unverifiable lock owner", async () => {
  const store = await open();
  await store.close();
  await createPrivateDirectory(join(store.root, ".writer"));
  await expect(open()).rejects.toThrow("cannot be verified");
});

it("pages every original Unicode fragment exactly once without gaps or duplication", async () => {
  const store = await open();
  const at = new Date().toISOString();
  const originals = [
    { id: randomUUID(), role: "human" as const, at, text: "Earlier request\n" },
    { id: randomUUID(), role: "assistant" as const, at, text: "😀文\n".repeat(100_000) },
    { id: randomUUID(), role: "human" as const, at, text: "Latest request\n" },
  ];
  for (const original of originals) await store.append(original);
  const pages: Awaited<ReturnType<RelayStore["history"]>>[] = [];
  let before: number | undefined;
  for (let count = 0; count < 32; count++) {
    const page = await store.history(before);
    expect(page.incomplete).toBe(false);
    expect(page.characters).toBeLessThanOrEqual(64_000);
    expect(page.bytesRead).toBeLessThan(512_000);
    pages.unshift(page);
    if (!page.older) break;
    if (before !== undefined) expect(page.cursor).toBeLessThan(before);
    before = page.cursor;
  }
  expect(pages[0]?.older).toBe(false);
  for (const original of originals)
    expect(
      pages
        .flatMap((page) => page.messages)
        .filter((message) => message.id === original.id)
        .map((message) => message.text)
        .join(""),
    ).toBe(original.text);
});

it("keeps every message of an older page that nearly fills the budget at a clean boundary", async () => {
  const store = await open();
  const at = new Date().toISOString();
  const earlier = { id: randomUUID(), role: "human" as const, at, text: "Earlier request\n" };
  const middle = { id: randomUUID(), role: "assistant" as const, at, text: "" };
  // Size the older page to land 10 characters under the 64,000-character budget: too little
  // room for a "partial excerpt" label, which used to be added after budgeting.
  const target = 64_000 - 10;
  const measure = (length: number) =>
    relayHistoryWindow([earlier, { ...middle, text: "m".repeat(length) }]).characters;
  middle.text = "m".repeat(40_000 + target - measure(40_000));
  expect(measure(middle.text.length)).toBe(target);
  const latest = { id: randomUUID(), role: "human" as const, at, text: "l".repeat(63_000) };
  for (const message of [earlier, middle, latest]) await store.append(message);
  const first = await store.history();
  expect(first.messages.map((message) => message.id)).toEqual([latest.id]);
  expect(first.older).toBe(true);
  const second = await store.history(first.cursor);
  // The page ends on a clean message boundary, so nothing is marked partial or dropped.
  expect(second.messages.map((message) => [message.id, message.partial])).toEqual([
    [earlier.id, false],
    [middle.id, false],
  ]);
  expect(second.messages.map((message) => message.text)).toEqual([earlier.text, middle.text]);
  expect(second.older).toBe(false);
});
it("persists incomplete evidence even when every retained frame is valid", async () => {
  const store = await open();
  await store.markIncomplete();
  await store.close();
  const reopened = await open();
  expect((await reopened.history()).incomplete).toBe(true);
});

it("never recreates metadata removed while the store is open", async () => {
  const store = await open();
  await rm(join(store.root, "state.json"));
  await expect(store.beginGeneration("another-run")).rejects.toThrow();
  await expect(stat(join(store.root, "state.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not overwrite externally changed metadata while the store is open", async () => {
  const store = await open();
  const path = join(store.root, "state.json");
  const changed = { ...JSON.parse(await readFile(path, "utf8")), generation: 42 };
  await writeFile(path, JSON.stringify(changed));
  await expect(store.beginGeneration("another-run")).rejects.toThrow("metadata changed");
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(changed);
});

it("marks invalid UTF-8 frames incomplete rather than silently replacing original bytes", async () => {
  const store = await open();
  const record = Buffer.from(
    JSON.stringify({
      id: randomUUID(),
      role: "human",
      at: new Date().toISOString(),
      text: "source",
      start: true,
    }),
  );
  const offset = record.indexOf(Buffer.from("source"));
  record[offset] = 0xff;
  await appendFile(
    join(store.root, "history.frames"),
    Buffer.concat([record, Buffer.from(`\n${record.length.toString(16).padStart(8, "0")}\n`)]),
  );
  expect((await store.history()).incomplete).toBe(true);
});

it("reads exact original Unicode source from both tail and middle display excerpts", async () => {
  const store = await open();
  const at = new Date().toISOString();
  const id = randomUUID();
  const original = "  Head\n" + "😀文\n".repeat(40_000) + "\nTail \t\n";
  await store.append({ id: randomUUID(), role: "human", at, text: "Before" });
  await store.append({ id, role: "assistant", at, text: original });
  await store.append({ id: randomUUID(), role: "human", at, text: "After" });
  const latest = await store.history();
  const middle = await store.history(latest.cursor);
  for (const page of [latest, middle]) {
    const excerpt = page.messages.find((message) => message.id === id);
    if (!excerpt?.sourceEnd) throw new Error("Missing source fixture");
    expect(excerpt.partial).toBe(true);
    let cursor: RelaySourceCursor | null = {
      direction: "backward",
      position: excerpt.sourceEnd,
      bound: page.sourceBound,
    };
    const parts: string[] = [];
    for (let count = 0; cursor && count < 100; count++) {
      const source = await store.source(id, cursor);
      expect(source.bytesRead).toBeLessThanOrEqual(132_106);
      parts.push(source.text);
      cursor = source.next;
    }
    expect(cursor).toBeNull();
    expect(parts.join("")).toBe(original);
    expect(page.characters).toBeLessThanOrEqual(64_000);
  }
});

it("pins source reads before later appended fragments and refuses wrong or missing source", async () => {
  const store = await open();
  const id = randomUUID();
  const at = new Date().toISOString();
  await store.append({ id, role: "human", at, text: "Original\n" });
  const history = await store.history();
  const position = history.messages[0]?.sourceEnd;
  if (!position) throw new Error("Missing source fixture");
  const cursor: RelaySourceCursor = {
    direction: "backward",
    position,
    bound: history.sourceBound,
  };
  await store.append({ id, role: "human", at, text: "Later continuation" }, false);
  expect(await store.source(id, cursor)).toMatchObject({ text: "Original\n", next: null });
  await expect(store.source(randomUUID(), cursor)).rejects.toThrow("incomplete");
  await expect(store.source(id, { ...cursor, bound: Number.MAX_SAFE_INTEGER })).rejects.toThrow(
    "unavailable",
  );
  await store.close();
  await expect(store.source(id, cursor)).rejects.toThrow("closed");
});

it("rejects corrupt source bodies rather than copying substituted UTF-8", async () => {
  const store = await open();
  const id = randomUUID();
  await store.append({ id, role: "assistant", at: new Date().toISOString(), text: "Original" });
  const history = await store.history();
  const position = history.messages[0]?.sourceEnd;
  if (!position) throw new Error("Missing source fixture");
  const path = join(store.root, "history.frames");
  const bytes = await readFile(path);
  bytes[bytes.indexOf(Buffer.from("Original"))] = 0xff;
  await writeFile(path, bytes, { mode: 0o600 });
  await expect(
    store.source(id, {
      direction: "backward",
      position,
      bound: history.sourceBound,
    }),
  ).rejects.toThrow("incomplete");
});

it.each(["same-size valid UTF-8", "identical replacement", "mutation before append"])(
  "rejects %s changes between pinned source pages",
  async (kind) => {
    const store = await open();
    const id = randomUUID();
    const at = new Date().toISOString();
    await store.append({ id, role: "assistant", at, text: "Original".repeat(8_000) });
    const history = await store.history();
    const position = history.messages[0]?.sourceEnd;
    if (!position) throw new Error("Missing source fixture");
    const first = await store.source(id, {
      direction: "backward",
      position,
      bound: history.sourceBound,
    });
    if (!first.next) throw new Error("Missing continuation");
    const path = join(store.root, "history.frames");
    const bytes = await readFile(path);
    if (kind === "identical replacement") {
      await rename(path, `${path}.retained`);
      createPrivateFileSync(path);
      await writeFile(path, bytes);
    } else {
      bytes[bytes.indexOf(Buffer.from("Original"))] = "X".charCodeAt(0);
      await writeFile(path, bytes);
    }
    if (kind === "mutation before append")
      await expect(
        store.append({ id: randomUUID(), role: "human", at, text: "New" }),
      ).rejects.toThrow("outside changes");
    await expect(store.source(id, first.next)).rejects.toThrow("outside changes");
    expect((await store.history()).incomplete).toBe(true);
  },
);
it("serializes bounded source reads with owned appends without changing the pinned message", async () => {
  const store = await open();
  const id = randomUUID();
  const at = new Date().toISOString();
  await store.append({ id, role: "human", at, text: "Original\n" });
  const history = await store.history();
  const position = history.messages[0]?.sourceEnd;
  if (!position) throw new Error("Missing source fixture");
  const cursor: RelaySourceCursor = { direction: "backward", position, bound: history.sourceBound };
  const [before, , after] = await Promise.all([
    store.source(id, cursor),
    store.append({ id, role: "human", at, text: "Later" }, false),
    store.source(id, cursor),
  ]);
  expect(before.text).toBe("Original\n");
  expect(after.text).toBe("Original\n");
});
it("recovers Relay storage from a stale pre-start self-PID lock left by a crashed container", async () => {
  const store = await open();
  const root = store.root;
  await store.close();
  stores.length = 0;

  const lock = join(root, ".writer");
  await createPrivateDirectory(lock);
  const staleOwner = join(lock, `owner-${process.pid}-${randomUUID()}`);
  await writeFile(staleOwner, "", { mode: 0o600 });
  const past = new Date(Date.now() - 3_600_000);
  await utimes(staleOwner, past, past);

  const recovered = await open();
  const at = new Date().toISOString();
  await recovered.append({ id: randomUUID(), role: "human", at, text: "Recovered after crash" });
  const history = await recovered.history();
  expect(history.messages.map((m) => m.text)).toContain("Recovered after crash");
});

it("reads bounded display pages that end on whole messages and chain back losslessly", async () => {
  const store = await open();
  const at = new Date().toISOString();
  const texts = Array.from({ length: 7 }, (_, index) => `Message ${index}`);
  // One message spans several frames, so a count limit must still finish it.
  texts[2] = "😀文".repeat(20_000);
  for (const text of texts) await store.append({ id: randomUUID(), role: "assistant", at, text });
  const pages = [];
  let before: number | undefined;
  do {
    const page = await store.history(before, [], 3);
    expect(page.messages.length).toBeLessThanOrEqual(3);
    expect(page.messages.some((message) => message.partial)).toBe(false);
    pages.unshift(page);
    before = page.cursor || undefined;
  } while (before !== undefined);
  expect(pages.flatMap((page) => page.messages.map((message) => message.text))).toEqual(texts);
  for (const limit of [0, 201, 1.5])
    await expect(store.history(undefined, [], limit)).rejects.toThrow("page size");
});

describe("journal identity changes (#962)", () => {
  const at = new Date().toISOString();
  const human = (text: string) => ({ id: randomUUID(), role: "human" as const, at, text });
  const journal = (store: RelayStore) => join(store.root, "history.frames");
  const texts = async (store: RelayStore) =>
    (await store.history()).messages.map((message) => message.text);
  /** A metadata-only change: same bytes, size and mtime, a later ctime. */
  async function touchMetadata(path: string) {
    const before = await stat(path, { bigint: true });
    await setMode(path, 0o600);
    const after = await stat(path, { bigint: true });
    expect([after.dev, after.ino, after.size, after.mtimeNs]).toEqual([
      before.dev,
      before.ino,
      before.size,
      before.mtimeNs,
    ]);
    if (!onWindows) expect(after.ctimeNs).not.toBe(before.ctimeNs);
  }

  it("re-adopts a ctime-only change after verifying its own frames", async () => {
    const store = await open();
    await store.append(human("First"));
    await touchMetadata(journal(store));
    expect(await store.history()).toMatchObject({ damaged: false, incomplete: false });
    await store.append(human("Second"));
    await touchMetadata(journal(store));
    await store.append(human("Third"));
    expect(await texts(store)).toEqual(["First", "Second", "Third"]);
    expect((await store.history()).incomplete).toBe(false);
  });

  it("tolerates a ctime-only change that lands during write validation", async () => {
    const store = await open();
    await store.append(human("Before"));
    const original = storage.relayFile;
    vi.spyOn(storage, "relayFile").mockImplementationOnce(async (...args) => {
      const handle = await original(...args);
      const write = handle.write.bind(handle) as (...input: unknown[]) => Promise<unknown>;
      const fstat = handle.stat.bind(handle) as (...input: unknown[]) => Promise<unknown>;
      let wrote = false;
      let touched = false;
      vi.spyOn(handle, "write").mockImplementation((async (...input: unknown[]) => {
        wrote = true;
        return write(...input);
      }) as never);
      vi.spyOn(handle, "stat").mockImplementation((async (...input: unknown[]) => {
        const result = await fstat(...input);
        // The descriptor has been read; the path entry is checked next.
        if (wrote && !touched) {
          touched = true;
          await setMode(journal(store), 0o600);
        }
        return result;
      }) as never);
      return handle;
    });
    await store.append(human("During"));
    vi.restoreAllMocks();
    await store.append(human("After"));
    expect(await texts(store)).toEqual(["Before", "During", "After"]);
  });

  it("keeps history continuous across a restart and a session rotation", async () => {
    const first = await open();
    await first.append(human("Before restart"));
    await first.close();
    stores = stores.filter((store) => store !== first);
    const second = await open();
    await touchMetadata(journal(second));
    await second.append(human("After restart"));
    await second.beginGeneration("run-rotated");
    await touchMetadata(journal(second));
    await second.append(human("After rotation"));
    expect(await texts(second)).toEqual(["Before restart", "After restart", "After rotation"]);
    expect((await second.history()).incomplete).toBe(false);
  });

  it("stays fatal when the journal is replaced, even by identical bytes", async () => {
    const store = await open();
    await store.append(human("Owned"));
    const copy = join(store.root, "copy.frames");
    await writeFile(copy, await readFile(journal(store)), { mode: 0o600 });
    await rename(copy, journal(store));
    const bytes = await readFile(journal(store));
    await expect(store.append(human("Not written"))).rejects.toMatchObject({
      stage: "validate",
      failure: "identity",
      fields: expect.arrayContaining(["ino"]),
    });
    expect(await readFile(journal(store))).toEqual(bytes);
    expect((await store.history()).damaged).toBe(true);
  });

  it("stays fatal when the journal is truncated", async () => {
    const store = await open();
    await store.append(human("Owned"));
    await store.append(human("Lost"));
    const bytes = await readFile(journal(store));
    await writeFile(journal(store), bytes.subarray(0, bytes.length - 1));
    await expect(store.append(human("Not written"))).rejects.toMatchObject({
      failure: "identity",
      fields: expect.arrayContaining(["size"]),
    });
    expect((await store.history()).damaged).toBe(true);
  });

  it("stays fatal when an outside writer appends during an owned write", async () => {
    const store = await open();
    await store.append(human("Owned"));
    const original = storage.relayFile;
    vi.spyOn(storage, "relayFile").mockImplementationOnce(async (...args) => {
      const handle = await original(...args);
      const write = handle.write.bind(handle) as (...input: unknown[]) => Promise<unknown>;
      vi.spyOn(handle, "write").mockImplementationOnce((async (...input: unknown[]) => {
        const result = await write(...input);
        await appendFile(journal(store), "outside");
        return result;
      }) as never);
      return handle;
    });
    await expect(store.append(human("Raced"))).rejects.toMatchObject({
      failure: "identity",
      fields: expect.arrayContaining(["size"]),
    });
    vi.restoreAllMocks();
    await expect(store.append(human("Not written"))).rejects.toMatchObject({
      failure: "identity",
    });
    expect((await store.history()).damaged).toBe(true);
  });

  it("stays fatal when same-size bytes change and only ctime shows it", async () => {
    const first = await open();
    await first.append(human("Owned"));
    await first.close();
    stores = stores.filter((store) => store !== first);
    // Whole seconds survive a utimes round trip, so the rewrite below can restore mtime exactly.
    await utimes(journal(first), 1_700_000_000, 1_700_000_000);
    const store = await open();
    const bytes = await readFile(journal(store));
    const tampered = Buffer.from(bytes.toString("utf8").replace("Owned", "Owner"));
    expect(tampered.length).toBe(bytes.length);
    await writeFile(journal(store), tampered);
    await utimes(journal(store), 1_700_000_000, 1_700_000_000);
    const info = await stat(journal(store), { bigint: true });
    expect(info.mtimeNs).toBe(1_700_000_000_000_000_000n);
    await expect(store.append(human("Not written"))).rejects.toMatchObject({
      failure: "identity",
      fields: ["ctimeNs"],
    });
    expect(await readFile(journal(store))).toEqual(tampered);
    expect((await store.history()).damaged).toBe(true);
  });
});
