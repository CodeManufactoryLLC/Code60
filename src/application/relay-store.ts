import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { PRIVATE_FILE_MODE, privateDirectory, writePrivateFile } from "../platform/index.js";
import { type RelayMessage, relayHistoryWindow } from "./relay-history.js";
import { changedJournalFields, RelayPersistenceError } from "./relay-persistence.js";
import {
  lockRelay,
  readRelayState,
  relayFile,
  storageCode,
  verifyRelayStorage,
  writeRelayState,
} from "./relay-storage.js";

const stateSchema = z.strictObject({
  format: z.literal(1),
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  incomplete: z.boolean().optional(),
  provider: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[\w-]+$/)
    .optional(),
  runId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .nullable(),
});
const fragmentSchema = z.strictObject({
  id: z.string().uuid(),
  role: z.enum(["human", "assistant", "activity"]),
  at: z.string().datetime(),
  text: z.string().max(32_768),
  start: z.boolean(),
});
type Fragment = z.output<typeof fragmentSchema>;
const MAX_FRAME_BYTES = 132_096;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_READ_FRAMES = 1_024;
const MAX_HISTORY_MESSAGES = 200;
const FOOTER_BYTES = 10;
const journalStamp = (info: BigIntStats) =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");

/** The journal's last owned bytes: the latest batch appended, or the tail frame found at open. */
interface OwnedTail {
  from: number;
  to: number;
  digest: string;
}
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const identityError = (fields: ReturnType<typeof changedJournalFields>) =>
  new RelayPersistenceError("validate", "identity", undefined, [...new Set(fields)]);

/** The last complete frame, as the store found it on open. Anything else trusts no bytes. */
async function openedTail(path: string, size: number): Promise<OwnedTail | undefined> {
  if (size === 0) return { from: 0, to: 0, digest: digest(Buffer.alloc(0)) };
  const file = await relayFile(path);
  try {
    const frame = await sourceFrame(file, { direction: "backward", position: size, bound: size });
    const data = Buffer.alloc(size - frame.begin);
    const read = await file.read(data, 0, data.length, frame.begin);
    if (read.bytesRead !== data.length) return undefined;
    return { from: frame.begin, to: size, digest: digest(data) };
  } catch {
    return undefined;
  } finally {
    await file.close();
  }
}

export interface RelaySourceCursor {
  direction: "backward" | "forward";
  position: number;
  bound: number;
}

export interface RelayAppend {
  message: RelayMessage;
  start: boolean;
}

async function sourceFrame(file: Awaited<ReturnType<typeof relayFile>>, cursor: RelaySourceCursor) {
  let begin: number;
  let end: number;
  let data: Buffer;
  let bytesRead = 0;
  if (cursor.direction === "backward") {
    end = cursor.position;
    if (end < FOOTER_BYTES) throw new Error("Original Relay message is incomplete");
    const footer = Buffer.alloc(FOOTER_BYTES);
    const read = await file.read(footer, 0, footer.length, end - FOOTER_BYTES);
    bytesRead += read.bytesRead;
    if (read.bytesRead !== FOOTER_BYTES || !/^\n[0-9a-f]{8}\n$/.test(footer.toString("ascii")))
      throw new Error("Original Relay message is incomplete");
    const size = Number.parseInt(footer.subarray(1, 9).toString("ascii"), 16);
    begin = end - FOOTER_BYTES - size;
    if (size <= 0 || size > MAX_FRAME_BYTES || begin < 0)
      throw new Error("Original Relay message is incomplete");
    data = Buffer.alloc(size);
    const body = await file.read(data, 0, size, begin);
    bytesRead += body.bytesRead;
    if (body.bytesRead !== size) throw new Error("Original Relay message is incomplete");
  } else {
    begin = cursor.position;
    const buffer = Buffer.alloc(Math.min(MAX_FRAME_BYTES + FOOTER_BYTES, cursor.bound - begin));
    const read = await file.read(buffer, 0, buffer.length, begin);
    bytesRead += read.bytesRead;
    const size = buffer.subarray(0, read.bytesRead).indexOf(10);
    const footer = buffer.subarray(size, size + FOOTER_BYTES).toString("ascii");
    if (
      size <= 0 ||
      size > MAX_FRAME_BYTES ||
      !/^\n[0-9a-f]{8}\n$/.test(footer) ||
      Number.parseInt(footer.slice(1, 9), 16) !== size
    )
      throw new Error("Original Relay message is incomplete");
    data = buffer.subarray(0, size);
    end = begin + size + FOOTER_BYTES;
  }
  if (!isUtf8(data)) throw new Error("Original Relay message is incomplete");
  return {
    fragment: fragmentSchema.parse(JSON.parse(data.toString("utf8"))),
    begin,
    end,
    bytesRead,
  };
}

/**
 * An append-only framed transcript with an embedded reverse index. Each footer
 * locates one bounded JSON record, so startup never scans the lifetime journal.
 * Core's original run transcripts remain untouched in workspace/.code60/runs.
 */
/** The id a saved conversation's turns are recorded under; undefined before it was first opened. */
export async function savedConversationId(root: string): Promise<string | undefined> {
  try {
    return stateSchema.parse(await readRelayState(join(root, "state.json"))).id;
  } catch {
    return undefined;
  }
}

/** The provider a closed conversation runs on when it opens, when it has its own. */
export async function savedProvider(root: string): Promise<string | undefined> {
  try {
    return stateSchema.parse(await readRelayState(join(root, "state.json"))).provider;
  } catch {
    return undefined;
  }
}

/** Sets the provider a closed conversation opens on; undefined is the primary one. */
export async function saveProvider(root: string, provider: string | undefined): Promise<void> {
  const store = await RelayStore.open(root);
  try {
    await store.setProvider(provider);
  } finally {
    await store.close();
  }
}

export class RelayStore {
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private constructor(
    readonly root: string,
    private state: z.output<typeof stateSchema>,
    private readonly release: () => Promise<void>,
    private readonly workspaceIdentity: { cwd: string; device: bigint; inode: bigint },
    private journalIdentity: BigIntStats,
    private ownedTail: OwnedTail | undefined,
  ) {}
  get id() {
    return this.state.id;
  }
  get generation() {
    return this.state.generation;
  }
  get provider() {
    return this.state.provider;
  }
  get workspace() {
    return join(this.root, "workspace");
  }
  get fileRoot() {
    return this.workspaceIdentity.cwd;
  }
  async validateWorkspace(): Promise<void> {
    if (this.closed) throw new Error("Relay storage is closed");
    await verifyRelayStorage(this.workspace, true);
    const cwd = await realpath(this.workspace);
    const info = await lstat(cwd, { bigint: true });
    if (
      this.closed ||
      cwd !== this.workspaceIdentity.cwd ||
      info.dev !== this.workspaceIdentity.device ||
      info.ino !== this.workspaceIdentity.inode
    )
      throw new Error("Relay workspace directory identity changed");
  }
  private get journal() {
    return join(this.root, "history.frames");
  }

  static async open(root: string): Promise<RelayStore> {
    const release = await lockRelay(root);
    try {
      let raw: unknown;
      try {
        raw = await readRelayState(join(root, "state.json"));
      } catch (error) {
        if (storageCode(error) !== "ENOENT") throw error;
        for (const path of [join(root, "workspace"), join(root, "history.frames")]) {
          const existing = await lstat(path).catch((cause) => {
            if (storageCode(cause) !== "ENOENT") throw cause;
            return null;
          });
          if (existing)
            throw new Error(
              "Relay metadata is missing. Recover the existing workspace before retrying.",
            );
        }
        const at = new Date().toISOString();
        raw = {
          format: 1,
          id: randomUUID(),
          createdAt: at,
          updatedAt: at,
          generation: 0,
          runId: null,
        };
        await privateDirectory(join(root, "workspace"));
        await writePrivateFile(join(root, "history.frames"), "", {
          mode: PRIVATE_FILE_MODE,
          flag: "wx",
        });
        await writeRelayState(join(root, "state.json"), raw);
      }
      const state = stateSchema.parse(raw);
      await verifyRelayStorage(join(root, "workspace"), true);
      const journal = await verifyRelayStorage(join(root, "history.frames"), false);
      const cwd = await realpath(join(root, "workspace"));
      const info = await lstat(cwd, { bigint: true });
      const tail = await openedTail(join(root, "history.frames"), Number(journal.size));
      return new RelayStore(
        root,
        state,
        release,
        { cwd, device: info.dev, inode: info.ino },
        journal,
        tail,
      );
    } catch (error) {
      await release();
      throw error;
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Relay storage is closed"));
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }

  async beginGeneration(runId: string): Promise<void> {
    return this.serial(async () => {
      const next = stateSchema.parse({
        ...this.state,
        generation: this.state.generation + 1,
        runId,
        updatedAt: new Date().toISOString(),
      });
      await writeRelayState(join(this.root, "state.json"), next, this.state);
      this.state = next;
    });
  }

  markIncomplete(): Promise<void> {
    return this.serial(async () => {
      const next = { ...this.state, incomplete: true };
      await writeRelayState(join(this.root, "state.json"), next, this.state);
      this.state = next;
    });
  }

  setProvider(provider: string | undefined): Promise<void> {
    return this.serial(async () => {
      const { provider: _previous, ...rest } = this.state;
      const next = stateSchema.parse({
        ...rest,
        ...(provider === undefined ? {} : { provider }),
        updatedAt: new Date().toISOString(),
      });
      await writeRelayState(join(this.root, "state.json"), next, this.state);
      this.state = next;
    });
  }

  append(message: RelayMessage, start = true): Promise<void> {
    return this.appendBatch([{ message, start }]);
  }

  appendBatch(records: readonly RelayAppend[]): Promise<void> {
    return this.serial(async () => {
      const file = await relayFile(this.journal, true).catch((cause) => {
        throw cause instanceof RelayPersistenceError
          ? cause
          : new RelayPersistenceError("open", "io", cause);
      });
      let stage: "validate" | "write" | "sync" = "validate";
      let failed = false;
      try {
        this.journalIdentity = await this.confirmJournal(file);
        let size = (await file.stat()).size;
        const from = size;
        const hash = createHash("sha256");
        // A crash-truncated tail is never silently overwritten or concatenated.
        if (size) {
          const footer = Buffer.alloc(FOOTER_BYTES);
          await file.read(footer, 0, FOOTER_BYTES, size - FOOTER_BYTES);
          if (!/^\n[0-9a-f]{8}\n$/.test(footer.toString("ascii")))
            throw new RelayPersistenceError("validate", "invalid-frame");
        }
        for (const { message, start } of records) {
          let offset = 0;
          do {
            let end = offset;
            for (let count = 0; end < message.text.length && count < 16_000; count++) {
              const point = message.text.codePointAt(end);
              end += point !== undefined && point > 0xffff ? 2 : 1;
            }
            const part = fragmentSchema.parse({
              id: message.id,
              role: message.role,
              at: message.at,
              text: message.text.slice(offset, end),
              start: start && offset === 0,
            });
            const bytes = Buffer.from(JSON.stringify(part));
            const data = Buffer.concat([
              bytes,
              Buffer.from(`\n${bytes.length.toString(16).padStart(8, "0")}\n`),
            ]);
            hash.update(data);
            let written = 0;
            stage = "write";
            while (written < data.length) {
              const result = await file.write(data, written, data.length - written, size + written);
              if (!result.bytesWritten) throw new Error("Relay history write was incomplete");
              written += result.bytesWritten;
            }
            size += data.length;
            offset = end;
          } while (offset < message.text.length);
        }
        stage = "validate";
        const written = await file.stat({ bigint: true });
        if (
          written.size !== BigInt(size) ||
          written.dev !== this.journalIdentity.dev ||
          written.ino !== this.journalIdentity.ino
        )
          throw identityError([
            ...(written.size !== BigInt(size) ? ["size" as const] : []),
            ...(written.dev !== this.journalIdentity.dev ? ["dev" as const] : []),
            ...(written.ino !== this.journalIdentity.ino ? ["ino" as const] : []),
          ]);
        const owned = { from, to: size, digest: hash.digest("hex") };
        // These complete frames are verified owned writes, even if the durability
        // barrier fails. Keep their exact stamp so Retry can validate them without
        // replaying the batch; partial writes and outside changes stay rejected.
        this.journalIdentity = await this.confirmJournal(file, written, owned);
        this.ownedTail = owned;
        stage = "sync";
        await file.sync();
        stage = "validate";
        this.journalIdentity = await this.confirmJournal(file);
      } catch (cause) {
        failed = true;
        throw cause instanceof RelayPersistenceError
          ? cause
          : new RelayPersistenceError(stage, "io", cause);
      } finally {
        await file.close().catch((cause) => {
          if (!failed) throw new RelayPersistenceError("close", "io", cause);
        });
      }
    });
  }

  /**
   * Opaque cursors are byte boundaries, never caller-provided filesystem paths. `limit` caps the
   * page's message count below the default 200, as for display pages read while scrolling.
   */
  history(
    before?: number,
    excluded: readonly { from: number; to: number }[] = [],
    limit = MAX_HISTORY_MESSAGES,
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_HISTORY_MESSAGES)
      return Promise.reject(new Error("Invalid Relay history page size"));
    return this.serial(() => this.readHistory(before, excluded, limit));
  }
  boundary(): Promise<number> {
    // This is the last owned append boundary, not permission to read changed history.
    // Writers and history readers still validate the journal and report unavailable saving.
    return this.serial(async () => Number(this.journalIdentity.size));
  }
  /**
   * Checks the open journal and its path entry against `expected` and returns the stamp to keep.
   * A change to ctime alone (same device, inode, size and mtime) is a metadata touch such as a
   * chmod, extended attribute or backup tool; it is re-adopted only after the owned tail's bytes
   * re-read through the descriptor match what this store wrote or found on open. Every other
   * change, and any change while that check runs, stays fatal.
   */
  private async confirmJournal(
    file: FileHandle,
    expected = this.journalIdentity,
    owned = this.ownedTail,
  ): Promise<BigIntStats> {
    const opened = await file.stat({ bigint: true });
    const entry = await verifyRelayStorage(this.journal, false);
    const fields = [
      ...changedJournalFields(expected, opened),
      ...changedJournalFields(expected, entry),
    ];
    if (!fields.length) return expected;
    if (
      fields.some((field) => field !== "ctimeNs") ||
      !owned ||
      BigInt(owned.to) !== expected.size ||
      !(await this.ownsTail(file, owned))
    )
      throw identityError(fields);
    const settled = await file.stat({ bigint: true });
    const settledEntry = await verifyRelayStorage(this.journal, false);
    const late = [
      ...changedJournalFields(expected, settled),
      ...changedJournalFields(settled, settledEntry),
    ];
    if (
      late.some((field) => field !== "ctimeNs") ||
      journalStamp(settled) !== journalStamp(settledEntry)
    )
      throw identityError([...fields, ...late]);
    return settled;
  }
  private async ownsTail(file: FileHandle, owned: OwnedTail): Promise<boolean> {
    const hash = createHash("sha256");
    const chunk = Buffer.alloc(Math.min(owned.to - owned.from, 1024 * 1024));
    for (let position = owned.from; position < owned.to; ) {
      const read = await file.read(chunk, 0, Math.min(chunk.length, owned.to - position), position);
      if (!read.bytesRead) return false;
      hash.update(chunk.subarray(0, read.bytesRead));
      position += read.bytesRead;
    }
    return hash.digest("hex") === owned.digest;
  }
  private async readHistory(
    before: number | undefined,
    excluded: readonly { from: number; to: number }[],
    limit: number,
  ) {
    const file = await relayFile(this.journal);
    let bytesRead = 0;
    const messages: RelayMessage[] = [];
    let damaged = false;
    let position = 0;
    try {
      try {
        this.journalIdentity = await this.confirmJournal(file);
      } catch (cause) {
        // Unsafe paths and I/O errors still throw; only changed identity reads as damaged.
        if (!(cause instanceof RelayPersistenceError)) throw cause;
        return {
          ...relayHistoryWindow([], false, true),
          damaged: true,
          cursor: 0,
          sourceBound: 0,
          bytesRead: 0,
        };
      }
      const size = (await file.stat()).size;
      position = before ?? size;
      if (!Number.isSafeInteger(position) || position < 0 || position > size)
        throw new Error("Invalid Relay history cursor");
      // An older page ends at `before`. Its newest message is only a partial excerpt when the
      // frame right after `before` continues that same message. This must be known before the
      // page is budgeted: marking it afterwards lengthens the label past the budget and drops a
      // message whose bytes the cursor has already moved past.
      let continued: { id: string } | "unknown" | undefined;
      if (before !== undefined && before < size) {
        try {
          const next = await sourceFrame(file, {
            direction: "forward",
            position: before,
            bound: size,
          });
          bytesRead += next.bytesRead;
          if (!next.fragment.start) continued = { id: next.fragment.id };
        } catch {
          continued = "unknown";
        }
      }
      for (let count = 0; position > 0 && count < MAX_READ_FRAMES; count++) {
        for (let skipped = 0; skipped < excluded.length; skipped++) {
          const range = excluded.find((item) => position > item.from && position <= item.to);
          if (!range) break;
          position = range.from;
        }
        if (position === 0) break;
        if (position < FOOTER_BYTES) {
          damaged = true;
          break;
        }
        if (bytesRead + FOOTER_BYTES > MAX_READ_BYTES) break;
        const footer = Buffer.alloc(FOOTER_BYTES);
        const tail = await file.read(footer, 0, FOOTER_BYTES, position - FOOTER_BYTES);
        bytesRead += tail.bytesRead;
        if (
          tail.bytesRead !== FOOTER_BYTES ||
          !/^\n[0-9a-f]{8}\n$/.test(footer.toString("ascii"))
        ) {
          damaged = true;
          break;
        }
        const length = Number.parseInt(footer.subarray(1, 9).toString("ascii"), 16);
        if (length <= 0 || length > MAX_FRAME_BYTES || length + FOOTER_BYTES > position) {
          damaged = true;
          break;
        }
        if (bytesRead + length > MAX_READ_BYTES) break;
        const data = Buffer.alloc(length);
        const body = await file.read(data, 0, length, position - FOOTER_BYTES - length);
        bytesRead += body.bytesRead;
        let fragment: Fragment;
        try {
          if (body.bytesRead !== length || !isUtf8(data)) throw new Error("Incomplete frame");
          fragment = fragmentSchema.parse(JSON.parse(data.toString("utf8")));
        } catch {
          damaged = true;
          break;
        }
        const previous = messages[0];
        // A full page still finishes its oldest message, so pages never split one by count.
        if (previous?.id !== fragment.id && messages.length >= limit) break;
        const candidate = messages.map((message) => ({ ...message }));
        if (previous?.id === fragment.id) {
          candidate[0] = {
            ...previous,
            text: fragment.text + previous.text,
            partial: !fragment.start,
          };
        } else {
          candidate.unshift({
            id: fragment.id,
            role: fragment.role,
            at: fragment.at,
            text: fragment.text,
            partial: !fragment.start,
            sourceEnd: position,
          });
        }
        const newest = candidate.at(-1);
        if (newest && (continued === "unknown" || continued?.id === newest.id))
          newest.partial = true;
        const window = relayHistoryWindow(candidate);
        // Consume only complete frames that will actually be displayed. This keeps
        // byte-boundary paging lossless even when a message spans several pages.
        if (
          window.messages.length !== candidate.length ||
          window.messages.some((message, index) => message.text !== candidate[index]?.text)
        )
          break;
        messages.splice(0, messages.length, ...candidate);
        position -= length + FOOTER_BYTES;
      }
      this.journalIdentity = await this.confirmJournal(file);
      return {
        ...relayHistoryWindow(messages, position > 0, damaged || this.state.incomplete === true),
        damaged,
        cursor: position,
        sourceBound: size,
        bytesRead,
      };
    } finally {
      await file.close();
    }
  }

  /** Reads one bounded source frame, seeking only within the requested message. */
  source(id: string, cursor: RelaySourceCursor) {
    return this.serial(() => this.readSource(id, cursor));
  }
  private async readSource(id: string, cursor: RelaySourceCursor) {
    const file = await relayFile(this.journal);
    try {
      this.journalIdentity = await this.confirmJournal(file);
      if (
        !Number.isSafeInteger(cursor.position) ||
        !Number.isSafeInteger(cursor.bound) ||
        cursor.position < 0 ||
        cursor.position > cursor.bound ||
        cursor.bound > (await file.stat()).size
      )
        throw new Error("Original Relay message is unavailable");
      if (cursor.direction === "forward" && cursor.position === cursor.bound)
        return { text: "", next: null, bytesRead: 0 };
      const frame = await sourceFrame(file, cursor);
      this.journalIdentity = await this.confirmJournal(file);
      if (cursor.direction === "forward" && (frame.fragment.id !== id || frame.fragment.start))
        return { text: "", next: null, bytesRead: frame.bytesRead };
      if (frame.fragment.id !== id) throw new Error("Original Relay message is incomplete");
      const beginning = cursor.direction === "backward" && !frame.fragment.start;
      const next: RelaySourceCursor = {
        ...cursor,
        direction: beginning ? "backward" : "forward",
        position: beginning ? frame.begin : frame.end,
      };
      if (beginning && next.position === 0) throw new Error("Original Relay message is incomplete");
      return {
        text: beginning ? "" : frame.fragment.text,
        next: next.direction === "forward" && next.position === next.bound ? null : next,
        bytesRead: frame.bytesRead,
      };
    } finally {
      await file.close();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.tail;
    await this.release();
  }
}
