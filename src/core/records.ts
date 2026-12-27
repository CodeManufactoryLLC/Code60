import { createHash, randomUUID } from "node:crypto";
import * as fsPromises from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { type OwnerAddress, ownerAddressSchema, runIdSchema } from "../contracts/index.js";
import {
  appendPrivateFile,
  atomicReplace,
  devTelemetry,
  flushPrivateWrites,
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  type PrivateFlush,
  privateDirectory,
  renameFile,
  writePrivateFile,
} from "../platform/index.js";
import { RUN_EVENT_TYPES, runEventSchema, runRecordSchema } from "./record-schemas.js";
import type { RunEvent, RunRecord } from "./types.js";
import { UsageError } from "./types.js";
import { RUN_RECORD_FORMAT } from "./version.js";

/** The subset of `node:fs/promises` the record store uses. */
export interface RecordFs {
  /** Wrappers over one filesystem share this scope; independent injected filesystems do not. */
  recordStoreScope?: object;
  realpath?(path: string): Promise<string>;
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown>;
  writeFile(path: string, data: string, options: { mode: number; flag: "wx" }): Promise<void>;
  rename(from: string, to: string, timeoutMs?: number): Promise<void>;
  appendFile(path: string, data: string, options: { mode: number }): Promise<void>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  readdir(path: string): Promise<string[]>;
  rm(path: string, options: { force: true }): Promise<void>;
  /**
   * Makes what was written since the last flush durable, where this filesystem can lose it to a
   * power loss. Absent for an injected filesystem that keeps nothing on a drive.
   */
  flush?(): Promise<PrivateFlush>;
}

const privateStoreScope = {};

/** The real filesystem, writing every directory and file as private to the user. */
export function privateRecordFs(): RecordFs {
  return {
    ...fsPromises,
    recordStoreScope: privateStoreScope,
    mkdir: async (path: string) => privateDirectory(path),
    rename: renameFile,
    // Run records and events are history a person would lose. They are flushed to the drive
    // once per turn (`RecordStore.flush`), not per write: a flush takes milliseconds.
    writeFile: (path: string, data: string, options: { mode: number; flag: "wx" }) =>
      writePrivateFile(path, data, { ...options, durable: true }),
    appendFile: (path: string, data: string, options: { mode: number }) =>
      appendPrivateFile(path, data, { ...options, durable: true }),
    flush: flushPrivateWrites,
  } as unknown as RecordFs;
}

export interface RecordStore {
  readonly dir: string;
  save(record: RunRecord): Promise<void>;
  appendEvent(event: RunEvent): Promise<void>;
  read(id: string): Promise<RunRecord>;
  readEvents(id: string): Promise<RunEvent[]>;
  /**
   * Cursor read: the events after sequence number `after`, in order,
   * and the cursor to pass next time. `after: 0` reads from the start. An event saved without a
   * sequence number takes the one after its predecessor.
   */
  eventsAfter(id: string, after: number): Promise<EventPage>;
  list(strict?: boolean): Promise<RunRecord[]>;
  /**
   * Keeps one delivered text under its content hash and returns the hash. Texts are private
   * transcript data: written once, shared by every run in the store and never expired.
   */
  putBlob(text: string): Promise<string>;
  /** The text stored under a hash, or undefined when this store never held it. */
  readBlob(sha256: string): Promise<string | undefined>;
  /**
   * Waits for the writes queued for run `id`, then flushes to the drive what was written since
   * the last flush (`flushPrivateWrites`). A run calls it once when a turn ends, never per
   * write. Rejects when something could not be flushed; what was written stays written.
   */
  flush?(id: string): Promise<void>;
}

/** Where delivered texts live, beside the run directories. Never a valid run ID. */
const BLOBS_DIRECTORY = "_blobs";
const BLOB_NAME = /^[a-f0-9]{64}$/;

interface EventPage {
  events: RunEvent[];
  /** Sequence number of the last event in the ledger; pass it as `after` to read only later ones. */
  cursor: number;
}

export function assertRunId(id: string): void {
  if (!runIdSchema.safeParse(id).success) throw new UsageError(`invalid run ID '${id}'`);
}

export function runsDir(commonDir: string): string {
  return join(commonDir, "code60", "runs");
}

/** Records of runs outside a Git repository, keyed by the directory they ran in. */
export function directoryRunsDir(stateHome: string, directory: string): string {
  const key = createHash("sha256").update(directory).digest("hex").slice(0, 16);
  return join(stateHome, "code60", "dirs", key, "runs");
}

interface StoreCoordination {
  writes: Map<string, Promise<void>>;
  listings: WeakMap<
    RecordFs["readFile"],
    WeakMap<RecordFs["readdir"], Map<string, Promise<RunRecord[]>>>
  >;
  /** The folders of the stores opened on this filesystem. */
  directories: Set<string>;
  /** Each run's owner address once read or saved, by run folder: it never changes (REQ-1.6). */
  owners: Map<string, OwnerAddress>;
}

/** Finds the owner of a worker run saved before owners existed, from what the host knows. */
type RunOwnerResolver = (record: RunRecord) => OwnerAddress | undefined;
let ownerResolver: RunOwnerResolver | undefined;

/**
 * Lets the host name the conversation that dispatched an older worker run (REQ-2.1): a project
 * chat or a Custom Assistant, which the run's own fields name only by an id the host knows.
 */
export function attachRunOwnerResolver(resolver: RunOwnerResolver | undefined): void {
  ownerResolver = resolver;
}

/**
 * The owner of a run saved without one, from its saved fields (REQ-2.1): a Relay worker's is
 * Relay, and the host's resolver names the others it knows. Undefined when none is found, so the
 * run's attention items go to the person (REQ-2.2).
 */
function derivedRunOwner(record: RunRecord): OwnerAddress | undefined {
  if (record.ownerAddress) return record.ownerAddress;
  const from = record.firstPromptSender?.from;
  if (from?.kind !== "agent") return undefined;
  if (record.owner === "relay" && from.role === "relay") return "relay";
  let found: unknown;
  try {
    found = ownerResolver?.(record);
  } catch {
    return undefined;
  }
  const parsed = ownerAddressSchema.safeParse(found);
  return parsed.success ? parsed.data : undefined;
}

/** A read record with its owner filled in when it saved none; kept for the next save. */
function withOwner(record: RunRecord, key: string, owners?: Map<string, OwnerAddress>): RunRecord {
  const fixed = owners?.get(key);
  const owner = record.ownerAddress ?? fixed ?? derivedRunOwner(record);
  if (!owner) return record;
  owners?.set(key, fixed ?? owner);
  return { ...record, ownerAddress: fixed ?? owner };
}

const coordinators = new WeakMap<object, StoreCoordination>();

/** Bounds one coalesced events.jsonl append, including its native helper input. */
const APPEND_BATCH_CHARACTERS = 1_048_576;
interface AppendBatch {
  lines: string[];
  size: number;
  next: Promise<void>;
}

async function canonicalDirectory(fs: RecordFs, dir: string): Promise<string> {
  let parent = resolve(dir);
  if (!fs.realpath) return parent;
  const missing: string[] = [];
  for (;;) {
    try {
      return join(await fs.realpath(parent), ...missing.toReversed());
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT" || dirname(parent) === parent)
        throw cause;
      missing.push(basename(parent));
      parent = dirname(parent);
    }
  }
}

function parseRecord(text: string, id: string): RunRecord {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Invalid run.json for run '${id}'`);
  }
  // Records without a format predate it and are format 1.
  const format = (value as { format?: unknown } | null)?.format;
  if (
    format !== undefined &&
    (typeof format !== "number" || !Number.isSafeInteger(format) || format < 1)
  )
    throw new Error(`Invalid run.json for run '${id}'`);
  if (typeof format === "number" && format > RUN_RECORD_FORMAT)
    throw new Error(`run.json for run '${id}' was created by a newer version of Code60`);
  try {
    const record = runRecordSchema.parse(value, { jitless: true });
    if (record.id !== id) throw new Error("Mismatched run ID");
    return record;
  } catch {
    // Do not include raw JSON, prompts, or the Zod issue payload in diagnostics.
    throw new Error(`Invalid run.json for run '${id}'`);
  }
}

/**
 * The format a record is written with: the lowest one whose readers understand it. Formats 3 to 7
 * were only written for workflows, which were removed; such a record keeps the newest format.
 */
function recordFormat(record: RunRecord): number {
  if (record.workflow !== undefined) return RUN_RECORD_FORMAT;
  return record.parent !== undefined || record.children !== undefined || record.role !== undefined
    ? 2
    : 1;
}

/**
 * The delivered text an envelope names, from whichever record store this process has opened on
 * `fs` holds it: a chat's, Relay's or the helper ledger's. The text is named by its
 * content, so the first store that has it has the right one. Undefined when none does.
 */
export async function readDeliveredText(fs: RecordFs, sha256: string): Promise<string | undefined> {
  if (!BLOB_NAME.test(sha256)) return undefined;
  for (const dir of coordinators.get(fs.recordStoreScope ?? fs)?.directories ?? []) {
    try {
      return await fs.readFile(join(dir, BLOBS_DIRECTORY, sha256.slice(0, 2), sha256), "utf8");
    } catch {
      // Not in this store, or the store's folder is gone: the next one may hold it.
    }
  }
  return undefined;
}

/**
 * Stores runs under `<dir>/<id>/`. Writes for one run are serialized so events stay in order
 * and `run.json` replacements never interleave.
 */
export function createRecordStore(fs: RecordFs, dir: string): RecordStore {
  const scope = fs.recordStoreScope ?? fs;
  let shared = coordinators.get(scope);
  if (!shared) {
    shared = {
      writes: new Map(),
      listings: new WeakMap(),
      directories: new Set(),
      owners: new Map(),
    };
    coordinators.set(scope, shared);
  }
  // Every store this process opened is a place a delivered text may be (`readDeliveredText`).
  shared.directories.add(dir);
  const { writes: queues, owners } = shared;
  let readers = shared.listings.get(fs.readFile);
  if (!readers) {
    readers = new WeakMap();
    shared.listings.set(fs.readFile, readers);
  }
  const listings = readers.get(fs.readdir) ?? new Map<string, Promise<RunRecord[]>>();
  readers.set(fs.readdir, listings);
  let directory: Promise<string> | undefined;
  const canonical = () =>
    (directory ??= canonicalDirectory(fs, dir).catch((cause) => {
      directory = undefined;
      throw cause;
    }));
  const appends = new Map<string, AppendBatch>();

  const queueKey = async (id: string): Promise<string> => {
    assertRunId(id);
    return JSON.stringify([await canonical(), id]);
  };
  const enqueue = async (id: string, op: () => Promise<void>): Promise<void> =>
    enqueueKey(await queueKey(id), op);
  const enqueueKey = (key: string, op: () => Promise<void>): Promise<void> => {
    const next = (queues.get(key) ?? Promise.resolve()).then(op, op);
    queues.set(key, next);
    const release = () => {
      if (queues.get(key) === next) queues.delete(key);
    };
    void next.then(release, release);
    return next;
  };

  const runDir = (id: string) => {
    assertRunId(id);
    return join(dir, id);
  };

  const scan = async (id: string) => {
    const entries: { event: RunEvent; seq: number }[] = [];
    let cursor = 0;
    // Share the writer queue so a live read cannot observe a partial JSONL append.
    await enqueue(id, async () => {
      const text = await fs.readFile(join(runDir(id), "events.jsonl"), "utf8").catch(() => {
        throw new Error(`Could not read the history of run '${id}'.`);
      });
      for (const [index, line] of text
        .split("\n")
        .filter((entry) => entry !== "")
        .entries()) {
        try {
          const value: unknown = JSON.parse(line);
          // Older events carry no sequence number; they follow their predecessor.
          const stamped = (value as { seq?: unknown } | null)?.seq;
          const seq =
            typeof stamped === "number" && Number.isSafeInteger(stamped) && stamped > cursor
              ? stamped
              : cursor + 1;
          const type = (value as { type?: unknown } | null)?.type;
          if (typeof type === "string" && !RUN_EVENT_TYPES.has(type)) {
            if ((value as { runId?: unknown }).runId !== id) throw new Error("Mismatched run ID");
            cursor = seq;
            continue;
          }
          const event = runEventSchema.parse(value, { jitless: true });
          if (event.runId !== id) throw new Error("Mismatched run ID");
          entries.push({ event, seq });
          cursor = seq;
        } catch {
          throw new Error(
            `Could not read the history of run '${id}': event ${index + 1} is damaged.`,
          );
        }
      }
    });
    return { entries, cursor };
  };

  return {
    dir,
    save(given) {
      // A run's owner is fixed once saved or read: a change is refused, and a copy that left it
      // out keeps it (REQ-1.6).
      const key = join(dir, given.id);
      const fixed = owners.get(key);
      if (fixed && given.ownerAddress && given.ownerAddress !== fixed)
        return Promise.reject(new Error(`The owner of run '${given.id}' cannot change`));
      const record = fixed && !given.ownerAddress ? { ...given, ownerAddress: fixed } : given;
      if (record.ownerAddress) owners.set(key, record.ownerAddress);
      const snapshot = `${JSON.stringify({ ...record, format: recordFormat(record) }, null, 2)}\n`;
      return enqueue(record.id, async () => {
        const target = runDir(record.id);
        await fs.mkdir(target, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
        // Keep the exclusive sibling short enough for nested project chats.
        const tmp = join(target, `${randomUUID()}.tmp`);
        try {
          await fs.writeFile(tmp, snapshot, { mode: PRIVATE_FILE_MODE, flag: "wx" });
          await atomicReplace(tmp, join(target, "run.json"), (from, to, timeoutMs) =>
            fs.rename(from, to, timeoutMs),
          );
        } catch (error) {
          await fs.rm(tmp, { force: true });
          throw error;
        }
      });
    },
    async appendEvent(event) {
      const line = `${JSON.stringify(event)}\n`;
      const key = await queueKey(event.runId);
      const pending = appends.get(key);
      // Join only a batch that is still the run's last queued write, so events never
      // overtake an intervening run.json save. private appends may involve an asynchronous
      // helper per call; streamed fragments otherwise queue thousands of launches.
      if (
        pending &&
        queues.get(key) === pending.next &&
        pending.size + line.length <= APPEND_BATCH_CHARACTERS
      ) {
        pending.lines.push(line);
        pending.size += line.length;
        return pending.next;
      }
      const batch: AppendBatch = { lines: [line], size: line.length, next: Promise.resolve() };
      batch.next = enqueueKey(key, async () => {
        if (appends.get(key) === batch) appends.delete(key);
        const target = runDir(event.runId);
        const write = async () => {
          await fs.mkdir(target, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
          await fs.appendFile(join(target, "events.jsonl"), batch.lines.join(""), {
            mode: PRIVATE_FILE_MODE,
          });
        };
        const telemetry = devTelemetry();
        await (telemetry.enabled
          ? telemetry.time(
              "store.append",
              write,
              {
                lines: batch.lines.length,
                chars: batch.size,
              },
              { runId: event.runId },
            )
          : write());
      });
      appends.set(key, batch);
      return batch.next;
    },
    async flush(id) {
      // Behind the run's queued saves and appends, so the flush covers them.
      await enqueue(id, async () => {});
      const failures = (await fs.flush?.())?.failures ?? [];
      const first = failures[0];
      if (first)
        throw new Error(
          `${failures.length} of the files written could not be flushed, the first '${first.path}': ${
            first.error instanceof Error ? first.error.message : String(first.error)
          }`,
        );
    },
    async read(id) {
      let text: string;
      try {
        text = await fs.readFile(join(runDir(id), "run.json"), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new UsageError(`no run with ID '${id}'`);
        }
        throw error;
      }
      return withOwner(parseRecord(text, id), join(dir, id), owners);
    },
    async readEvents(id) {
      return (await scan(id)).entries.map((entry) => entry.event);
    },
    async eventsAfter(id, after) {
      const { entries, cursor } = await scan(id);
      return {
        events: entries.filter((entry) => entry.seq > after).map((entry) => entry.event),
        cursor,
      };
    },
    async putBlob(text) {
      const sha256 = createHash("sha256").update(text, "utf8").digest("hex");
      const folder = join(dir, BLOBS_DIRECTORY, sha256.slice(0, 2));
      const target = join(folder, sha256);
      await enqueueKey(JSON.stringify([await canonical(), BLOBS_DIRECTORY, sha256]), async () => {
        // The name is the content, so a file that is already there is already right.
        if ((await fs.readFile(target, "utf8").catch(() => undefined)) !== undefined) return;
        await fs.mkdir(folder, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
        const tmp = join(folder, `${randomUUID()}.tmp`);
        try {
          await fs.writeFile(tmp, text, { mode: PRIVATE_FILE_MODE, flag: "wx" });
          await atomicReplace(tmp, target, (from, to, timeoutMs) => fs.rename(from, to, timeoutMs));
        } catch (error) {
          await fs.rm(tmp, { force: true });
          throw error;
        }
      });
      return sha256;
    },
    async readBlob(sha256) {
      if (!BLOB_NAME.test(sha256)) return undefined;
      try {
        return await fs.readFile(join(dir, BLOBS_DIRECTORY, sha256.slice(0, 2), sha256), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async list(strict = false) {
      const key = strict ? JSON.stringify([await canonical(), "strict"]) : await canonical();
      let pending = listings.get(key);
      if (!pending) {
        pending = listRecords(fs, dir, strict);
        listings.set(key, pending);
        const release = () => {
          if (listings.get(key) === pending) listings.delete(key);
        };
        void pending.then(release, release);
      }
      return structuredClone(await pending);
    },
  };
}

async function listRecords(fs: RecordFs, dir: string, strict: boolean): Promise<RunRecord[]> {
  let ids: string[];
  try {
    ids = await fs.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const records: RunRecord[] = [];
  for (const id of ids.filter((name) => runIdSchema.safeParse(name).success)) {
    try {
      const record = parseRecord(await fs.readFile(join(dir, id, "run.json"), "utf8"), id);
      records.push(
        withOwner(record, join(dir, id), coordinators.get(fs.recordStoreScope ?? fs)?.owners),
      );
    } catch (error) {
      if (strict) throw error;
      // A directory without a readable run.json is not a run the tool can show.
    }
  }
  return records.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}
