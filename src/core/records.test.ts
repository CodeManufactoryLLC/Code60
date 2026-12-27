import { join, resolve, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultDeps } from "./index.js";
import { attachRunOwnerResolver, createRecordStore, type RecordFs } from "./records.js";
import type { RunRecord } from "./types.js";

const root = resolve("record-store-fixture");
const alias = resolve("record-store-alias");
const missing = () => Object.assign(new Error("Missing fixture"), { code: "ENOENT" });
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const record = (id = "r1"): RunRecord => ({
  id,
  agent: "claude",
  status: "queued",
  firstPrompt: "fixture",
  turns: 0,
  base: null,
  branch: null,
  worktree: root,
  ownerPid: 1,
  startedAt: "2026-01-01T00:00:00Z",
});

function memoryFs() {
  const files = new Map<string, string>();
  const canonical = (path: string) => path.replace(alias, root);
  const fs = {
    recordStoreScope: {},
    realpath: vi.fn(async (path: string) => canonical(path)),
    mkdir: vi.fn(async () => {}),
    writeFile: vi.fn(async (path: string, data: string) => {
      const key = canonical(path);
      if (files.has(key)) throw Object.assign(new Error("Exists"), { code: "EEXIST" });
      files.set(key, data);
    }),
    appendFile: vi.fn(async (path: string, data: string) => {
      const key = canonical(path);
      files.set(key, (files.get(key) ?? "") + data);
    }),
    rename: vi.fn(async (from: string, to: string) => {
      const content = files.get(canonical(from));
      if (content === undefined) throw missing();
      files.set(canonical(to), content);
      files.delete(canonical(from));
    }),
    readFile: vi.fn(async (path: string) => {
      const content = files.get(canonical(path));
      if (content === undefined) throw missing();
      return content;
    }),
    readdir: vi.fn(async (path: string) => {
      const prefix = `${canonical(path)}${sep}`;
      return [
        ...new Set(
          [...files.keys()]
            .filter((key) => key.startsWith(prefix))
            .map((key) => key.slice(prefix.length).split(/[\\/]/)[0] as string),
        ),
      ];
    }),
    rm: vi.fn(async (path: string) => {
      files.delete(canonical(path));
    }),
  } satisfies RecordFs;
  return fs;
}

describe("shared record-store coordination", () => {
  it("saves nested project records within the Windows private-path limit", async () => {
    const fs = memoryFs();
    const directory = join(root, "project".padEnd(182 - root.length - 1, "x"));
    const id = "20261116-170358-b546d5";
    const write = fs.writeFile.getMockImplementation();
    if (!write) throw new Error("Missing fixture writer");
    fs.writeFile.mockImplementation(async (path, data) => {
      if (path.length > 247) throw new Error("Unsupported Windows path");
      await write(path, data);
    });
    const store = createRecordStore(fs, directory);
    expect(join(directory, id, "run.json")).toHaveLength(214);
    await store.save(record(id));
    await store.save({ ...record(id), status: "running" });
    expect((await store.read(id)).status).toBe("running");
    expect(await fs.readdir(join(directory, id))).toEqual(["run.json"]);
    const temporaryPaths = fs.writeFile.mock.calls.map(([path]) => path);
    expect(new Set(temporaryPaths).size).toBe(2);
    for (const path of temporaryPaths) expect(path.length).toBeLessThanOrEqual(247);
  });

  it("shares native storage scope across independently created dependencies", () => {
    expect(defaultDeps().fs.recordStoreScope).toBe(defaultDeps().fs.recordStoreScope);
  });

  it("serializes aliased same-run writes across wrappers without blocking another run", async () => {
    const fs = memoryFs();
    const write = fs.writeFile.getMockImplementation();
    if (!write) throw new Error("Missing fixture writer");
    const entered = deferred();
    const release = deferred();
    fs.writeFile.mockImplementationOnce(async (path, data) => {
      entered.resolve();
      await release.promise;
      await write(path, data);
    });
    const a = createRecordStore(fs, root);
    const b = createRecordStore({ ...fs }, alias);
    const first = a.save(record());
    await entered.promise;
    const second = b.save({ ...record(), status: "running" });
    try {
      await b.appendEvent({ runId: "other", at: "t", type: "message", text: "independent" });
      expect(fs.writeFile).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await Promise.allSettled([first, second]);
    }
    await Promise.all([first, second]);
    expect((await a.read("r1")).status).toBe("running");
    expect(await b.readEvents("other")).toHaveLength(1);
    expect(await fs.readdir(join(root, "r1"))).toEqual(["run.json"]);
  });

  it("waits for same-run appends before reading live transcripts across aliases", async () => {
    const fs = memoryFs();
    const append = fs.appendFile.getMockImplementation();
    if (!append) throw new Error("Missing fixture writer");
    const entered = deferred();
    const release = deferred();
    fs.appendFile.mockImplementationOnce(async (path, data) => {
      await append(path, data.slice(0, 10));
      entered.resolve();
      await release.promise;
      await append(path, data.slice(10));
    });
    const a = createRecordStore(fs, root);
    const b = createRecordStore({ ...fs }, alias);
    const event = { runId: "r1", at: "t", type: "message" as const, text: "one\ntwo" };
    const writing = a.appendEvent(event);
    await entered.promise;
    const reading = b.readEvents("r1");
    try {
      await b.appendEvent({ ...event, runId: "other" });
      expect(await b.readEvents("other")).toHaveLength(1);
      expect(fs.readFile).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await writing;
    }
    expect(await reading).toEqual([event]);
  });

  it("serializes 600 ordered fragments around a delayed failed read without poisoning the writer", async () => {
    const fs = memoryFs();
    const a = createRecordStore(fs, root);
    const b = createRecordStore({ ...fs }, alias);
    const event = (i: number) => ({
      runId: "r1",
      at: "t",
      type: "message" as const,
      text: `${i} \n`,
    });
    await Promise.all(Array.from({ length: 300 }, (_, i) => a.appendEvent(event(i))));
    const entered = deferred();
    const release = deferred();
    fs.readFile.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      throw new Error("Fixture read failure");
    });
    const reading = b.readEvents("r1");
    const rejected = expect(reading).rejects.toThrow("Could not read the history");
    await entered.promise;
    const writesBefore = fs.appendFile.mock.calls.length;
    const writing = Promise.all(
      Array.from({ length: 300 }, (_, i) => a.appendEvent(event(300 + i))),
    );
    try {
      await b.appendEvent({ ...event(0), runId: "other" });
      expect(fs.appendFile.mock.calls.length).toBe(writesBefore + 1);
    } finally {
      release.resolve();
    }
    await rejected;
    await writing;
    expect(await b.readEvents("r1")).toEqual(Array.from({ length: 600 }, (_, i) => event(i)));
  });

  it("deduplicates only in-flight aliased listings and isolates returned records", async () => {
    const fs = memoryFs();
    const a = createRecordStore(fs, root);
    const b = createRecordStore({ ...fs }, alias);
    await a.save(record());
    const read = fs.readdir.getMockImplementation();
    if (!read) throw new Error("Missing fixture reader");
    const release = deferred();
    fs.readdir.mockImplementationOnce(async (path) => {
      await release.promise;
      return read(path);
    });
    const first = a.list();
    const second = b.list();
    await vi.waitFor(() => expect(fs.readdir).toHaveBeenCalledTimes(1));
    release.resolve();
    const [left, right] = await Promise.all([first, second]);
    expect(fs.readdir).toHaveBeenCalledTimes(1);
    expect(fs.readFile).toHaveBeenCalledTimes(1);
    expect(left).toEqual(right);
    if (left[0]) left[0].status = "failed";
    expect(right[0]?.status).toBe("queued");
    await b.save({ ...record(), status: "running" });
    expect((await a.list())[0]?.status).toBe("running");
    expect(fs.readdir).toHaveBeenCalledTimes(2);
  });

  it("does not coalesce strict indexing with tolerant history listings", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    await store.save(record());
    fs.readFile.mockRejectedValue(new Error("Corrupt record"));
    const [normal, strict] = await Promise.allSettled([store.list(), store.list(true)]);
    expect(normal).toEqual({ status: "fulfilled", value: [] });
    expect(strict.status).toBe("rejected");
  });

  it.each(["readFile", "readdir"] as const)(
    "does not bypass a different injected %s policy through listing deduplication",
    async (method) => {
      const fs = memoryFs();
      const a = createRecordStore(fs, root);
      await a.save(record());
      const read = fs.readdir.getMockImplementation();
      if (!read) throw new Error("Missing fixture reader");
      const entered = deferred();
      const release = deferred();
      fs.readdir.mockImplementationOnce(async (path) => {
        entered.resolve();
        await release.promise;
        return read(path);
      });
      const b = createRecordStore(
        {
          ...fs,
          ...(method === "readFile"
            ? {
                readFile: async () => {
                  throw new Error("Restricted read");
                },
              }
            : { readdir: async () => [] }),
        },
        alias,
      );
      const first = a.list();
      await entered.promise;
      const second = b.list();
      try {
        await b.appendEvent({ runId: "other", at: "t", type: "message", text: "independent" });
      } finally {
        release.resolve();
      }
      const [unrestricted, restricted] = await Promise.all([first, second]);
      expect(unrestricted).toHaveLength(1);
      expect(restricted).toEqual([]);
    },
  );

  it("keeps unrelated injected filesystems separate even at an identical path", async () => {
    const a = createRecordStore(memoryFs(), root);
    const b = createRecordStore(memoryFs(), root);
    await Promise.all([a.save(record("first")), b.save(record("second"))]);
    const [left, right] = await Promise.all([a.list(), b.list()]);
    expect(left.map((item) => item.id)).toEqual(["first"]);
    expect(right.map((item) => item.id)).toEqual(["second"]);
  });

  it("canonicalizes the existing ancestor before a new record directory exists", async () => {
    const fs = memoryFs();
    fs.realpath.mockImplementation(async (path) => {
      if (path === join(root, "code60", "runs") || path === join(root, "code60")) throw missing();
      return path;
    });
    const store = createRecordStore(fs, join(root, "code60", "runs"));
    await store.save(record());
    expect(fs.realpath.mock.calls.map(([path]) => path)).toEqual([
      join(root, "code60", "runs"),
      join(root, "code60"),
      root,
    ]);
    expect((await store.list())[0]?.id).toBe("r1");
  });

  it("reads events after a cursor, counting unstamped, stale and newer-version events", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    const line = (value: object) => `${JSON.stringify({ runId: "r1", at: "t", ...value })}\n`;
    await fs.appendFile(
      join(root, "r1", "events.jsonl"),
      [
        // Written before sequence numbers existed: positions 1 and 2.
        line({ type: "message", text: "one" }),
        line({ type: "message", text: "two" }),
        line({ seq: 5, type: "message", text: "five" }),
        // A type from a newer version is skipped but still moves the cursor.
        line({ seq: 6, type: "from-the-future" }),
        // Unstamped (written by reconciliation) and stale numbers follow their predecessor.
        line({ type: "status", status: "interrupted" }),
        line({ seq: 2, type: "message", text: "eight" }),
      ].join(""),
    );
    const texts = (events: Awaited<ReturnType<typeof store.readEvents>>) =>
      events.map((event) => (event.type === "message" ? event.text : event.type));

    const all = await store.eventsAfter("r1", 0);
    expect(texts(all.events)).toEqual(["one", "two", "five", "status", "eight"]);
    expect(all.cursor).toBe(8);
    expect(all.events).toEqual(await store.readEvents("r1"));
    expect(texts((await store.eventsAfter("r1", 2)).events)).toEqual(["five", "status", "eight"]);
    expect(texts((await store.eventsAfter("r1", 6)).events)).toEqual(["status", "eight"]);
    expect(await store.eventsAfter("r1", 8)).toEqual({ events: [], cursor: 8 });
    await expect(store.eventsAfter("missing", 0)).rejects.toThrow("Could not read the history");
  });

  it("loads a run saved before limit stops existed, unchanged (REQ-4.3)", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    // A finished headless run as an older build wrote it: no autoContinues on the record, a
    // max_tokens turn saved as failed, and an early turnEnd without any outcome.
    const saved = { ...record(), status: "failed", turns: 2, reason: "turn 2 ended: max_tokens" };
    await fs.writeFile(join(root, "r1", "run.json"), JSON.stringify(saved));
    const line = (value: object) => `${JSON.stringify({ runId: "r1", at: "t", ...value })}\n`;
    await fs.appendFile(
      join(root, "r1", "events.jsonl"),
      [
        line({ seq: 1, type: "prompt", turn: 1, text: "do it" }),
        line({ seq: 2, type: "turnEnd", turn: 1, stopReason: "end_turn" }),
        line({ seq: 3, type: "prompt", turn: 2, text: "more" }),
        line({ seq: 4, type: "turnEnd", turn: 2, stopReason: "max_tokens", outcome: "failed" }),
      ].join(""),
    );

    const loaded = await store.read("r1");
    expect(loaded).toMatchObject({ status: "failed", reason: "turn 2 ended: max_tokens" });
    expect(loaded).not.toHaveProperty("autoContinues");
    const turnEnds = (await store.readEvents("r1")).filter((event) => event.type === "turnEnd");
    expect(turnEnds).toEqual([
      expect.not.objectContaining({ outcome: expect.anything() }),
      expect.objectContaining({ stopReason: "max_tokens", outcome: "failed" }),
    ]);
    expect(await store.list(true)).toEqual([loaded]);
  });

  it("coalesces queued event appends without moving them across run.json saves", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    const other = createRecordStore({ ...fs }, alias);
    await other.list();
    const append = fs.appendFile.getMockImplementation();
    if (!append) throw new Error("Missing fixture appender");
    const entered = deferred();
    const release = deferred();
    fs.appendFile.mockImplementationOnce(async (path, data) => {
      entered.resolve();
      await release.promise;
      await append(path, data);
    });
    const event = (text: string) =>
      store.appendEvent({ runId: "r1", at: "t", type: "message", text });
    const first = event("0");
    await entered.promise;
    const queued = [event("1"), event("2")];
    const saved = other.save(record());
    const later = [event("3"), event("4")];
    release.resolve();
    await Promise.all([first, ...queued, saved, ...later]);
    expect(fs.appendFile.mock.calls.map(([, data]) => data.split("\n").length - 1)).toEqual([
      1, 2, 2,
    ]);
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    const appends = fs.appendFile.mock.invocationCallOrder;
    const save = fs.writeFile.mock.invocationCallOrder[0] as number;
    expect(appends[1]).toBeLessThan(save);
    expect(appends[2]).toBeGreaterThan(save);
    expect(
      (await store.readEvents("r1")).map((entry) => (entry.type === "message" ? entry.text : "")),
    ).toEqual(["0", "1", "2", "3", "4"]);
  });

  it("splits queued append batches at the character bound without losing events", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    const entered = deferred();
    const release = deferred();
    const append = fs.appendFile.getMockImplementation();
    if (!append) throw new Error("Missing fixture appender");
    fs.appendFile.mockImplementationOnce(async (path, data) => {
      entered.resolve();
      await release.promise;
      await append(path, data);
    });
    const event = (text: string) =>
      store.appendEvent({ runId: "r1", at: "t", type: "message", text });
    const first = event("held");
    await entered.promise;
    const overhead = JSON.stringify({ runId: "r1", at: "t", type: "message", text: "" }).length + 1;
    const text = "x".repeat(524_288 - overhead);
    const queued = [event(text), event(text), event("last")];
    release.resolve();
    await Promise.all([first, ...queued]);
    expect(fs.appendFile).toHaveBeenCalledTimes(3);
    for (const [, data] of fs.appendFile.mock.calls)
      expect(data.length).toBeLessThanOrEqual(1_048_576);
    expect(
      (await store.readEvents("r1")).map((entry) => (entry.type === "message" ? entry.text : "")),
    ).toEqual(["held", text, text, "last"]);
  });

  it("rejects every event in a failed coalesced append and accepts later events", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    const entered = deferred();
    const release = deferred();
    fs.appendFile.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
    });
    fs.appendFile.mockRejectedValueOnce(new Error("Append failed"));
    const event = (text: string) =>
      store.appendEvent({ runId: "r1", at: "t", type: "message", text });
    const first = event("held");
    await entered.promise;
    const failed = [event("a"), event("b")].map((promise) =>
      expect(promise).rejects.toThrow("Append failed"),
    );
    release.resolve();
    await first;
    await Promise.all(failed);
    await event("after");
    expect(fs.appendFile).toHaveBeenCalledTimes(3);
    expect(
      (await store.readEvents("r1")).map((entry) => (entry.type === "message" ? entry.text : "")),
    ).toEqual(["after"]);
  });

  it("releases failed writes and listings and retries failed canonicalization", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    fs.realpath.mockRejectedValueOnce(new Error("Unavailable"));
    await expect(store.save(record())).rejects.toThrow("Unavailable");
    fs.writeFile.mockRejectedValueOnce(new Error("Write failed"));
    await expect(store.save(record())).rejects.toThrow("Write failed");
    await store.save(record());
    fs.readdir.mockRejectedValueOnce(new Error("Read failed"));
    await expect(store.list()).rejects.toThrow("Read failed");
    expect(await store.list()).toHaveLength(1);
    expect(await fs.readdir(join(root, "r1"))).toEqual(["run.json"]);
  });

  it("keeps a delivered text once under its content hash and reads it back", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    const sha256 = await store.putBlob("the delivered prompt");
    expect(sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await store.putBlob("the delivered prompt")).toBe(sha256);
    // The second put found the file and wrote nothing.
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    expect(await store.readBlob(sha256)).toBe("the delivered prompt");
    expect(await store.readBlob("0".repeat(64))).toBeUndefined();
    expect(await store.readBlob("../r1/run.json")).toBeUndefined();
    // Blobs sit beside the runs and are never listed as one.
    await store.save(record());
    expect((await store.list()).map((entry) => entry.id)).toEqual(["r1"]);
    expect(await fs.readdir(root)).toEqual(["_blobs", "r1"]);
  });

  it("removes its temporary file and reports a delivered text it could not keep", async () => {
    const fs = memoryFs();
    const store = createRecordStore(fs, root);
    fs.rename.mockRejectedValueOnce(new Error("Disk is full"));
    await expect(store.putBlob("text")).rejects.toThrow("Disk is full");
    expect(await fs.readdir(root)).toEqual([]);
    fs.readFile.mockRejectedValueOnce(new Error("Unreadable"));
    await expect(store.readBlob("a".repeat(64))).rejects.toThrow("Unreadable");
  });
});

describe("worker owners on run records (REQ-1.4, REQ-1.6, REQ-2.1, REQ-2.2)", () => {
  const relayed = (id: string): RunRecord => ({
    ...record(id),
    owner: "relay",
    firstPromptSender: { from: { kind: "agent", role: "relay", id: "conv" } },
  });
  const fromChat = (id: string): RunRecord => ({
    ...record(id),
    firstPromptSender: { from: { kind: "agent", role: "chat", id: "chat-folder" } },
  });
  /** Writes a record as an older version did, straight to the file, without an owner. */
  const writeOld = async (fs: ReturnType<typeof memoryFs>, dir: string, run: RunRecord) =>
    fs.writeFile(join(dir, run.id, "run.json"), JSON.stringify(run));
  const savedOwner = async (fs: ReturnType<typeof memoryFs>, dir: string, id: string) =>
    (JSON.parse(await fs.readFile(join(dir, id, "run.json"))) as RunRecord).ownerAddress;

  it("gives an older Relay worker its owner on read, writes it with the next save and keeps it", async () => {
    const fs = memoryFs();
    const dir = join(root, "owners-relay");
    await writeOld(fs, dir, relayed("r1"));
    const store = createRecordStore(fs, dir);
    const read = await store.read("r1");
    expect(read.ownerAddress).toBe("relay");
    expect(await savedOwner(fs, dir, "r1")).toBeUndefined();
    await store.save({ ...read, status: "running" });
    expect(await savedOwner(fs, dir, "r1")).toBe("relay");
    // A copy that left the owner out keeps it; a different one is refused.
    const { ownerAddress: _owner, ...without } = read;
    await store.save({ ...without, status: "idle" });
    expect(await savedOwner(fs, dir, "r1")).toBe("relay");
    await expect(store.save({ ...read, ownerAddress: "chat:someone" })).rejects.toThrow(
      "The owner of run 'r1' cannot change",
    );
    expect((await store.read("r1")).status).toBe("idle");
  });

  it("refuses to change the owner a worker was dispatched with", async () => {
    const store = createRecordStore(memoryFs(), join(root, "owners-new"));
    await store.save({ ...record("r2"), ownerAddress: "assistant:helper" });
    await expect(store.save({ ...record("r2"), ownerAddress: "relay" })).rejects.toThrow(
      "cannot change",
    );
    expect((await store.read("r2")).ownerAddress).toBe("assistant:helper");
  });

  it("asks the host for a chat's worker, and leaves an underivable one to the person", async () => {
    const fs = memoryFs();
    const dir = join(root, "owners-chat");
    await writeOld(fs, dir, fromChat("r3"));
    await writeOld(fs, dir, record("r4"));
    await writeOld(fs, dir, fromChat("r5"));
    const store = createRecordStore(fs, dir);
    // No resolver yet: nothing is guessed at, and nothing is fixed.
    expect((await store.read("r3")).ownerAddress).toBeUndefined();
    attachRunOwnerResolver((run) =>
      run.firstPromptSender?.from.id === "chat-folder" ? "chat:run-9" : undefined,
    );
    try {
      expect((await store.read("r3")).ownerAddress).toBe("chat:run-9");
      expect((await store.list()).map((run) => run.ownerAddress)).toEqual([
        "chat:run-9",
        undefined,
        "chat:run-9",
      ]);
      // A run a person started has no dispatching conversation (REQ-2.2).
      expect((await store.read("r4")).ownerAddress).toBeUndefined();
      // A resolver that names no valid address, or throws, gives none.
      attachRunOwnerResolver(() => "person" as never);
      await writeOld(fs, dir, fromChat("r7"));
      expect((await store.read("r7")).ownerAddress).toBeUndefined();
      attachRunOwnerResolver(() => {
        throw new Error("not ready");
      });
      await writeOld(fs, dir, fromChat("r6"));
      expect((await store.read("r6")).ownerAddress).toBeUndefined();
    } finally {
      attachRunOwnerResolver(undefined);
    }
  });
});

describe("the turn flush (#1162)", () => {
  const event = { runId: "r1", at: "t", type: "message" as const, text: "one" };

  it("flushes once, after the run's queued writes, and never while they are written", async () => {
    const fs = memoryFs();
    const order: string[] = [];
    const flush = vi.fn(async () => {
      order.push("flush");
      return { files: [], directories: [], failures: [] };
    });
    const append = fs.appendFile.getMockImplementation();
    if (!append) throw new Error("Missing fixture writer");
    const release = deferred();
    fs.appendFile.mockImplementation(async (path, data) => {
      await release.promise;
      await append(path, data);
      order.push("append");
    });
    const store = createRecordStore({ ...fs, flush }, root);
    await store.save(record());
    const writing = Promise.all(
      Array.from({ length: 500 }, (_, seq) => store.appendEvent({ ...event, seq: seq + 1 })),
    );
    const flushing = store.flush?.("r1");
    release.resolve();
    await writing;
    await flushing;
    expect(flush).toHaveBeenCalledTimes(1);
    expect(order.at(-1)).toBe("flush");
    expect(order.filter((entry) => entry === "flush")).toHaveLength(1);
    expect(await store.readEvents("r1")).toHaveLength(500);
  });

  it("rejects when a file could not be flushed, naming the first, and keeps what was written", async () => {
    const fs = memoryFs();
    const failures = [
      { path: join(root, "r1", "events.jsonl"), error: new Error("input/output error") },
      { path: join(root, "r1", "run.json"), error: "EIO" },
    ];
    const store = createRecordStore(
      { ...fs, flush: async () => ({ files: [], directories: [], failures }) },
      root,
    );
    await store.appendEvent(event);
    await expect(store.flush?.("r1")).rejects.toThrow(
      `2 of the files written could not be flushed, the first '${failures[0]?.path}': input/output error`,
    );
    expect(await store.readEvents("r1")).toEqual([event]);
  });

  it("does nothing on a filesystem that has nothing to flush", async () => {
    const store = createRecordStore(memoryFs(), root);
    await store.appendEvent(event);
    await expect(store.flush?.("r1")).resolves.toBeUndefined();
  });

  it("flushes the real private filesystem's writes through the platform", () => {
    expect(defaultDeps().fs).toHaveProperty("flush");
  });
});
