import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { SavedChat } from "../bridge/index.js";
import { flushPrivateWrites, hostPlatform, privateDirectory } from "../platform/index.js";
import { ChatStore } from "./chat-store.js";
import { captureTask } from "./task-context.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function setup() {
  const parent = await mkdtemp(join(tmpdir(), "code60-chats-"));
  roots.push(parent);
  const root = join(parent, "state");
  await privateDirectory(root);
  const record: SavedChat = {
    format: 1,
    directoryId: randomUUID(),
    runId: "chat-1",
    provider: "claude",
    commandHash: "a".repeat(64),
    archived: false,
    selectedAt: 1,
    tasks: [],
  };
  return {
    root,
    record,
    store: new ChatStore(root),
    file: join(root, "chats", `${record.directoryId}.json`),
  };
}
it("roundtrips private records with frozen tasks and reads what tactic-era chats carry", async () => {
  const { root, record, store, file } = await setup();
  expect(await store.load()).toEqual({ chats: [], errors: [], notLoaded: 0 });
  await store.save(record);
  expect((await store.load()).chats[0]).not.toHaveProperty("tactic");
  const task = captureTask("Review task", 1, "/project");
  record.tasks.push(task);
  record.taskId = task.id;
  await store.save(record);
  record.title = "Named chat";
  record.archived = true;
  await store.save(record);
  expect((await new ChatStore(root).load()).chats).toEqual([record]);
  expect(JSON.parse(await readFile(file, "utf8")).tasks[0].title).toBe("Review task");
  // A chat saved while Code60 had tactics still loads.
  const legacy = {
    ...record,
    tactic: "independent-review",
    tasks: [{ ...task, tactic: { id: "independent-review", prompt: "Review." }, cleared: true }],
  };
  await store.save(legacy);
  expect((await new ChatStore(root).load()).errors).toEqual([]);
  // Windows keeps access in lists, not mode bits: there the host port judges the same privacy.
  if (process.platform === "win32")
    expect(hostPlatform().ownerOnly(file, await lstat(file))).toBe(true);
  else expect((await lstat(file)).mode & 0o777).toBe(0o600);
  await mkdir(join(root, record.directoryId));
  expect(await store.directory(record.directoryId)).toBe(join(root, record.directoryId));
  await expect(store.directory("../other")).rejects.toThrow();
});
it("loads the chat of an unreleased workstream as a campaign's", async () => {
  const { root, record, store, file } = await setup();
  await store.save(record);
  const id = randomUUID();
  await writeFile(file, JSON.stringify({ ...record, workstream: { id } }));
  expect(await new ChatStore(root).load()).toEqual({
    chats: [{ ...record, campaign: { id } }],
    errors: [],
    notLoaded: 0,
  });
});
it("reports malformed, oversized, and wrong-identity records without deleting them", async () => {
  const { record, store, file } = await setup();
  await store.save(record);
  for (const content of [
    "{",
    JSON.stringify({ ...record, directoryId: randomUUID() }),
    " ".repeat(16 * 1_048_576 + 1),
    JSON.stringify({ ...record, taskId: randomUUID() }),
    JSON.stringify({ ...record, tasks: Array(2).fill(captureTask("Task", 1, null)) }),
  ]) {
    await writeFile(file, content);
    const result = await store.load();
    expect(result.chats).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect((await lstat(file)).isFile()).toBe(true);
  }
});

it("bounds history reads and only accepts derived run files", async () => {
  const { root, record, store } = await setup();
  const run = join(root, record.directoryId, ".code60", "runs", record.runId);
  await mkdir(run, { recursive: true });
  const path = join(run, "run.json");
  await writeFile(path, "{}");
  expect(await store.readHistory(record.directoryId, record.runId, path)).toBe("{}");
  await expect(store.readHistory(record.directoryId, "../other", path)).rejects.toThrow();
  await expect(
    store.readHistory(record.directoryId, record.runId, join(root, "other")),
  ).rejects.toThrow("Unknown");
  for (const [name, size] of [
    ["run.json", 1_048_577],
    ["events.jsonl", 32 * 1_048_576 + 1],
  ] as const) {
    const file = await open(join(run, name), "w");
    try {
      await file.truncate(size);
    } finally {
      await file.close();
    }
    await expect(
      store.readHistory(record.directoryId, record.runId, join(run, name)),
    ).rejects.toThrow("oversized");
  }
});

it("rejects linked history files and every history ancestor", async () => {
  for (const components of [
    [".code60"],
    [".code60", "runs"],
    [".code60", "runs", "chat-1"],
    [".code60", "runs", "chat-1", "run.json"],
  ]) {
    const { root, record, store } = await setup();
    const parent = join(root, record.directoryId, ...components.slice(0, -1));
    await mkdir(parent, { recursive: true });
    const target = join(root, "elsewhere");
    if (components.length === 4) await writeFile(target, "{}");
    else await mkdir(target);
    await symlink(target, join(parent, components.at(-1) as string));
    await expect(
      store.readHistory(
        record.directoryId,
        record.runId,
        join(root, record.directoryId, ".code60", "runs", record.runId, "run.json"),
      ),
    ).rejects.toThrow(/Unsafe/);
  }
});
it("rejects linked records, metadata directories and saved chat directories", async () => {
  const { root, record, store, file } = await setup();
  await store.save(record);
  const target = join(root, "target");
  await writeFile(target, JSON.stringify(record));
  await rm(file);
  await symlink(target, file);
  expect((await store.load()).errors).toHaveLength(1);
  await expect(store.save(record)).rejects.toThrow("Unsafe");
  await symlink(join(root, "chats"), join(root, record.directoryId));
  await expect(store.directory(record.directoryId)).rejects.toThrow("unsafe");
  await rm(join(root, "chats"), { recursive: true });
  await mkdir(join(root, "elsewhere"));
  await symlink(join(root, "elsewhere"), join(root, "chats"));
  await expect(store.load()).rejects.toThrow();
});
it("preserves valid records after rejected writes and serializes concurrent writes", async () => {
  const { record, store } = await setup();
  await store.save(record);
  await expect(store.save({ ...record, format: 2 } as unknown as SavedChat)).rejects.toThrow();
  await Promise.all([
    store.save({ ...record, title: "First" }),
    store.save({ ...record, title: "Second" }),
  ]);
  expect((await store.load()).chats[0]?.title).toBe("Second");
});

it("reserves read-only snapshots between pending and subsequent metadata writes", async () => {
  const { record, store } = await setup();
  const first = store.save({ ...record, title: "Before" });
  const snapshot = store.snapshot();
  const next = store.save({ ...record, title: "After" });
  await first;
  expect((await snapshot).chats[0]?.title).toBe("Before");
  await next;
  expect((await store.snapshot()).chats[0]?.title).toBe("After");
});

it("removes one chat's record and folder, and refuses any id that is not a chat's", async () => {
  const { root, record, store } = await setup();
  const kept = { ...record, directoryId: randomUUID(), runId: "chat-2" };
  await store.save(record);
  await store.save(kept);
  for (const chat of [record, kept])
    await mkdir(join(root, chat.directoryId, ".code60"), { recursive: true });
  // A path, not a generated id, never reaches the filesystem.
  await expect(store.remove("../state")).rejects.toThrow();
  await expect(store.remove("chats")).rejects.toThrow();
  expect(await store.remove(record.directoryId)).toEqual([]);
  expect((await store.load()).chats.map((chat) => chat.runId)).toEqual(["chat-2"]);
  await expect(lstat(join(root, record.directoryId))).rejects.toThrow();
  expect((await lstat(join(root, kept.directoryId))).isDirectory()).toBe(true);
  expect((await lstat(root)).isDirectory()).toBe(true);
});

it("saves an archived chat's archive time at format 3 and refuses a mismatched format", async () => {
  const { record, store } = await setup();
  await store.save({ ...record, archived: true, archivedAt: 5, format: 3 });
  expect((await store.load()).chats[0]).toMatchObject({ format: 3, archivedAt: 5 });
  await expect(store.save({ ...record, archived: true, archivedAt: 5 })).rejects.toThrow(
    "Unexpected saved chat format",
  );
});

it("holds its writes back while exclusive work reads and writes", async () => {
  const { record, store } = await setup();
  await store.save(record);
  const order: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = store.exclusive(async (own) => {
    const [read] = (await own.load()).chats;
    order.push(`read ${read?.title ?? "none"}`);
    await gate;
    await own.save({ ...record, title: "Exclusive" });
    order.push("exclusive wrote");
  });
  // A save that arrives meanwhile waits until the exclusive work is done.
  const later = store.save({ ...record, title: "Later" }).then(() => order.push("later wrote"));
  await vi.waitFor(() => expect(order).toEqual(["read none"]));
  release();
  await Promise.all([held, later]);
  expect(order).toEqual(["read none", "exclusive wrote", "later wrote"]);
  expect((await store.load()).chats[0]?.title).toBe("Later");
  expect(await store.holds(record.directoryId)).toBe(true);
  await store.exclusive((own) => own.remove(record.directoryId));
  expect(await store.holds(record.directoryId)).toBe(false);
});

it("shares one store, and so one write queue, per chat root", async () => {
  const { root } = await setup();
  expect(ChatStore.at(root)).toBe(ChatStore.at(root));
  expect(ChatStore.at(join(root, "other"))).not.toBe(ChatStore.at(root));
});

it("loads every saved chat past the new-chat cap and refuses the next one with a reason (#1160)", async () => {
  const { root, record, store } = await setup();
  await store.save(record);
  // More chat files than the store lets a person create, as an older build or a copy can leave.
  const extra = Array.from({ length: 501 }, () => ({ ...record, directoryId: randomUUID() }));
  await Promise.all(
    extra.map((chat) =>
      writeFile(join(root, "chats", `${chat.directoryId}.json`), JSON.stringify(chat)),
    ),
  );
  const loaded = await new ChatStore(root).load();
  expect(loaded.errors).toEqual([]);
  expect(loaded.chats).toHaveLength(502);
  // An existing chat still saves; a new one is refused with what to do about it.
  await expect(store.save({ ...record, title: "Renamed" })).resolves.toBeUndefined();
  await expect(store.save({ ...record, directoryId: randomUUID() })).rejects.toThrow(
    /500 saved chats.*Delete/,
  );
});

it("loads healthy chats up to the total size limit and reports the rest as not loaded, never unreadable (#1161)", async () => {
  const { root, record, store } = await setup();
  await store.save(record);
  // Six healthy records of 0.9 MiB (trailing whitespace is valid JSON) against a 4 MiB total.
  const padding = " ".repeat(0.9 * 1_048_576);
  const large = Array.from({ length: 6 }, () => ({ ...record, directoryId: randomUUID() }));
  for (const chat of large)
    await writeFile(
      join(root, "chats", `${chat.directoryId}.json`),
      `${JSON.stringify(chat)}${padding}`,
    );
  const loaded = await new ChatStore(root, {
    recordBytes: 1_048_576,
    totalBytes: 4 * 1_048_576,
  }).load();
  // Four large ones and the small one fit; the other two are past the total, and say so.
  expect(loaded.chats).toHaveLength(5);
  expect(loaded.errors).toHaveLength(2);
  for (const error of loaded.errors) {
    expect(error).toMatch(/was not loaded: .*total size limit/);
    expect(error).not.toMatch(/could not be read/);
  }
  // With the default limits every one of them loads.
  expect((await new ChatStore(root).load()).chats).toHaveLength(7);
});

it("leaves out the least recently used chats past the total size limit, and counts them (#1161)", async () => {
  const { root, record } = await setup();
  await privateDirectory(join(root, "chats"));
  const padding = " ".repeat(0.9 * 1_048_576);
  // The oldest sorts first by name, so reading in directory order would load it.
  const ids = [
    "00000000-0000-4000-8000-000000000001",
    "77777777-0000-4000-8000-000000000002",
    "ffffffff-0000-4000-8000-000000000003",
  ];
  for (const [index, directoryId] of ids.entries()) {
    const path = join(root, "chats", `${directoryId}.json`);
    await writeFile(path, `${JSON.stringify({ ...record, directoryId })}${padding}`);
    const when = new Date(Date.UTC(2026, 0, 1 + index));
    await utimes(path, when, when);
  }
  const loaded = await new ChatStore(root, {
    recordBytes: 1_048_576,
    totalBytes: 2 * 1_048_576,
  }).load();
  expect(loaded.chats.map((chat) => chat.directoryId)).toEqual([ids[2], ids[1]]);
  expect(loaded.notLoaded).toBe(1);
  expect(loaded.errors).toEqual([expect.stringContaining("(00000000) was not loaded")]);
});

it("leaves a saved chat record for the turn flush, which flushes it once (#1162)", async () => {
  const { record, store, file } = await setup();
  await flushPrivateWrites();
  await store.save(record);
  await store.save({ ...record, title: "Renamed" });
  await store.save({ ...record, title: "Renamed again" });
  // Three saves replaced one file: it is flushed once, with the folder that holds its name.
  const flushed = await flushPrivateWrites();
  expect(flushed.files).toEqual([file]);
  expect(flushed.directories).toContain(join(file, ".."));
  expect(flushed.failures).toEqual([]);
  expect(await flushPrivateWrites()).toEqual({ files: [], directories: [], failures: [] });
});
