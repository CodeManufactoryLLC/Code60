import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseValue, type SavedChat, savedChatSchema, withCampaignKey } from "../bridge/index.js";
import {
  atomicReplace,
  hostPlatform,
  PRIVATE_FILE_MODE,
  privateDirectory,
  writePrivateFile,
} from "../platform/index.js";

const MAX_BYTES = 16 * 1_048_576;
/**
 * The most saved chat text one load reads in all. Every record read is kept, parsed, in memory,
 * so this bounds what a load holds: four times the old shared budget (#1161), room for sixteen
 * records at `MAX_BYTES`, and far below the backend's heap limit once parsed.
 */
const TOTAL_BYTES = 256 * 1_048_576;
/**
 * The most chats a person can start in one project. Only new chats are refused at the cap: every
 * saved chat already on disk still loads, each record bounded by `MAX_BYTES` and all of them by
 * `TOTAL_BYTES`.
 */
const MAX_CHATS = 500;
const filename = /^[a-f0-9-]{36}\.json$/;

async function safeDirectory(path: string, readOnly = false) {
  if (!readOnly) await privateDirectory(path);
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Unsafe chat directory");
}

async function regular(path: string) {
  const info = await lstat(path).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return null;
    throw cause;
  });
  if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error("Unsafe chat record");
}

/** Validate and read through the same handle, including files that grow while being read. */
async function readText(path: string, limit = MAX_BYTES): Promise<string> {
  await regular(path);
  const file = await hostPlatform().openNoFollow(path, constants.O_RDONLY);
  try {
    const info = await file.stat();
    const entry = await lstat(path);
    if (
      !info.isFile() ||
      entry.isSymbolicLink() ||
      info.dev !== entry.dev ||
      info.ino !== entry.ino ||
      info.size > limit
    )
      throw new Error("Unsafe or oversized chat record");
    const bytes = Buffer.alloc(Math.min(info.size + 1, limit + 1));
    let count = 0;
    while (count < bytes.length) {
      const result = await file.read(bytes, count, bytes.length - count, count);
      if (!result.bytesRead) break;
      count += result.bytesRead;
    }
    if (count > info.size) throw new Error("Chat record changed while reading");
    return bytes.subarray(0, count).toString("utf8");
  } finally {
    await file.close();
  }
}

/** Desktop metadata only. Saved task provenance never restores capabilities or queues. */
export class ChatStore {
  private static readonly shared = new Map<string, ChatStore>();
  /**
   * The one store of a chat root, shared by everyone in this process who reads or writes it: the
   * loaded project, the chat index and Settings, Archive. Sharing it shares its write queue, so
   * an archive restore or delete and a project load of the same root never interleave.
   */
  static at(root: string): ChatStore {
    let store = ChatStore.shared.get(root);
    if (!store) {
      store = new ChatStore(root);
      ChatStore.shared.set(root, store);
    }
    return store;
  }
  private writes: Promise<unknown> = Promise.resolve();
  private readonly records: string;
  constructor(
    readonly root: string,
    /** The limits on one record and on all of them in one load; tests pass smaller ones. */
    private readonly limits: { recordBytes: number; totalBytes: number } = {
      recordBytes: MAX_BYTES,
      totalBytes: TOTAL_BYTES,
    },
  ) {
    this.records = join(root, "chats");
  }

  private async directories(readOnly = false) {
    await safeDirectory(this.root, readOnly);
    await safeDirectory(this.records, readOnly);
  }

  /** Reserve a read-only metadata snapshot between this store's atomic writes. */
  snapshot(readOnly = false): Promise<{ chats: SavedChat[]; errors: string[]; notLoaded: number }> {
    const result = this.writes.then(() => this.load(readOnly));
    this.writes = result.catch(() => {});
    return result;
  }

  /**
   * Every saved chat that fits, most recently changed first. `notLoaded` counts the chats left
   * out by the total size limit; their messages are in `errors` too, worded apart from
   * unreadable ones.
   */
  async load(
    readOnly = false,
  ): Promise<{ chats: SavedChat[]; errors: string[]; notLoaded: number }> {
    await this.directories(readOnly);
    const names = (await readdir(this.records)).filter((name) => filename.test(name));
    const chats: SavedChat[] = [];
    const errors: string[] = [];
    let notLoaded = 0;
    // Most recently changed first, so the chats past the total are the least recently used.
    const files = await Promise.all(
      names.map(async (name) => {
        const path = join(this.records, name);
        const info = await lstat(path).catch(() => undefined);
        return { name, path, size: info?.size ?? 0, changed: info?.mtimeMs ?? 0 };
      }),
    );
    files.sort((a, b) => b.changed - a.changed || a.name.localeCompare(b.name));
    // Records are read one at a time. One past the total is left on disk and said to be not
    // loaded, never unreadable (#1161); a smaller one after it still loads.
    let remaining = this.limits.totalBytes;
    for (const { name, path, size } of files) {
      try {
        if (size <= this.limits.recordBytes && size > remaining) {
          notLoaded += 1;
          errors.push(
            `A saved chat (${name.slice(0, 8)}) was not loaded: this project's saved chats are past the ${Math.round(this.limits.totalBytes / 1_048_576)} MiB total size limit. Its files are unchanged.`,
          );
          continue;
        }
        const text = await readText(path, this.limits.recordBytes);
        remaining -= Buffer.byteLength(text);
        const record = parseValue(savedChatSchema, withCampaignKey(JSON.parse(text)));
        if (`${record.directoryId}.json` !== name) throw new Error("Saved chat identity mismatch");
        if (
          new Set(record.tasks.map((task) => task.id)).size !== record.tasks.length ||
          (record.taskId && !record.tasks.some((task) => task.id === record.taskId))
        )
          throw new Error("Saved task identity mismatch");
        chats.push(record);
      } catch {
        errors.push(
          `A saved chat (${name.slice(0, 8)}) could not be read. Its files were preserved; inspect the private chat storage before retrying.`,
        );
      }
    }
    return { chats, errors, notLoaded };
  }

  async directory(id: string, readOnly = false) {
    // Validate the generated component before deriving any path.
    const directoryId = savedChatSchema.shape.directoryId.parse(id);
    await safeDirectory(this.root, readOnly);
    const path = join(this.root, directoryId);
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Saved chat directory is unavailable or unsafe");
    return path;
  }

  /** Runs one step after this store's earlier writes, and before its later ones. */
  private queued<T>(work: () => Promise<T>): Promise<T> {
    const result = this.writes.then(work);
    this.writes = result.catch(() => {});
    return result;
  }

  async save(value: SavedChat): Promise<void> {
    const record = parseValue(savedChatSchema, value);
    const data = JSON.stringify(record);
    if (Buffer.byteLength(data) > MAX_BYTES)
      return Promise.reject(new Error("Chat storage limit reached"));
    return this.queued(() => this.write(record.directoryId, data));
  }

  private async write(directoryId: string, data: string): Promise<void> {
    await this.directories();
    const path = join(this.records, `${directoryId}.json`);
    await regular(path);
    const entries = await readdir(this.records);
    if (
      !entries.includes(`${directoryId}.json`) &&
      entries.filter((name) => filename.test(name)).length >= MAX_CHATS
    )
      throw new Error(
        `This project already has ${MAX_CHATS} saved chats, the most it can hold. Delete chats you no longer need from the Archive, then start a new one.`,
      );
    const temporary = join(this.records, `${randomUUID()}.tmp`);
    try {
      // Flushed to the drive with the next turn flush, not here: see `flushPrivateWrites`.
      await writePrivateFile(temporary, data, {
        flag: "wx",
        mode: PRIVATE_FILE_MODE,
        durable: true,
      });
      await atomicReplace(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  /**
   * Deletes one saved chat for good: its record and its folder, which holds its transcript and
   * run data. Only paths derived from the validated id inside this store are removed. Returns
   * what could not be removed.
   */
  async remove(id: string): Promise<string[]> {
    const directoryId = savedChatSchema.shape.directoryId.parse(id);
    return this.queued(() => this.erase(directoryId));
  }

  private async erase(directoryId: string): Promise<string[]> {
    await safeDirectory(this.root, true);
    const notRemoved: string[] = [];
    for (const [path, what] of [
      [join(this.records, `${directoryId}.json`), "record"],
      [join(this.root, directoryId), "transcript folder"],
    ] as const)
      await rm(path, { recursive: true, force: true }).catch(() => {
        notRemoved.push(`The chat's ${what} could not be removed: ${path}`);
      });
    return notRemoved;
  }

  /**
   * Runs `work` between this store's writes, so what it reads stays true until it writes: no
   * other save or remove of this store runs in between. Its own reads and writes are not queued
   * again, so they cannot wait for themselves.
   */
  exclusive<T>(
    work: (store: {
      load(): Promise<{ chats: SavedChat[]; errors: string[] }>;
      save(value: SavedChat): Promise<void>;
      remove(id: string): Promise<string[]>;
    }) => Promise<T>,
  ): Promise<T> {
    return this.queued(() =>
      work({
        load: () => this.load(true),
        save: async (value) => {
          const record = parseValue(savedChatSchema, value);
          const data = JSON.stringify(record);
          if (Buffer.byteLength(data) > MAX_BYTES) throw new Error("Chat storage limit reached");
          await this.write(record.directoryId, data);
        },
        remove: async (id) => this.erase(savedChatSchema.shape.directoryId.parse(id)),
      }),
    );
  }

  /** Whether the chat's record may still be on disk: only a missing file says it is gone. */
  async holds(id: string): Promise<boolean> {
    const directoryId = savedChatSchema.shape.directoryId.parse(id);
    return lstat(join(this.records, `${directoryId}.json`)).then(
      () => true,
      (cause: NodeJS.ErrnoException) => cause.code !== "ENOENT",
    );
  }

  /** Only core-derived names in one validated saved run; never exposed through IPC. */
  async readHistory(
    directoryId: string,
    runId: string,
    path: string,
    readOnly = false,
  ): Promise<string> {
    savedChatSchema.shape.runId.parse(runId);
    const directory = await this.directory(directoryId, readOnly);
    let parent = directory;
    for (const component of [".code60", "runs", runId]) {
      parent = join(parent, component);
      const info = await lstat(parent);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error("Unsafe chat history directory");
    }
    const record = join(parent, "run.json");
    const events = join(parent, "events.jsonl");
    if (path !== record && path !== events) throw new Error("Unknown saved chat file");
    return readText(path, path === record ? 1_048_576 : 32 * 1_048_576);
  }
}
