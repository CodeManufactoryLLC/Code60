import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { logInputSchema } from "../bridge/index.js";
import type { RelayMessage } from "./relay-history.js";
import { RelayPersistenceError } from "./relay-persistence.js";
import { type RelayAppend, RelayStore } from "./relay-store.js";
import { RelayWriter } from "./relay-writer.js";

afterEach(() => vi.useRealTimers());
const message = (text: string): RelayMessage => ({
  id: randomUUID(),
  role: "assistant",
  at: new Date().toISOString(),
  text,
});
function fixture() {
  const saved: RelayAppend[] = [];
  const store = {
    appendBatch: vi.fn(async (batch: readonly RelayAppend[]) => {
      saved.push(...batch);
    }),
    markIncomplete: vi.fn(async () => {}),
  };
  const log = vi.fn();
  const changed = vi.fn();
  return { store, saved, log, changed, writer: new RelayWriter(store, log, changed) };
}

it("coalesces thousands of tiny chunks and flushes within 50 ms with exact Unicode", async () => {
  vi.useFakeTimers();
  const { writer, saved, store } = fixture();
  const source = message("");
  for (let i = 0; i < 3000; i++) writer.enqueue({ ...source, text: "😀文" }, i === 0);
  await vi.advanceTimersByTimeAsync(49);
  expect(store.appendBatch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(saved).toEqual([{ message: { ...source, text: "😀文".repeat(3000) }, start: true }]);
  expect(store.appendBatch).toHaveBeenCalledTimes(1);
  expect(writer.failed).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("flushes at 64 KiB and serializes chunks arriving during a slow write", async () => {
  const { writer, saved, store } = fixture();
  let release!: () => void;
  store.appendBatch.mockImplementationOnce(async (batch) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    saved.push(...batch);
  });
  const source = message("a".repeat(65536));
  writer.enqueue(source, true);
  expect(store.appendBatch).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 3000; i++) writer.enqueue({ ...source, text: "b" }, false);
  expect(store.appendBatch).toHaveBeenCalledTimes(1);
  release();
  await writer.flush();
  expect(store.appendBatch).toHaveBeenCalledTimes(2);
  expect(saved.map((item) => item.message.text).join("")).toBe(source.text + "b".repeat(3000));
  expect(saved.map((item) => item.start)).toEqual([true, false]);
});

it("includes in-flight data in the capacity limit and discards queued data on overflow", async () => {
  const { writer, saved, store, log } = fixture();
  let release!: () => void;
  store.appendBatch.mockImplementationOnce(async (batch) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    saved.push(...batch);
  });
  writer.enqueue(message("a".repeat(1_048_576)), true);
  writer.enqueue(message("b"), true);
  expect(writer.failed).toBe(true);
  expect(log.mock.calls[0]?.[0]).toMatchObject({
    persistenceStage: "queue",
    persistenceFailure: "capacity",
    queuedCharacters: 1_048_576,
  });
  release();
  await writer.flush();
  expect(saved).toHaveLength(1);
  expect(store.markIncomplete).toHaveBeenCalledTimes(1);
  writer.enqueue(message("discard"), true);
  await writer.flush();
  expect(store.appendBatch).toHaveBeenCalledTimes(1);
});

it("bounds metadata for distinct empty messages", async () => {
  const { writer, store } = fixture();
  for (let i = 0; i < 1025; i++) writer.enqueue(message(""), true);
  await writer.flush();
  expect(writer.failed).toBe(true);
  expect(store.appendBatch).not.toHaveBeenCalled();
  expect(store.markIncomplete).toHaveBeenCalledTimes(1);
});

it("keeps the first write failure and reports marker failure without source or raw exceptions", async () => {
  const { writer, store, log, changed } = fixture();
  store.appendBatch.mockRejectedValueOnce(
    new RelayPersistenceError(
      "sync",
      "io",
      Object.assign(new Error("secret prompt /private/path"), { code: "ENOSPC" }),
    ),
  );
  store.markIncomplete.mockRejectedValueOnce(new Error("secret marker failure"));
  writer.enqueue(message("secret message"), true);
  await writer.flush();
  writer.enqueue(message("later"), true);
  await writer.flush();
  expect(store.appendBatch).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledTimes(1);
  const records = log.mock.calls.map(([record]) => logInputSchema.parse(record));
  expect(records.map((record) => record.persistenceStage)).toEqual(["sync", "mark-incomplete"]);
  expect(records[0]?.errorCode).toBe("ENOSPC");
  expect(JSON.stringify(records)).not.toMatch(/secret|private/);
});

it("flushes message boundaries in order and leaves no timer after shutdown flush", async () => {
  vi.useFakeTimers();
  const { writer, saved, store } = fixture();
  const a = message("first");
  const b = { ...message("second"), role: "human" as const };
  writer.enqueue(a, true);
  writer.enqueue(b, true);
  await writer.flush();
  expect(saved).toEqual([
    { message: a, start: true },
    { message: b, start: true },
  ]);
  expect(store.appendBatch).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("marks the journal incomplete when capacity overflows just as a drain finishes", async () => {
  // The overflow can land at any microtask between the drain's last write and its cleanup;
  // try each position so the window cannot be missed.
  for (let depth = 0; depth < 8; depth++) {
    const { writer, store } = fixture();
    store.appendBatch.mockImplementationOnce(async () => {
      let tick = Promise.resolve();
      for (let step = 0; step < depth; step++) tick = tick.then(() => {});
      void tick.then(() => writer.enqueue(message("x".repeat(1_048_577)), true));
    });
    writer.enqueue(message("a".repeat(65_536)), true);
    await writer.flush();
    await vi.waitFor(() => expect(store.markIncomplete).toHaveBeenCalledTimes(1));
    expect(writer.failed).toBe(true);
  }
});

async function realStore() {
  const root = join(await realpath(await mkdtemp(join(tmpdir(), "code60-relay-writer-"))), "relay");
  const store = await RelayStore.open(root);
  const log = vi.fn();
  const changed = vi.fn();
  const journal = join(root, "history.frames");
  return {
    store,
    log,
    changed,
    journal,
    writer: new RelayWriter(store, log, changed),
    texts: async () => (await store.history()).messages.map((item) => item.text),
    async cleanup() {
      await store.close().catch(() => {});
      await rm(join(root, ".."), { recursive: true, force: true });
    },
  };
}

it.skipIf(process.platform === "win32")(
  "saves queued records in order exactly once across a ctime-only journal change (#962)",
  async () => {
    const fixture = await realStore();
    try {
      const { writer, journal, log, texts, store } = fixture;
      const markIncomplete = vi.spyOn(store, "markIncomplete");
      writer.enqueue(message("one"), true);
      await writer.flush();
      await chmod(journal, 0o600);
      writer.enqueue(message("two"), true);
      writer.enqueue(message("three"), true);
      await writer.flush();
      await chmod(journal, 0o600);
      writer.enqueue(message("four"), true);
      await writer.flush();
      expect(writer.failed).toBe(false);
      expect(log).not.toHaveBeenCalled();
      expect(markIncomplete).not.toHaveBeenCalled();
      expect(await texts()).toEqual(["one", "two", "three", "four"]);
      expect((await store.history()).incomplete).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  },
);

it("stops saving and records the gap when the journal is replaced (#962)", async () => {
  const fixture = await realStore();
  try {
    const { writer, journal, log, changed, store } = fixture;
    writer.enqueue(message("kept"), true);
    await writer.flush();
    const copy = `${journal}.copy`;
    await writeFile(copy, await readFile(journal), { mode: 0o600 });
    await rename(copy, journal);
    writer.enqueue(message("lost"), true);
    await writer.flush();
    expect(writer.failed).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    const [record] = log.mock.calls.map(([input]) => logInputSchema.parse(input));
    expect(record).toMatchObject({
      persistenceStage: "validate",
      persistenceFailure: "identity",
      changedIdentityFields: expect.arrayContaining(["ino"]),
    });
    writer.enqueue(message("never"), true);
    await writer.flush();
    expect(log).toHaveBeenCalledTimes(1);
    // The next turn after a restart sees the kept message and the recorded gap.
    await store.close();
    const reopened = await RelayStore.open(store.root);
    try {
      const history = await reopened.history();
      expect(history.messages.map((item) => item.text)).toEqual(["kept"]);
      expect(history.incomplete).toBe(true);
      expect(history.damaged).toBe(false);
    } finally {
      await reopened.close();
    }
  } finally {
    await fixture.cleanup();
  }
});
