import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAILBOX_LIMITS, MAILBOX_STORE_FORMAT, type MailAddress } from "../bridge/index.js";
import { privateDirectory } from "../platform/index.js";
import {
  escalationKey,
  MAIL_PERSON,
  MAILBOX_NEWER_MESSAGE,
  type MailBatch,
  type MailboxStore,
  type MailPost,
  type MailRecord,
  MailRefusedError,
  type MailTry,
  openMailboxStore,
} from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";

const CHAT: MailAddress = "chat:run-1";
const OTHER: MailAddress = "chat:run-2";
const WORKFLOW = `workflow:${randomUUID()}` as const;
const START = Date.parse("2026-12-18T10:00:00.000Z");

let root: string;
let path: string;
let time: number;
let known: Set<string>;
let stores: MailboxStore[];

const open = () => {
  const store = openMailboxStore(path, {
    exists: (address) => known.has(address),
    now: () => new Date(time),
  });
  stores.push(store);
  return store;
};
const post = (over: Partial<MailPost> = {}): MailPost => ({
  from: WORKFLOW,
  to: CHAT,
  kind: "question",
  trust: "data",
  text: "Which branch?",
  ...over,
});
const refusal = (act: () => unknown) => {
  try {
    act();
  } catch (error) {
    if (error instanceof MailRefusedError) return error.reason;
    throw error;
  }
  return "accepted";
};
const texts = (rows: readonly MailRecord[]) => rows.map((row) => row.text);
const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
/** Writes many rows straight into the file in one transaction, as the store would have. */
const seed = (count: number, to: MailAddress, state: "waiting" | "delivered") => {
  const raw = new (sqlite().DatabaseSync)(path);
  const at = new Date(time).toISOString();
  const insert = raw.prepare(
    "INSERT INTO mail (id, to_addr, from_addr, kind, trust, text, accepted_at, state, finished_at) " +
      "VALUES (?, ?, ?, 'notice', 'data', ?, ?, ?, ?)",
  );
  raw.exec("BEGIN");
  for (let i = 0; i < count; i++)
    insert.run(
      randomUUID(),
      to,
      WORKFLOW,
      `seeded ${i}`,
      at,
      state,
      state === "waiting" ? null : at,
    );
  raw.exec("COMMIT");
  raw.close();
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-mailbox-"));
  const directory = join(root, "private");
  await privateDirectory(directory);
  path = join(directory, "mailbox.sqlite");
  time = START;
  known = new Set([CHAT, OTHER, "relay"]);
  stores = [];
});
afterEach(async () => {
  for (const store of stores) store.close();
  await rm(root, { recursive: true, force: true });
});

// Node.js 22.12 needs a flag for node:sqlite; the desktop app runs on Electron's newer Node.js.
describe.skipIf(!sqliteAvailable())("mailbox store", () => {
  it("stamps a new store and hands mail out in acceptance order, one batch at a time", () => {
    const store = open();
    const raw = new (sqlite().DatabaseSync)(path, { readOnly: true });
    const meta = raw.prepare("SELECT key, value FROM code60_meta ORDER BY key").all();
    raw.close();
    expect(meta).toEqual([
      { key: "app", value: "code60" },
      { key: "mailbox:format", value: String(MAILBOX_STORE_FORMAT) },
    ]);

    for (let i = 0; i < MAILBOX_LIMITS.batch + 3; i++) store.insert(post({ text: `m${i}` }));
    store.insert(post({ to: OTHER, text: "elsewhere" }));
    const first: MailBatch | undefined = store.takeBatch(CHAT);
    expect(texts(first?.rows ?? [])).toEqual(
      Array.from({ length: MAILBOX_LIMITS.batch }, (_, i) => `m${i}`),
    );
    expect(first?.rows.every((row) => row.state === "in_turn" && row.batchId === first.id)).toBe(
      true,
    );
    // A row is in one batch only, and nothing more goes out while that turn runs.
    expect(store.takeBatch(CHAT)).toBeUndefined();
    expect(texts(store.takeBatch(OTHER)?.rows ?? [])).toEqual(["elsewhere"]);

    const delivered = store.markDelivered(first?.id ?? "");
    expect(delivered).toHaveLength(MAILBOX_LIMITS.batch);
    expect(delivered.every((row) => row.state === "delivered" && row.finishedAt)).toBe(true);
    expect(texts(store.takeBatch(CHAT)?.rows ?? [])).toEqual(["m20", "m21", "m22"]);
    expect(texts(store.list(CHAT))).toEqual(
      Array.from({ length: MAILBOX_LIMITS.batch + 3 }, (_, i) => `m${i}`),
    );
  });

  it("refuses an unknown address before anything else", () => {
    const store = open();
    const big = "x".repeat(MAILBOX_LIMITS.text + 1);
    expect(refusal(() => store.insert(post({ to: "chat:nobody", text: big })))).toBe(
      "unknown-address",
    );
    expect(refusal(() => store.insert(post({ to: WORKFLOW as unknown as MailAddress })))).toBe(
      "unknown-address",
    );
    expect(refusal(() => store.insert(post({ to: "code60" as unknown as MailAddress })))).toBe(
      "unknown-address",
    );
    known.add("chat:nobody");
    expect(store.insert(post({ to: "chat:nobody" })).state).toBe("waiting");
  });

  it("refuses text that is too large and a post that is not a message", () => {
    const store = open();
    expect(refusal(() => store.insert(post({ text: "x".repeat(MAILBOX_LIMITS.text + 1) })))).toBe(
      "too-large",
    );
    expect(store.insert(post({ text: "x".repeat(MAILBOX_LIMITS.text) })).state).toBe("waiting");
    expect(refusal(() => store.insert(post({ text: "  " })))).toBe("invalid");
    expect(refusal(() => store.insert(post({ trust: "root" as "act" })))).toBe("invalid");
    expect(refusal(() => store.insert(post({ from: "someone" as "relay" })))).toBe("invalid");
    expect(refusal(() => store.insert({ ...post(), extra: 1 } as MailPost))).toBe("invalid");
    expect(store.list(CHAT)).toHaveLength(1);
  });

  it("refuses a post to a mailbox with too many waiting messages", () => {
    const store = open();
    seed(MAILBOX_LIMITS.waiting - 1, CHAT, "waiting");
    expect(store.insert(post({ text: "last one in" })).state).toBe("waiting");
    expect(refusal(() => store.insert(post()))).toBe("mailbox-full");
    // The limit is per mailbox, and a message in its turn still counts until it is delivered.
    expect(store.insert(post({ to: OTHER })).state).toBe("waiting");
    const batch = store.takeBatch(CHAT);
    expect(refusal(() => store.insert(post()))).toBe("mailbox-full");
    store.markDelivered(batch?.id ?? "");
    expect(store.insert(post()).state).toBe("waiting");
    expect(store.list(CHAT, ["waiting"])).toHaveLength(
      MAILBOX_LIMITS.waiting - MAILBOX_LIMITS.batch + 1,
    );
  });

  it("refuses a post that would pass the mailbox's stored bytes, counting bytes not characters", () => {
    const store = open();
    // Three bytes a character: the same count of characters holds three times the bytes.
    const wide = "€".repeat(MAILBOX_LIMITS.text);
    const fits = Math.floor(MAILBOX_LIMITS.bytes / (MAILBOX_LIMITS.text * 3));
    let extra = 1;
    expect(fits).toBeLessThan(MAILBOX_LIMITS.waiting);
    for (let i = 0; i < fits; i++) store.insert(post({ text: wide }));
    expect(refusal(() => store.insert(post({ text: wide })))).toBe("mailbox-full");
    let left = MAILBOX_LIMITS.bytes - fits * MAILBOX_LIMITS.text * 3;
    for (; left > MAILBOX_LIMITS.text; left -= MAILBOX_LIMITS.text) {
      store.insert(post({ text: "x".repeat(MAILBOX_LIMITS.text) }));
      extra += 1;
    }
    expect(refusal(() => store.insert(post({ text: "x".repeat(left + 1) })))).toBe("mailbox-full");
    expect(store.insert(post({ text: "x".repeat(left) })).state).toBe("waiting");
    expect(store.list(CHAT)).toHaveLength(fits + extra);
  });

  it("accepts a reply only to a message addressed to the replier", () => {
    const store = open();
    const question = store.insert(post({ from: "relay", to: CHAT }));
    const reply = store.insert(
      post({ from: CHAT, to: "relay", kind: "result", replyTo: question.id }),
    );
    expect(reply.replyTo).toBe(question.id);
    expect(
      refusal(() => store.insert(post({ from: OTHER, to: "relay", replyTo: question.id }))),
    ).toBe("bad-reply");
    expect(
      refusal(() => store.insert(post({ from: CHAT, to: "relay", replyTo: randomUUID() }))),
    ).toBe("bad-reply");
    // A delivered request can still be answered.
    store.markDelivered(store.takeBatch(CHAT)?.id ?? "");
    expect(store.insert(post({ from: CHAT, to: "relay", replyTo: question.id })).state).toBe(
      "waiting",
    );
    expect(store.list("relay")).toHaveLength(2);
  });

  it("gives the open message back for a repeated sender key", () => {
    const store = open();
    const first = store.insert(post({ key: "q:1" }));
    const again = store.insert(post({ key: "q:1", text: "Asked again" }));
    expect(again.id).toBe(first.id);
    expect(again.text).toBe("Which branch?");
    // The key belongs to its sender; another sender's same key is another message.
    expect(store.insert(post({ from: "relay", key: "q:1" })).id).not.toBe(first.id);
    store.markDelivered(store.takeBatch(CHAT)?.id ?? "");
    expect(store.insert(post({ key: "q:1" })).id).toBe(first.id);
    // Once settled the key is free again.
    expect(store.settle({ from: WORKFLOW, key: "q:1" }).map((row) => row.id)).toEqual([first.id]);
    expect(store.get(first.id)?.state).toBe("settled");
    const next = store.insert(post({ key: "q:1" }));
    expect(next.id).not.toBe(first.id);
    expect(store.settle(next.id).map((row) => row.state)).toEqual(["settled"]);
    expect(store.settle(next.id)).toEqual([]);
  });

  it("reads a sender's waiting mail by key prefix on the key index, and nothing else", () => {
    known.add(OTHER);
    const store = open();
    const run = store.insert(post({ from: "code60", key: "schedule:aa:0000abcd" }));
    const other = store.insert(post({ from: "code60", to: OTHER, key: "schedule:bb:0000abcd" }));
    store.insert(post({ from: "code60", key: "worker:run-1:1:idle" }));
    store.insert(post({ from: "code60", key: "schedule;next" }));
    store.insert(post({ from: "code60" }));
    store.insert(post({ key: "schedule:cc:0000abcd" }));
    const ended = store.insert(post({ from: "code60", key: "schedule:dd:0000abcd" }));
    store.settle(ended.id);
    const read = () => store.waitingKeyed("code60", "schedule:").map((row) => row.id);
    expect(read()).toEqual([run.id, other.id]);
    // A message in a turn or delivered is not waiting.
    store.markDelivered(store.takeBatch(OTHER)?.id ?? "");
    expect(read()).toEqual([run.id]);
    expect(() => store.waitingKeyed("code60", "")).toThrow("Unsupported key prefix");
    const db = new (sqlite().DatabaseSync)(path, { readOnly: true });
    try {
      const plan = db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT * FROM mail WHERE from_addr = ? AND sender_key >= ? " +
            "AND sender_key < ? AND state IN ('waiting','in_turn','delivered') AND state = 'waiting'",
        )
        .all("code60", "schedule:", "schedule;");
      expect(JSON.stringify(plan)).toContain("mail_key");
    } finally {
      db.close();
    }
  });

  it("returns a failed batch with a recorded try and a growing wait, and holds order behind it", () => {
    const store = open();
    const first = store.insert(post({ text: "first" }));
    store.insert(post({ text: "second" }));
    const delays: number[] = [];
    for (let attempt = 1; attempt <= MAILBOX_LIMITS.tries; attempt++) {
      const batch = store.takeBatch(CHAT);
      expect(texts(batch?.rows ?? [])).toEqual(["first", "second"]);
      const back = store.returnBatch(batch?.id ?? "", `refused ${attempt}`);
      expect(back.map((row) => [row.state, row.tries, row.repeat, row.batchId])).toEqual([
        ["waiting", attempt, true, undefined],
        ["waiting", attempt, true, undefined],
      ]);
      const due = Date.parse(back[0]?.nextTryAt ?? "");
      expect(store.nextTryAt()).toBe(back[0]?.nextTryAt);
      delays.push(due - time);
      // Not due yet: nothing goes out, and the message behind does not overtake.
      time = due - 1;
      expect(store.takeBatch(CHAT)).toBeUndefined();
      time = due;
    }
    expect(delays).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000]);
    expect(MAILBOX_LIMITS.firstDelayMs * 2 ** 6).toBeGreaterThan(MAILBOX_LIMITS.maxDelayMs);
    expect(store.tries(first.id).map((entry) => entry.reason)).toEqual(
      Array.from({ length: MAILBOX_LIMITS.tries }, (_, i) => `refused ${i + 1}`),
    );
    // Spent: still stored and waiting, never sent again, until it is passed on or settled.
    time += MAILBOX_LIMITS.maxDelayMs;
    expect(store.takeBatch(CHAT)).toBeUndefined();
    expect(store.list(CHAT, ["waiting"])).toHaveLength(2);
  });

  it("passes a message on and posts the notice in one step, or changes nothing", () => {
    const store = open();
    const stuck = store.insert(post({ text: "stuck", trust: "act", itemId: "item-1" }));
    known.delete("relay");
    expect(refusal(() => store.escalate(stuck.id, "relay", { text: "Could not deliver" }))).toBe(
      "unknown-address",
    );
    expect(store.get(stuck.id)?.state).toBe("waiting");

    known.add("relay");
    const { message, notice } = store.escalate(stuck.id, "relay", { text: "Could not deliver" });
    expect(message).toMatchObject({ state: "escalated", escalatedTo: "relay" });
    expect(notice).toMatchObject({
      from: "code60",
      to: "relay",
      kind: "notice",
      trust: "data",
      state: "waiting",
      key: escalationKey(stuck.id),
      itemId: "item-1",
    });
    expect(() => store.escalate(stuck.id, "relay", { text: "Again" })).toThrow(/escalated/);
    expect(store.takeBatch(CHAT)).toBeUndefined();

    // The next step is the person: no notice, the row records where it went.
    const last = store.escalate(notice?.id ?? "", MAIL_PERSON);
    expect(last.notice).toBeUndefined();
    expect(last.message).toMatchObject({ state: "escalated", escalatedTo: MAIL_PERSON });
    expect(() => store.escalate(randomUUID(), "person")).toThrow(/no message/);
  });

  it("settles a passed-on message together with its waiting notice", () => {
    const store = open();
    const stuck = store.insert(post({ key: "q:9" }));
    const { notice } = store.escalate(stuck.id, "relay", { text: "Could not deliver" });
    const settled = store.settle({ from: WORKFLOW, key: "q:9" });
    expect(settled.map((row) => [row.id, row.state])).toEqual([
      [stuck.id, "settled"],
      [notice?.id, "settled"],
    ]);
    expect(store.takeBatch("relay")).toBeUndefined();
  });

  it("recovers mail a turn was carrying, marked as a repeat, without counting a try", () => {
    const store = open();
    const carried = store.insert(post({ text: "carried" }));
    store.insert(post({ to: OTHER, text: "untouched" }));
    expect(store.takeBatch(CHAT)?.rows).toHaveLength(1);
    store.close();

    const again = open();
    expect(again.get(carried.id)?.state).toBe("in_turn");
    expect(again.recover()).toEqual([CHAT, OTHER]);
    expect(again.get(carried.id)).toMatchObject({ state: "waiting", tries: 0, repeat: true });
    expect(again.get(carried.id)?.batchId).toBeUndefined();
    expect(again.tries(carried.id)).toEqual([]);
    expect(again.list(OTHER)[0]).toMatchObject({ state: "waiting", repeat: false });
    expect(texts(again.takeBatch(CHAT)?.rows ?? [])).toEqual(["carried"]);
  });

  it("prunes old and surplus finished mail and never a waiting message", () => {
    const store = open();
    const waiting = store.insert(post({ text: "old but waiting" }));
    const failed = store.insert(post({ to: OTHER, text: "old and delivered" }));
    store.returnBatch(store.takeBatch(OTHER)?.id ?? "", "busy");
    time += MAILBOX_LIMITS.maxDelayMs;
    store.markDelivered(store.takeBatch(OTHER)?.id ?? "");
    const carried = store.insert(post({ to: "relay", text: "old and in a turn" }));
    store.takeBatch("relay");

    const day = 24 * 60 * 60 * 1000;
    time += MAILBOX_LIMITS.keepDays * day - 1;
    expect(store.prune()).toBe(0);
    time += MAILBOX_LIMITS.maxDelayMs + 2;
    expect(store.prune(new Date(time))).toBe(1);
    expect(store.get(failed.id)).toBeUndefined();
    expect(store.tries(failed.id)).toEqual([]);
    expect(store.get(waiting.id)?.state).toBe("waiting");
    expect(store.get(carried.id)?.state).toBe("in_turn");

    // More finished mail than is kept: the newest stay, and waiting mail is not counted.
    known.add("chat:busy");
    seed(MAILBOX_LIMITS.keepFinished, "chat:busy", "delivered");
    const oldest = store.list("chat:busy")[0];
    for (let i = 0; i < 4; i++) store.insert(post({ to: "chat:busy", text: `waiting ${i}` }));
    time += 1;
    const newest = store.insert(post({ to: "chat:busy", text: "settled last" }));
    store.settle(newest.id);
    expect(store.prune()).toBe(1);
    const kept = store.list("chat:busy");
    expect(kept).toHaveLength(MAILBOX_LIMITS.keepFinished + 4);
    expect(kept.some((row) => row.id === oldest?.id)).toBe(false);
    expect(kept.some((row) => row.id === newest.id)).toBe(true);
    expect(kept.filter((row) => row.state === "waiting")).toHaveLength(4);
  });

  it("keeps everything across a reopen", () => {
    const store = open();
    const one = store.insert(post({ text: "one", key: "k", itemId: "item-7" }));
    const two = store.insert(post({ from: CHAT, to: "relay", replyTo: one.id, trust: "act" }));
    const three = store.insert(post({ text: "three" }));
    store.returnBatch(store.takeBatch(CHAT)?.id ?? "", "Project not open");
    const before = {
      chat: store.list(CHAT),
      relay: store.list("relay"),
      tries: store.tries(one.id),
    };
    const tries: MailTry[] = [{ at: new Date(START).toISOString(), reason: "Project not open" }];
    expect(before.tries).toEqual(tries);
    store.close();

    const again = open();
    expect(again.refused).toBeUndefined();
    expect(again.list(CHAT)).toEqual(before.chat);
    expect(again.list("relay")).toEqual(before.relay);
    expect(again.tries(one.id)).toEqual(before.tries);
    expect(again.get(two.id)).toMatchObject({ replyTo: one.id, trust: "act", from: CHAT });
    expect(again.recover()).toEqual([CHAT, "relay"]);
    time += MAILBOX_LIMITS.firstDelayMs;
    expect(again.takeBatch(CHAT)?.rows.map((row) => row.id)).toEqual([one.id, three.id]);
    // Order continues after the reopen.
    expect(again.insert(post({ text: "four" })).seq).toBeGreaterThan(three.seq);
  });

  it("refuses a format 2 store and leaves its bytes unchanged", async () => {
    const store = open();
    const kept = store.insert(post());
    store.close();
    const raw = new (sqlite().DatabaseSync)(path);
    raw
      .prepare("UPDATE code60_meta SET value = ? WHERE key = 'mailbox:format'")
      .run(String(MAILBOX_STORE_FORMAT + 1));
    raw.close();
    const bytes = await readFile(path);
    const files = await readdir(join(root, "private"));

    const refused = open();
    expect(refused.refused).toBe(MAILBOX_NEWER_MESSAGE);
    expect(refusal(() => refused.insert(post()))).toBe("newer-format");
    expect(() => refused.insert(post())).toThrow(MAILBOX_NEWER_MESSAGE);
    expect(() => refused.list(CHAT)).toThrow(MAILBOX_NEWER_MESSAGE);
    expect(() => refused.takeBatch(CHAT)).toThrow(MAILBOX_NEWER_MESSAGE);
    expect(() => refused.recover()).toThrow(MAILBOX_NEWER_MESSAGE);
    expect(() => refused.prune()).toThrow(MAILBOX_NEWER_MESSAGE);
    expect(() => refused.settle(kept.id)).toThrow(MAILBOX_NEWER_MESSAGE);
    refused.close();
    expect((await readFile(path)).equals(bytes)).toBe(true);
    expect(await readdir(join(root, "private"))).toEqual(files);
  });

  it("does not take over a file that is not a mailbox", async () => {
    const other = new (sqlite().DatabaseSync)(path);
    other.exec("CREATE TABLE notes (body TEXT)");
    other.close();
    const bytes = await readFile(path);
    expect(() => open()).toThrow(/is not a Code60 mailbox/);
    expect((await readFile(path)).equals(bytes)).toBe(true);

    await rm(path);
    await writeFile(path, "", { mode: 0o600 });
    expect(open().insert(post()).state).toBe("waiting");
  });
});

describe.skipIf(!sqliteAvailable())("forgetting a deleted chat's mailbox", () => {
  it("removes every row addressed to it, with their tries, and nothing else", () => {
    const store = open();
    store.insert(post({ text: "to the gone chat" }));
    store.insert(post({ text: "also for it", key: "k1" }));
    store.insert(post({ to: OTHER, text: "for another chat" }));
    // What the gone chat sent stays in its receiver's mailbox.
    store.insert(post({ from: CHAT, to: OTHER, text: "sent by the gone chat" }));
    const batch = store.takeBatch(CHAT);
    if (!batch) throw new Error("No batch");
    store.returnBatch(batch.id, "turn failed");
    expect(store.tries(batch.rows[0]?.id ?? "")).toHaveLength(1);
    expect(store.forget(CHAT)).toBe(2);
    expect(store.list(CHAT)).toEqual([]);
    expect(store.tries(batch.rows[0]?.id ?? "")).toEqual([]);
    expect(texts(store.list(OTHER))).toEqual(["for another chat", "sent by the gone chat"]);
    expect(store.forget(CHAT)).toBe(0);
  });
});
