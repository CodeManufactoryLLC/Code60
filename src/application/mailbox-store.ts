import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, rmSync } from "node:fs";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  isMailAddress,
  MAILBOX_LIMITS,
  MAILBOX_STORE_FORMAT,
  type MailAddress,
  type MailMessage,
  type MailSender,
  type MailState,
  mailMessageSchema,
} from "../bridge/index.js";
import {
  createPrivateFileSync,
  diagnosticMessage,
  hasSpecialBits,
  hostPlatform,
  PRIVATE_FILE_MODE,
  setPathModeSync,
} from "../platform/index.js";

/**
 * The lasting store behind every conversation mailbox: one SQLite file, one row per message, in
 * the order the messages were accepted. A row leaves `waiting` only by being delivered, settled or
 * escalated, and every failed try is kept with its reason. The delivery scheduler decides when to
 * call what; this file only keeps the rows right, one transaction per operation.
 */

/** Why the store did not take a message. */
export type MailRefusal =
  "unknown-address" | "too-large" | "mailbox-full" | "bad-reply" | "invalid" | "newer-format";

/** A post the store refused, or an operation on a store it cannot use. */
export class MailRefusedError extends Error {
  constructor(
    readonly reason: MailRefusal,
    message: string,
  ) {
    super(message);
    this.name = "MailRefusedError";
  }
}

/** Said for every operation on a mailbox file a newer Code60 saved (VER-4.2.1). */
export const MAILBOX_NEWER_MESSAGE = "The mailbox was saved by a newer version of Code60";

/** Where an escalated message went when no conversation is left to take it: the Inbox. */
export const MAIL_PERSON = "person";

/** The sender of every escalation notice. */
const CODE60 = "code60";
/** The sender key of the notice that passes message `id` on. */
export const escalationKey = (id: string) => `escalated:${id}`;

/** One stored message and where it stands. */
export interface MailRecord extends MailMessage {
  /** Acceptance order across all mailboxes. */
  seq: number;
  state: MailState;
  /** Failed tries so far; at `MAILBOX_LIMITS.tries` the message is spent and is sent no more. */
  tries: number;
  /** True once the message may already have reached its receiver in an earlier turn. */
  repeat: boolean;
  /** Not sent before this time. */
  nextTryAt?: string;
  /** The batch that carries it while `in_turn`. */
  batchId?: string;
  finishedAt?: string;
  /** The address it was passed on to, or `person`. */
  escalatedTo?: MailAddress | typeof MAIL_PERSON;
  /** The escalation item it belongs to, when a router owns it. */
  itemId?: string;
}

/** What a sender gives; the store adds the id and the time. */
export interface MailPost extends Omit<MailMessage, "id" | "acceptedAt"> {
  itemId?: string;
}

export interface MailTry {
  at: string;
  reason: string;
}

export interface MailBatch {
  id: string;
  to: MailAddress;
  rows: MailRecord[];
}

export interface MailboxStoreOptions {
  /** Whether the conversation behind an address exists, so it has a mailbox. */
  exists(address: MailAddress): boolean;
  now?: () => Date;
}

export interface MailboxStore {
  /** Set when the file was saved by a newer Code60: every operation but `close` then throws it. */
  readonly refused?: string;
  /**
   * Stores a message and returns it, or throws a {@link MailRefusedError}. A post with the sender
   * key of a message that is still open returns that message instead of a second copy.
   */
  insert(post: MailPost): MailRecord;
  get(id: string): MailRecord | undefined;
  /** A mailbox's messages in acceptance order, finished ones included until pruned. */
  list(to: MailAddress, states?: readonly MailState[]): MailRecord[];
  /**
   * The waiting messages one sender posted whose key starts with `keyPrefix`, in acceptance order.
   * Read by key range, so a sender's other mail is never loaded.
   */
  waitingKeyed(from: MailSender, keyPrefix: string): MailRecord[];
  /** How many messages each mailbox holds that are waiting or in a turn; none means no entry. */
  counts(): Map<MailAddress, number>;
  /** The recorded failed tries of one message, oldest first. */
  tries(id: string): MailTry[];
  /**
   * Removes one mailbox for good, as a deleted chat's: every row addressed to it and their tries.
   * Rows it sent to others stay in theirs. Returns how many rows went.
   */
  forget(to: MailAddress): number;
  /**
   * Moves the next due messages of one mailbox into a turn, in acceptance order. It stops at the
   * first message that is not due yet or is spent, so order holds, and gives nothing while an
   * earlier batch of that mailbox is still in its turn. With `ids`, the receiver chose the batch:
   * those of them that wait, are due and are not spent, in acceptance order.
   */
  takeBatch(to: MailAddress, ids?: readonly string[]): MailBatch | undefined;
  /** The turn that carried the batch ended: its messages are delivered. */
  markDelivered(batchId: string): MailRecord[];
  /**
   * The batch did not reach its receiver: each message waits again with one more try counted, the
   * reason recorded and its next try set. Returns the rows; the spent ones have used every try.
   */
  returnBatch(batchId: string, reason: string): MailRecord[];
  /**
   * The receiver held the batch back before its turn started (a person's Stop holds that mail):
   * its messages wait again as they were, with no try counted.
   */
  releaseBatch(batchId: string): MailRecord[];
  /**
   * The sender's matter is closed: the message, by id or by sender and key, becomes `settled`
   * wherever it stands, and so do the notices that passed it on. Returns every row that changed.
   */
  settle(target: string | { from: string; key: string }): MailRecord[];
  /**
   * Passes an undelivered message on, in one transaction: the row becomes `escalated`, and when
   * the next step is a conversation the notice is posted to its mailbox with trust `data`. A
   * refused notice leaves the row as it was.
   */
  escalate(
    id: string,
    to: MailAddress | typeof MAIL_PERSON,
    notice?: { text: string },
  ): { message: MailRecord; notice?: MailRecord };
  /**
   * After a restart: every message a turn was carrying waits again, marked as a possible repeat,
   * with no try counted. Returns each mailbox that has waiting mail.
   */
  recover(): MailAddress[];
  /** The earliest time a waiting message becomes due, when one is held back. */
  nextTryAt(): string | undefined;
  /** Removes finished messages that are too old or too many. Returns how many. */
  prune(now?: Date): number;
  close(): void;
}

const APP = "code60";
const FORMAT_KEY = "mailbox:format";
const OPEN_STATES = "'waiting','in_turn','delivered'";
const UNDELIVERED = "'waiting','in_turn'";
const FINISHED = "'delivered','settled','escalated'";

const SCHEMA_SQL = `
CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE mail (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL, to_addr TEXT NOT NULL, from_addr TEXT NOT NULL,
  kind TEXT NOT NULL, reply_to TEXT, trust TEXT NOT NULL, text TEXT NOT NULL,
  accepted_at TEXT NOT NULL, sender_key TEXT, item_id TEXT,
  state TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, repeat INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT, batch_id TEXT, finished_at TEXT, escalated_to TEXT
);
CREATE INDEX mail_box ON mail (to_addr, state, seq);
CREATE UNIQUE INDEX mail_key ON mail (from_addr, sender_key)
  WHERE sender_key IS NOT NULL AND state IN (${OPEN_STATES});
CREATE INDEX mail_batch ON mail (batch_id) WHERE batch_id IS NOT NULL;
CREATE TABLE mail_tries (mail_id TEXT NOT NULL, at TEXT NOT NULL, reason TEXT NOT NULL);
CREATE INDEX mail_tries_mail ON mail_tries (mail_id);
`;

const REASON_LIMIT = 2_000;

function sqlite(): typeof import("node:sqlite") {
  let found: typeof import("node:sqlite") | undefined;
  try {
    found = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
  } catch {
    found = undefined;
  }
  if (!found)
    throw new Error(
      "Could not open the mailbox: this version of Node.js has no built-in database support. Install Node.js 24 or later.",
    );
  return found;
}

type Row = Record<string, unknown>;

const optional = (value: unknown) => (value === null ? undefined : String(value));

/** The first key past every key that starts with `prefix`, for a range read on the key index. */
function keyRangeEnd(prefix: string): string {
  const last = prefix.charCodeAt(prefix.length - 1);
  if (!prefix || (last >= 0xd800 && last <= 0xdfff)) throw new Error("Unsupported key prefix");
  return `${prefix.slice(0, -1)}${String.fromCharCode(last + 1)}`;
}

function record(row: Row): MailRecord {
  const result: MailRecord = {
    seq: Number(row.seq),
    id: String(row.id),
    from: String(row.from_addr) as MailRecord["from"],
    to: String(row.to_addr) as MailAddress,
    kind: String(row.kind) as MailRecord["kind"],
    trust: String(row.trust) as MailRecord["trust"],
    text: String(row.text),
    acceptedAt: String(row.accepted_at),
    state: String(row.state) as MailState,
    tries: Number(row.tries),
    repeat: Number(row.repeat) === 1,
  };
  const extras = {
    replyTo: optional(row.reply_to),
    key: optional(row.sender_key),
    itemId: optional(row.item_id),
    nextTryAt: optional(row.next_try_at),
    batchId: optional(row.batch_id),
    finishedAt: optional(row.finished_at),
    escalatedTo: optional(row.escalated_to) as MailRecord["escalatedTo"],
  };
  for (const [name, value] of Object.entries(extras))
    if (value !== undefined) Object.assign(result, { [name]: value });
  return result;
}

/** Checks an existing file the way the project database is checked, before SQLite opens it. */
function assertSafeFile(path: string): number {
  const info = lstatSync(path);
  if (!info.isFile()) throw new Error(`Not a mailbox file: ${path}`);
  if (info.nlink !== 1)
    throw new Error(`Unsafe mailbox file: ${path} (hard-linked files are not allowed)`);
  if (!hostPlatform().ownedByCurrentUser(path, info))
    throw new Error(`Unsafe mailbox file: ${path} (must be owned by the current user)`);
  if (hasSpecialBits(info.mode) || hostPlatform().othersCanWrite(path, info))
    throw new Error(
      `Unsafe mailbox file: ${path} (others must not be able to write it${hostPlatform().permissionModes ? "; run chmod 600" : ""})`,
    );
  return info.size;
}

/**
 * Reads the stamp of a file that already holds something. Returns "newer" for a format this build
 * must not touch, and throws for a file that is not a mailbox at all.
 */
function readStamp(db: DatabaseSync, path: string): "current" | "newer" {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => String(row.name));
  if (!tables.includes("code60_meta")) throw new Error(`${path} is not a Code60 mailbox`);
  const meta = new Map(
    db
      .prepare("SELECT key, value FROM code60_meta")
      .all()
      .map((row) => [String(row.key), String(row.value)]),
  );
  if (meta.get("app") !== APP || !meta.has(FORMAT_KEY))
    throw new Error(`${path} is not a Code60 mailbox`);
  const format = Number(meta.get(FORMAT_KEY));
  if (!Number.isInteger(format) || format < 1)
    throw new Error(`${path} has an unreadable mailbox format`);
  if (format > MAILBOX_STORE_FORMAT) return "newer";
  if (format !== MAILBOX_STORE_FORMAT || !tables.includes("mail") || !tables.includes("mail_tries"))
    throw new Error(`${path} has an unsupported mailbox format`);
  return "current";
}

function refusedStore(): MailboxStore {
  const refuse = (): never => {
    throw new MailRefusedError("newer-format", MAILBOX_NEWER_MESSAGE);
  };
  return {
    refused: MAILBOX_NEWER_MESSAGE,
    insert: refuse,
    get: refuse,
    list: refuse,
    waitingKeyed: refuse,
    counts: refuse,
    tries: refuse,
    takeBatch: refuse,
    markDelivered: refuse,
    returnBatch: refuse,
    releaseBatch: refuse,
    settle: refuse,
    escalate: refuse,
    recover: refuse,
    nextTryAt: refuse,
    prune: refuse,
    forget: refuse,
    close: () => {},
  };
}

/**
 * Opens the mailbox store. A missing or empty file is set up and stamped; a file of the current
 * format is read as it is; a file a newer Code60 saved is looked at read-only and left untouched,
 * and the store that comes back refuses every operation with {@link MAILBOX_NEWER_MESSAGE}.
 * Anything else that is not a mailbox throws.
 */
export function openMailboxStore(path: string, options: MailboxStoreOptions): MailboxStore {
  const { DatabaseSync } = sqlite();
  const existed = existsSync(path);
  const size = existed ? assertSafeFile(path) : 0;
  let db: DatabaseSync | undefined;
  let newer = false;
  try {
    if (size > 0) {
      // Look before touching. A plain read-only connection would still create the write-ahead
      // log's side files next to a file this build may not own, so the file is opened as
      // immutable, which reads its bytes and nothing else. Only a log left behind by a crash needs
      // the plain connection, since the newest stamp may be in that log.
      const location = pathToFileURL(path);
      if (!existsSync(`${path}-wal`)) location.searchParams.set("immutable", "1");
      const look = new DatabaseSync(location, { readOnly: true });
      let stamp: "current" | "newer";
      try {
        look.exec("PRAGMA busy_timeout = 2000");
        stamp = readStamp(look, path);
      } finally {
        look.close();
      }
      if (stamp === "newer") return refusedStore();
    }
    if (!existed) createPrivateFileSync(path);
    db = new DatabaseSync(path);
    // DatabaseSync runs on the main thread, so a contending writer must fail promptly.
    db.exec("PRAGMA busy_timeout = 2000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("BEGIN IMMEDIATE");
    try {
      // Decided inside the write transaction, so two processes cannot both set up one file.
      const empty =
        db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get()?.n === 0;
      if (empty) {
        db.exec(SCHEMA_SQL);
        const insert = db.prepare("INSERT INTO code60_meta (key, value) VALUES (?, ?)");
        insert.run("app", APP);
        insert.run(FORMAT_KEY, String(MAILBOX_STORE_FORMAT));
      } else newer = readStamp(db, path) === "newer";
      // Nothing was written when the file is not empty, so this ends the transaction either way.
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (!existed) setPathModeSync(path, PRIVATE_FILE_MODE);
  } catch (error) {
    db?.close();
    if (!existed) rmSync(path, { force: true });
    const text = diagnosticMessage(error);
    throw new Error(text.startsWith(path) ? text : `Could not open ${path}: ${text}`);
  }
  if (newer) {
    // Only reachable when a newer Code60 stamped the file between the look and this open.
    db.close();
    return refusedStore();
  }
  return liveStore(db, options);
}

function liveStore(db: DatabaseSync, options: MailboxStoreOptions): MailboxStore {
  const clock = options.now ?? (() => new Date());
  const all = (sql: string, ...params: SQLInputValue[]) => db.prepare(sql).all(...params) as Row[];
  const get = (sql: string, ...params: SQLInputValue[]) =>
    db.prepare(sql).get(...params) as Row | undefined;
  const run = (sql: string, ...params: SQLInputValue[]) =>
    Number(db.prepare(sql).run(...params).changes);
  const transaction = <T>(write: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const byId = (id: string) => {
    const row = get("SELECT * FROM mail WHERE id = ?", id);
    return row ? record(row) : undefined;
  };
  const byBatch = (batchId: string) =>
    all("SELECT * FROM mail WHERE batch_id = ? AND state = 'in_turn' ORDER BY seq", batchId).map(
      record,
    );

  /** Every check and the insert itself; runs inside the caller's transaction. */
  const accept = (post: MailPost): MailRecord => {
    const { itemId, ...message } = post;
    const parsed = mailMessageSchema.safeParse(
      { ...message, id: randomUUID(), acceptedAt: clock().toISOString() },
      { jitless: true },
    );
    const issues = parsed.success ? [] : parsed.error.issues;
    const about = (field: string) => issues.find((issue) => issue.path[0] === field);
    // The checks run in one fixed order, so a post that fails several is refused for the first.
    if (about("to") || !isMailAddress(String(post.to)) || !options.exists(post.to))
      throw new MailRefusedError("unknown-address", `There is no mailbox at ${String(post.to)}`);
    if (typeof post.text === "string" && post.text.length > MAILBOX_LIMITS.text)
      throw new MailRefusedError(
        "too-large",
        `The message is too large: ${post.text.length} characters, and the most is ${MAILBOX_LIMITS.text}`,
      );
    if (!parsed.success)
      throw new MailRefusedError("invalid", issues[0]?.message ?? "The message is not valid");
    if (
      itemId !== undefined &&
      (typeof itemId !== "string" || itemId === "" || itemId.length > 200)
    )
      throw new MailRefusedError("invalid", "An item id must be 1 to 200 characters");
    const mail = parsed.data;
    if (mail.key !== undefined) {
      const open = get(
        `SELECT * FROM mail WHERE from_addr = ? AND sender_key = ? AND state IN (${OPEN_STATES})`,
        mail.from,
        mail.key,
      );
      if (open) return record(open);
    }
    const held = get(
      `SELECT count(*) AS n, coalesce(sum(length(CAST(text AS BLOB))), 0) AS bytes FROM mail WHERE to_addr = ? AND state IN (${UNDELIVERED})`,
      mail.to,
    );
    if (Number(held?.n) >= MAILBOX_LIMITS.waiting)
      throw new MailRefusedError(
        "mailbox-full",
        `The mailbox at ${mail.to} is full: ${MAILBOX_LIMITS.waiting} messages are waiting`,
      );
    if (Number(held?.bytes) + Buffer.byteLength(mail.text, "utf8") > MAILBOX_LIMITS.bytes)
      throw new MailRefusedError(
        "mailbox-full",
        `The mailbox at ${mail.to} is full: its waiting messages may hold ${MAILBOX_LIMITS.bytes} bytes at most`,
      );
    if (mail.replyTo !== undefined) {
      const asked = get("SELECT to_addr FROM mail WHERE id = ?", mail.replyTo);
      if (!asked)
        throw new MailRefusedError("bad-reply", `There is no message ${mail.replyTo} to reply to`);
      if (asked.to_addr !== mail.from)
        throw new MailRefusedError(
          "bad-reply",
          `Message ${mail.replyTo} was not addressed to ${mail.from}`,
        );
    }
    run(
      "INSERT INTO mail (id, to_addr, from_addr, kind, reply_to, trust, text, accepted_at, sender_key, item_id, state) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')",
      mail.id,
      mail.to,
      mail.from,
      mail.kind,
      mail.replyTo ?? null,
      mail.trust,
      mail.text,
      mail.acceptedAt,
      mail.key ?? null,
      itemId ?? null,
    );
    return byId(mail.id) as MailRecord;
  };

  /** Settles the rows found and, for each, the open notices that passed it on. */
  const settleRows = (rows: MailRecord[], at: string): MailRecord[] => {
    const changed: MailRecord[] = [];
    const queue = [...rows];
    for (let row = queue.shift(); row; row = queue.shift()) {
      if (row.state !== "settled") {
        run(
          "UPDATE mail SET state = 'settled', finished_at = ?, batch_id = NULL, next_try_at = NULL WHERE id = ?",
          at,
          row.id,
        );
        changed.push(byId(row.id) as MailRecord);
      }
      queue.push(
        ...all(
          "SELECT * FROM mail WHERE from_addr = ? AND sender_key = ? AND state != 'settled'",
          CODE60,
          escalationKey(row.id),
        ).map(record),
      );
    }
    return changed;
  };

  return {
    insert: (post) => transaction(() => accept(post)),
    get: byId,
    list: (to, states) =>
      all("SELECT * FROM mail WHERE to_addr = ? ORDER BY seq", to)
        .map(record)
        .filter((row) => !states || states.includes(row.state)),
    waitingKeyed: (from, keyPrefix) =>
      all(
        // The open-states term lets SQLite read the partial key index (`mail_key`).
        "SELECT * FROM mail WHERE from_addr = ? AND sender_key >= ? AND sender_key < ? " +
          `AND state IN (${OPEN_STATES}) AND state = 'waiting' ORDER BY seq`,
        from,
        keyPrefix,
        keyRangeEnd(keyPrefix),
      ).map(record),
    counts: () =>
      new Map(
        all(
          `SELECT to_addr, count(*) AS n FROM mail WHERE state IN (${UNDELIVERED}) GROUP BY to_addr`,
        ).map((row) => [String(row.to_addr) as MailAddress, Number(row.n)]),
      ),
    tries: (id) =>
      all("SELECT at, reason FROM mail_tries WHERE mail_id = ? ORDER BY rowid", id).map((row) => ({
        at: String(row.at),
        reason: String(row.reason),
      })),
    takeBatch: (to, ids) =>
      transaction(() => {
        if (get("SELECT 1 FROM mail WHERE to_addr = ? AND state = 'in_turn' LIMIT 1", to))
          return undefined;
        const now = clock().toISOString();
        const rows: MailRecord[] = [];
        const due = (row: MailRecord) =>
          (row.nextTryAt === undefined || row.nextTryAt <= now) && row.tries < MAILBOX_LIMITS.tries;
        if (ids) {
          const chosen = new Set(ids);
          for (const row of all(
            "SELECT * FROM mail WHERE to_addr = ? AND state = 'waiting' ORDER BY seq",
            to,
          ).map(record))
            if (chosen.has(row.id) && due(row) && rows.length < MAILBOX_LIMITS.batch)
              rows.push(row);
        } else
          for (const row of all(
            "SELECT * FROM mail WHERE to_addr = ? AND state = 'waiting' ORDER BY seq LIMIT ?",
            to,
            MAILBOX_LIMITS.batch,
          ).map(record)) {
            if (!due(row)) break;
            rows.push(row);
          }
        if (rows.length === 0) return undefined;
        const id = randomUUID();
        for (const row of rows)
          run("UPDATE mail SET state = 'in_turn', batch_id = ? WHERE id = ?", id, row.id);
        return { id, to, rows: byBatch(id) };
      }),
    markDelivered: (batchId) =>
      transaction(() => {
        const rows = byBatch(batchId);
        const at = clock().toISOString();
        for (const row of rows)
          run(
            "UPDATE mail SET state = 'delivered', finished_at = ?, next_try_at = NULL WHERE id = ?",
            at,
            row.id,
          );
        return rows.map((row) => byId(row.id) as MailRecord);
      }),
    returnBatch: (batchId, reason) =>
      transaction(() => {
        const rows = byBatch(batchId);
        const now = clock();
        const at = now.toISOString();
        const why = reason.trim().slice(0, REASON_LIMIT) || "no reason given";
        for (const row of rows) {
          const tries = row.tries + 1;
          const delay = Math.min(
            MAILBOX_LIMITS.firstDelayMs * 2 ** (tries - 1),
            MAILBOX_LIMITS.maxDelayMs,
          );
          run("INSERT INTO mail_tries (mail_id, at, reason) VALUES (?, ?, ?)", row.id, at, why);
          run(
            "UPDATE mail SET state = 'waiting', batch_id = NULL, repeat = 1, tries = ?, next_try_at = ? WHERE id = ?",
            tries,
            new Date(now.getTime() + delay).toISOString(),
            row.id,
          );
        }
        return rows.map((row) => byId(row.id) as MailRecord);
      }),
    releaseBatch: (batchId) =>
      transaction(() => {
        const rows = byBatch(batchId);
        for (const row of rows)
          run("UPDATE mail SET state = 'waiting', batch_id = NULL WHERE id = ?", row.id);
        return rows.map((row) => byId(row.id) as MailRecord);
      }),
    settle: (target) =>
      transaction(() => {
        const rows =
          typeof target === "string"
            ? all("SELECT * FROM mail WHERE id = ?", target)
            : all(
                "SELECT * FROM mail WHERE from_addr = ? AND sender_key = ? AND state != 'settled'",
                target.from,
                target.key,
              );
        return settleRows(rows.map(record), clock().toISOString());
      }),
    escalate: (id, to, notice) =>
      transaction(() => {
        const row = byId(id);
        if (!row) throw new Error(`There is no message ${id}`);
        if (row.state !== "waiting" && row.state !== "in_turn")
          throw new Error(`Message ${id} is ${row.state} and cannot be passed on`);
        if (to !== MAIL_PERSON && !notice)
          throw new Error("A message passed on to a conversation needs its notice");
        if (to === MAIL_PERSON && notice)
          throw new Error("A message passed on to the person has no notice to post");
        // The notice is checked like any post; when it is refused, the row stays as it was.
        const posted =
          to !== MAIL_PERSON && notice
            ? accept({
                from: CODE60,
                to,
                kind: "notice",
                trust: "data",
                text: notice.text,
                key: escalationKey(id),
                ...(row.itemId === undefined ? {} : { itemId: row.itemId }),
              })
            : undefined;
        run(
          "UPDATE mail SET state = 'escalated', escalated_to = ?, finished_at = ?, batch_id = NULL, next_try_at = NULL WHERE id = ?",
          to,
          clock().toISOString(),
          id,
        );
        const message = byId(id) as MailRecord;
        return posted ? { message, notice: posted } : { message };
      }),
    recover: () =>
      transaction(() => {
        run(
          "UPDATE mail SET state = 'waiting', batch_id = NULL, repeat = 1 WHERE state = 'in_turn'",
        );
        return all(
          "SELECT to_addr FROM mail WHERE state = 'waiting' GROUP BY to_addr ORDER BY min(seq)",
        ).map((row) => String(row.to_addr) as MailAddress);
      }),
    nextTryAt: () =>
      optional(get("SELECT min(next_try_at) AS at FROM mail WHERE state = 'waiting'")?.at ?? null),
    prune: (now = clock()) =>
      transaction(() => {
        const before = new Date(
          now.getTime() - MAILBOX_LIMITS.keepDays * 24 * 60 * 60 * 1000,
        ).toISOString();
        // Only finished rows are ever chosen: a waiting or in-turn message is never removed.
        const doomed = all(
          `SELECT id FROM (
             SELECT id, finished_at,
               row_number() OVER (PARTITION BY to_addr ORDER BY finished_at DESC, seq DESC) AS place
             FROM mail WHERE state IN (${FINISHED})
           ) WHERE finished_at < ? OR place > ?`,
          before,
          MAILBOX_LIMITS.keepFinished,
        ).map((row) => String(row.id));
        for (const id of doomed) {
          run("DELETE FROM mail_tries WHERE mail_id = ?", id);
          run(`DELETE FROM mail WHERE id = ? AND state IN (${FINISHED})`, id);
        }
        return doomed.length;
      }),
    forget: (to) =>
      transaction(() => {
        const ids = all("SELECT id FROM mail WHERE to_addr = ?", to).map((row) => String(row.id));
        for (const id of ids) run("DELETE FROM mail_tries WHERE mail_id = ?", id);
        run("DELETE FROM mail WHERE to_addr = ?", to);
        return ids.length;
      }),
    close: () => {
      if (db.isOpen) db.close();
    },
  };
}
