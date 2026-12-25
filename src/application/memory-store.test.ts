import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MEMORY_SETTINGS,
  type MemoryCandidate,
  type MemoryGeneration,
  type MemorySource,
} from "../bridge/index.js";
import { hostPlatform } from "../platform/index.js";
import { MemoryStore } from "./memory-store.js";
import { sqliteAvailable } from "./projects.js";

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

// Node 22.12 has SQLite but lacks the FTS5 tables required by these memory fixtures.
function sqliteFtsAvailable(): boolean {
  if (!sqliteAvailable()) return false;
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const database = new sqlite.DatabaseSync(":memory:");
  try {
    return (
      database.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled").get()
        ?.enabled === 1
    );
  } finally {
    database.close();
  }
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected test fixture value");
  return value;
}

let dir: string;
let store: MemoryStore;
const at = "2026-11-13T12:00:00.000Z";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "code60-memory-store-"));
  store = new MemoryStore(join(dir, "memory"));
});
afterEach(async () => {
  vi.useRealTimers();
  store.close();
  await rm(dir, { recursive: true, force: true });
});
function source(
  cid: string,
  text = "Use Redis for the cache.",
  role: MemorySource["role"] = "human",
): MemorySource {
  return { id: randomUUID(), conversationId: cid, text, role, at, ordinal: 1, start: 0 };
}
function generation(
  s: MemorySource,
  type: "semantic" | "lesson" | "history" | "episodic" = "semantic",
): MemoryGeneration {
  const citations = [{ sourceId: s.id, start: 0, end: s.text.length, quote: s.text }];
  return {
    goal: "Investigate the cache",
    constraints: [],
    decisions: [],
    attempts: [],
    questions: [],
    next: "Test the cache",
    citations,
    memories: [
      {
        type,
        text: s.text,
        subject: "cache",
        condition: type === "lesson" ? "When testing the cache" : "",
        correction: false,
        citations,
      },
    ],
  };
}
function publish(cid: string, s: MemorySource, value = generation(s)) {
  store.append(cid, randomUUID(), [s], true);
  // A completed marker commits its exact physical turn only.
  const range = store.range(cid);
  store.publish(cid, range.cursor, range.boundary, value, "fixture");
  return must(store.browse({ conversationId: cid }).records[0]);
}
function candidate(text: string, subject = "deploys", type: MemoryCandidate["type"] = "semantic") {
  return { type, text, subject, condition: "", correction: false };
}
/** Counts rows the store exposes no reader for, to prove cleanup rather than assume it. */
function countRows(table: "sources" | "suppressed_capture"): number {
  store.close();
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const database = new sqlite.DatabaseSync(join(dir, "memory", "memory.sqlite"));
  try {
    return Number(database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? 0);
  } finally {
    database.close();
    store = new MemoryStore(join(dir, "memory"));
  }
}
describe.skipIf(!sqliteFtsAvailable())("private application memory", () => {
  it.each([false, true])(
    "restores a surviving fact after rewinding a correction=%s",
    (correction) => {
      const c = store.register("project:rewind", "Chat", dir);
      const original = publish(c.id, source(c.id));
      const changed = { ...source(c.id, "Use SQLite for the cache."), ordinal: 2 };
      const value = generation(changed);
      must(value.memories[0]).correction = correction;
      publish(c.id, changed, value);
      expect(store.detail(original.id).record.state).toBe(correction ? "superseded" : "disputed");
      store.close();
      store = new MemoryStore(join(dir, "memory"));
      store.rewind("project:rewind", 2);
      expect(store.eligible(c.id).map((record) => record.text)).toEqual([original.text]);
      store.rewind("project:rewind", 2);
      expect(store.eligible(c.id).map((record) => record.text)).toEqual([original.text]);
    },
  );
  it("preserves a human edit made after a discarded correction", () => {
    const c = store.register("project:rewind", "Chat", dir);
    const original = publish(c.id, source(c.id));
    const changed = { ...source(c.id, "Use SQLite for the cache."), ordinal: 2 };
    const value = generation(changed);
    must(value.memories[0]).correction = true;
    publish(c.id, changed, value);
    const current = store.detail(original.id).record;
    store.action({
      type: "edit",
      id: original.id,
      revision: current.revision,
      text: "Human cache choice",
      pinned: true,
    });
    const edited = store.detail(original.id).record;
    store.rewind("project:rewind", 2);
    expect(store.detail(original.id).record).toEqual(edited);
  });
  it("restores derived state across consecutive request Undos", () => {
    const c = store.register("project:rewind", "Chat", dir);
    const original = publish(c.id, source(c.id));
    publish(c.id, { ...source(c.id, "Use SQLite for the cache."), ordinal: 2 });
    publish(c.id, { ...source(c.id, "Use Memcached for the cache."), ordinal: 3 });
    store.rewind("project:rewind", 3);
    expect(store.detail(original.id).record.state).toBe("disputed");
    store.rewind("project:rewind", 2);
    expect(store.eligible(c.id).map((record) => record.text)).toEqual([original.text]);
  });
  it.each([true, false])(
    "ignores discarded project candidates when relearning identical=%s evidence",
    (identical) => {
      const c = store.register("project:rewind", "Chat", dir);
      const discarded = publish(c.id, source(c.id));
      store.rewind("project:rewind", 1);
      const fresh = {
        ...source(c.id, identical ? discarded.text : "Use SQLite for the cache."),
        ordinal: 2,
      };
      const learned = publish(c.id, fresh);
      expect(learned.id).not.toBe(discarded.id);
      expect(learned.state).toBe("active");
      expect(store.eligible(c.id).map((record) => record.id)).toEqual([learned.id]);
    },
  );

  it("suppresses discarded turns and stale extraction while retaining surviving and unrelated evidence", () => {
    const c = store.register("project:chat", "Chat", null);
    const other = store.register("project:other", "Other", null);
    const surviving = source(c.id, "Use Redis for the cache.");
    publish(c.id, surviving);
    const discarded = { ...source(c.id, "Retry failed requests seven times."), ordinal: 2 };
    const value = generation(discarded);
    must(value.memories[0]).subject = "retries";
    publish(c.id, discarded, value);
    publish(other.id, source(other.id, "Other chat remains available."));
    const pending = { ...source(c.id, "Pending discarded extraction."), ordinal: 3 };
    store.append(c.id, "pending", [pending], true);
    const range = store.range(c.id);
    expect(store.checkpoint(c.id)).not.toBe("");
    expect(store.rewind("project:chat", 2)).toEqual([c.id]);
    expect(store.eligible(c.id).map((record) => record.text)).toEqual([surviving.text]);
    expect(store.lexical(c.id, "seven")).toEqual([]);
    expect(store.range(c.id).sources).toEqual([]);
    expect(store.checkpoint(c.id)).toBe("");
    expect(store.eligible(other.id).map((record) => record.text)).toEqual([
      "Other chat remains available.",
    ]);
    expect(() =>
      store.publish(c.id, range.cursor, range.boundary, generation(pending), "late"),
    ).toThrow("changed");
    expect(store.browse({ conversationId: c.id }).records).toHaveLength(2);
    expect(() => store.rewind("project:chat", -1)).toThrow("boundary");
  });
  it("distinguishes type, conditions, subject and dated events when deduplicating", () => {
    const c = store.register("c", "Chat", null);
    publish(c.id, source(c.id));
    publish(c.id, source(c.id));
    const episode = source(c.id);
    publish(c.id, episode, generation(episode, "episodic"));
    const otherSubject = source(c.id);
    const subjectValue = generation(otherSubject);
    must(subjectValue.memories[0]).subject = "client-cache";
    publish(c.id, otherSubject, subjectValue);
    const lesson = source(c.id);
    publish(c.id, lesson, generation(lesson, "lesson"));
    const conditional = source(c.id);
    const conditionValue = generation(conditional, "lesson");
    must(conditionValue.memories[0]).condition = "When deploying production";
    publish(c.id, conditional, conditionValue);
    const later = { ...source(c.id), at: "2026-11-14T12:00:00.000Z" };
    publish(c.id, later, generation(later, "episodic"));
    const repeated = { ...source(c.id), at: later.at };
    publish(c.id, repeated, generation(repeated, "episodic"));
    const records = store.browse({}).records;
    expect(records).toHaveLength(6);
    expect(records.every((r) => r.state === "active")).toBe(true);
    expect(records.filter((r) => r.type === "episodic").map((r) => r.eventAt)).toEqual([
      later.at,
      at,
    ]);
  });
  it("persists settings, exact evidence, revisions and all four memory types across restart", async () => {
    const c = store.register("chat", "Chat", null);
    for (const type of ["episodic", "semantic", "lesson", "history"] as const) {
      const s = source(c.id, `${type}: Redis was unavailable.`);
      publish(c.id, s, generation(s, type));
    }
    expect(store.browse({}).records.map((r) => r.type)).toEqual([
      "history",
      "lesson",
      "semantic",
      "episodic",
    ]);
    const record = must(store.browse({}).records[0]);
    expect(store.detail(record.id).sources[0]?.text).toBe("history: Redis was unavailable.");
    expect(store.detail(record.id).revisions).toHaveLength(1);
    store.configure({ ...DEFAULT_MEMORY_SETTINGS, enabled: false });
    store.close();
    store = new MemoryStore(join(dir, "memory"));
    expect(store.settings().enabled).toBe(false);
    expect(store.register("chat", "Chat", null).id).toBe(c.id);
    expect(store.browse({}).records).toHaveLength(4);
    // Windows keeps access in lists, not mode bits: there the host port judges the same privacy.
    const file = join(dir, "memory", "memory.sqlite");
    if (onWindows) expect(hostPlatform().ownerOnly(file, await lstat(file))).toBe(true);
    else expect((await lstat(file)).mode & 0o077).toBe(0);
  });
  it("shares only durable project identity and human-promoted global memories", async () => {
    const a = join(dir, "a"),
      b = join(dir, "b");
    await mkdir(a);
    await mkdir(b);
    const one = store.register("one", "One", a);
    const two = store.register("two", "Two", a);
    const other = store.register("three", "Other", b);
    const relay = store.register("relay", "Relay", null);
    const r = publish(one.id, source(one.id));
    publish(relay.id, source(relay.id, "Unassigned Relay context."));
    expect(store.eligible(two.id).map((r) => r.id)).toEqual([r.id]);
    expect(store.eligible(other.id)).toEqual([]);
    expect(store.eligible(relay.id)).toHaveLength(1);
    store.action({ type: "promote", id: r.id, revision: r.revision });
    expect(store.eligible(other.id)[0]?.scope).toBe("global");
    expect(store.lexical(other.id, "Redis")).toEqual([r.id]);
    // Search sees every active memory, whatever recall would share with a conversation.
    expect(store.find("how is redis used?").map((record) => record.id)).toContain(r.id);
    expect(store.find("?")).toEqual([]);
    await rename(a, `${a}-old`);
    await mkdir(a);
    expect(store.register("replacement", "Replacement", a).projectId).not.toBe(one.projectId);
  });
  it("recalls a Relay's own memories in every later session, and only that Relay's", () => {
    const first = store.register("relay:a:session:1", "Relay", null, "relay:a");
    const learned = publish(first.id, source(first.id));
    const second = store.register("relay:a:session:2", "Relay", null, "relay:a");
    const other = store.register("relay:b:session:3", "Assistant", null, "relay:b");
    expect(learned.scope).toBe("conversation");
    expect(store.eligible(second.id).map((r) => r.id)).toEqual([learned.id]);
    expect(store.lexical(second.id, "Redis")).toEqual([learned.id]);
    expect(store.visible(second.id, []).records.map((r) => r.id)).toEqual([learned.id]);
    expect(store.scoped(second.id, [], learned.id)?.record.id).toBe(learned.id);
    expect(store.eligible(other.id)).toEqual([]);
    expect(store.scoped(other.id, [], learned.id)).toBeUndefined();
    // A later session learning the same fact again does not store a second copy.
    const again = source(second.id);
    store.append(second.id, randomUUID(), [again], true);
    const range = store.range(second.id);
    store.publish(second.id, range.cursor, range.boundary, generation(again), "fixture");
    expect(store.browse({}).records.map((r) => r.id)).toEqual([learned.id]);
    // Undo in one session leaves what an earlier session learned.
    store.rewind("relay:a:session:2", 0);
    expect(store.eligible(second.id).map((r) => r.id)).toEqual([learned.id]);
  });
  it("gives memories stranded in earlier Relay sessions back to their Relay on upgrade", () => {
    const old = store.register(`relay:a:session:${randomUUID()}`, "Relay", null);
    const learned = publish(old.id, source(old.id));
    const chat = store.register(`project:x:session:${randomUUID()}`, "Chat", null);
    const local = publish(chat.id, source(chat.id, "Chat-only context."));
    store.close();
    const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
    const db = new sqlite.DatabaseSync(join(dir, "memory", "memory.sqlite"));
    try {
      db.exec(
        "DROP INDEX conversations_owner; ALTER TABLE conversations DROP COLUMN owner; PRAGMA user_version=2;",
      );
    } finally {
      db.close();
    }
    store = new MemoryStore(join(dir, "memory"));
    const next = store.register(`relay:a:session:${randomUUID()}`, "Relay", null, "relay:a");
    expect(store.eligible(next.id).map((r) => r.id)).toEqual([learned.id]);
    const sibling = store.register(`project:x:session:${randomUUID()}`, "Chat", null);
    expect(store.eligible(sibling.id)).toEqual([]);
    expect(store.eligible(chat.id).map((r) => r.id)).toEqual([local.id]);
  });
  it("keeps incomplete turns uncommitted and publishes checkpoints/cursors atomically", () => {
    const c = store.register("c", "Chat", null);
    const s = source(c.id);
    store.append(c.id, "old:1", [s], false);
    store.append(c.id, "new:1", [], true);
    expect(store.range(c.id).sources).toEqual([]);
    store.append(c.id, "old:1", [], true);
    const range = store.range(c.id);
    const invalid = generation(s);
    // A miscounted position alone is repaired, so the invalid case quotes text the source lacks.
    must(must(invalid.memories[0]).citations[0]).quote = "text the source does not hold";
    expect(() => store.publish(c.id, range.cursor, range.boundary, invalid, "fixture")).toThrow();
    expect(store.range(c.id).cursor).toBe(0);
    expect(store.checkpoint(c.id)).toBe("");
    store.publish(c.id, range.cursor, range.boundary, generation(s), "fixture");
    expect(() =>
      store.publish(c.id, range.cursor, range.boundary, generation(s), "fixture"),
    ).toThrow("changed");
    expect(store.range(c.id).sources).toEqual([]);
  });
  it("preserves contradictory evidence, links human corrections and protects pinned edits", () => {
    const c = store.register("c", "Chat", null);
    const first = publish(c.id, source(c.id, "Cache uses Redis.", "assistant"));
    const second = publish(c.id, source(c.id, "Cache uses SQLite.", "assistant"));
    expect(store.detail(first.id).record.state).toBe("disputed");
    expect(second.state).toBe("disputed");
    expect(second.evidence).toBe("agent-reported");
    const unresolved = publish(c.id, source(c.id, "Cache uses DynamoDB.", "assistant"));
    expect(unresolved.state).toBe("disputed");
    store.action({
      type: "resolve",
      id: first.id,
      revision: store.detail(first.id).record.revision,
    });
    const s = source(c.id, "Correction: cache uses Memcached.");
    const value = generation(s);
    must(value.memories[0]).correction = true;
    const third = publish(c.id, s, value);
    expect(third.state).toBe("disputed");
    expect(store.detail(first.id).record).toMatchObject({
      pinned: true,
      state: "active",
      evidence: "human-edited",
    });
    const other = store.register("other", "Other", null);
    const previous = publish(other.id, source(other.id));
    const correction = source(other.id, "Correction: use SQLite.");
    const result = generation(correction);
    must(result.memories[0]).correction = true;
    const corrected = publish(other.id, correction, result);
    expect(corrected.supersedes).toBe(previous.id);
    expect(store.detail(previous.id).record.state).toBe("superseded");
  });
  it("forgets immediately, invalidates checkpoints and suppresses recreation and sibling recall", () => {
    const c = store.register("c", "Chat", null);
    const s = source(c.id);
    const value = generation(s);
    value.memories.push({
      ...must(value.memories[0]),
      text: "Same evidence, other memory.",
      type: "history",
    });
    publish(c.id, s, value);
    const r = must(store.browse({ type: "semantic" }).records[0]);
    store.action({ type: "forget", id: r.id, revision: r.revision });
    expect(store.eligible(c.id)).toEqual([]);
    expect(store.lexical(c.id, "evidence")).toEqual([]);
    expect(store.checkpoint(c.id)).toBe("");
    expect(store.tail(c.id)).toEqual([]);
    expect(store.range(c.id).sources).toEqual([]);
    expect(() => store.detail(r.id)).toThrow();
    const pending = source(c.id, "A not-yet-extracted fact.");
    store.append(c.id, "next", [pending], true);
    store.action({ type: "forget-scope", projectId: null });
    expect(store.range(c.id).sources).toEqual([]);
  });
  it("forgetting one memory does not re-extract earlier turns that support surviving memories", () => {
    const c = store.register("c", "Chat", null);
    const kept = publish(c.id, source(c.id, "Use Redis for the cache."));
    store.action({
      type: "edit",
      id: kept.id,
      revision: kept.revision,
      text: "Use Redis 7 for the cache.",
      pinned: false,
    });
    const later = source(c.id, "Deploy on Fridays.");
    const forgotten = publish(c.id, later, {
      ...generation(later, "episodic"),
      memories: [{ ...must(generation(later, "episodic").memories[0]), subject: "deploy" }],
    });
    const cursor = store.range(c.id).cursor;
    store.action({ type: "forget", id: forgotten.id, revision: forgotten.revision });
    const after = store.range(c.id);
    expect(after.cursor).toBe(cursor);
    // The earlier turn is not offered for extraction again, so the edit cannot be disputed.
    expect(after.sources).toEqual([]);
    const survivor = store.detail(kept.id).record;
    expect(survivor.state).toBe("active");
    expect(survivor.text).toBe("Use Redis 7 for the cache.");
  });
  it("rejects blank edits and drops blank generated memories", () => {
    const c = store.register("c", "Chat", null);
    const s = source(c.id);
    const value = generation(s);
    value.memories.push({ ...must(value.memories[0]), subject: "blank", text: " \n\t " });
    const saved = publish(c.id, s, value);
    expect(store.browse({ conversationId: c.id }).records).toHaveLength(1);
    expect(() =>
      store.action({
        type: "edit",
        id: saved.id,
        revision: saved.revision,
        text: "   ",
        pinned: false,
      }),
    ).toThrow();
    expect(store.detail(saved.id).record.text).toBe(s.text);
  });
  it("scope forgetting preserves promoted globals and their shared evidence without regenerating local records", () => {
    const c = store.register("local", "Local", null);
    const s = source(c.id);
    const value = generation(s);
    value.memories.push({
      ...must(value.memories[0]),
      type: "history",
      text: "Local history using the same source.",
    });
    const shared = publish(c.id, s, value);
    store.action({ type: "promote", id: shared.id, revision: shared.revision });
    const unextracted = source(c.id, "An unextracted local fact.");
    store.append(c.id, "pending", [unextracted], true);
    store.action({ type: "forget-scope", projectId: null });
    expect(store.browse({}).records.map((r) => r.id)).toEqual([shared.id]);
    expect(store.detail(shared.id).incomplete).toBe(false);
    expect(store.eligible(c.id).map((r) => r.id)).toEqual([shared.id]);
    expect(store.lexical(c.id, "Local")).toEqual([shared.id]);
    expect(store.range(c.id).sources).toEqual([]);
    store.append(c.id, "future", [source(c.id, "A future local fact.")], true);
    expect(store.range(c.id).sources).toHaveLength(1);
    const future = store.range(c.id);
    store.publish(
      c.id,
      future.cursor,
      future.boundary,
      generation(must(future.sources[0]), "episodic"),
      "fixture",
    );
    const recent = must(store.browse({ type: "episodic" }).records[0]);
    store.action({ type: "forget", id: recent.id, revision: recent.revision });
    expect(store.range(c.id).sources).toEqual([]);
    expect(store.tail(c.id)).toEqual([]);
    expect(store.eligible(c.id).map((r) => r.id)).toEqual([shared.id]);
  });
  it("supports revisions, stable paging, vector rebuilds and authoritative Off mode", () => {
    const c = store.register("c", "Chat", null);
    for (let i = 0; i < 28; i++) {
      const s = source(c.id, `Cache event ${i}`);
      publish(c.id, s, generation(s, "episodic"));
    }
    const page = store.browse({});
    expect(page.records).toHaveLength(25);
    expect(store.browse({ cursor: must(page.next ?? undefined) }).records).toHaveLength(3);
    const lastPage = store.browse({ cursor: must(page.next ?? undefined) });
    const old = must(lastPage.records[2]);
    store.action({
      type: "edit",
      id: old.id,
      revision: old.revision,
      text: "Old record stays on its page.",
      pinned: false,
    });
    expect(store.browse({ cursor: must(page.next ?? undefined) }).records.map((r) => r.id)).toEqual(
      lastPage.records.map((r) => r.id),
    );
    const r = must(page.records[0]);
    store.action({ type: "edit", id: r.id, revision: 1, text: "A human edit.", pinned: true });
    expect(() =>
      store.action({ type: "edit", id: r.id, revision: 1, text: "Stale", pinned: false }),
    ).toThrow("changed");
    expect(store.detail(r.id).revisions).toHaveLength(2);
    store.markUsed([r.id]);
    expect(store.detail(r.id).record.lastUsedAt).not.toBeNull();
    store.setVectors(r.id, "fixture", [new Float32Array([1, 0])]);
    expect([...must(store.vectors(r.id, "fixture")[0])]).toEqual([1, 0]);
    expect(store.vectors(r.id, "other")).toEqual([]);
    store.reindex();
    expect(store.vectors(r.id, "fixture")).toEqual([]);
    store.configure({ ...DEFAULT_MEMORY_SETTINGS, enabled: false });
    store.append(c.id, "ignored", [source(c.id)], true);
    expect(store.range(c.id).sources).toEqual([]);
    expect(store.eligible(c.id)).toEqual([]);
    expect(store.lexical(c.id, "cache")).toEqual([]);
    expect(store.register("c", "Chat", null).id).toBe(c.id);
    expect(store.snapshot().count).toBe(28);
  });
  it("deletes expired unpinned records, preserves pinned shared evidence and suppresses recreation", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const c = store.register("retention", "Retention", null);
    const s = source(c.id);
    const value = generation(s);
    value.memories.push({ ...must(value.memories[0]), type: "history", text: "Pinned history" });
    publish(c.id, s, value);
    const pinned = must(store.browse({ type: "history" }).records[0]);
    const expired = must(store.browse({ type: "semantic" }).records[0]);
    store.action({ type: "edit", id: pinned.id, revision: 1, text: pinned.text, pinned: true });
    store.setVectors(expired.id, "test", [new Float32Array([1, 0])]);
    store.configure({ ...DEFAULT_MEMORY_SETTINGS, retentionDays: 30 });
    vi.setSystemTime(new Date(Date.parse(at) + 30 * 86400000 - 1));
    expect(store.expireBatch()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(store.eligible(c.id).map((r) => r.id)).toEqual([pinned.id]);
    expect(store.expireBatch()).toBe(1);
    expect(() => store.detail(expired.id)).toThrow("unavailable");
    expect(store.vectors(expired.id, "test")).toEqual([]);
    expect(store.detail(pinned.id).incomplete).toBe(false);
    expect(store.detail(pinned.id).sources).toHaveLength(1);
    expect(store.lexical(c.id, "history")).toEqual([pinned.id]);
    expect(store.checkpoint(c.id)).toBe("");
    expect(store.range(c.id).sources).toEqual([]);
    expect(store.expireBatch()).toBe(0);
  });
  it("bounds retention batches and revalidates preview tokens after edits or restart", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const c = store.register("batch", "Batch", null);
    for (let i = 0; i < 70; i++) {
      const s = source(c.id, `Unique event ${i}`);
      const value = generation(s, "episodic");
      must(value.memories[0]).subject = `event-${i}`;
      publish(c.id, s, value);
    }
    vi.setSystemTime(new Date(Date.parse(at) + 91 * 86400000));
    const preview = store.previewRetention(30);
    expect(preview.count).toBe(70);
    const r = must(store.browse({}).records[0]);
    store.action({ type: "edit", id: r.id, revision: r.revision, text: r.text, pinned: true });
    expect(() =>
      store.configure({ ...DEFAULT_MEMORY_SETTINGS, retentionDays: 30 }, preview.token),
    ).toThrow("changed");
    expect(store.settings().retentionDays).toBe(0);
    const next = store.previewRetention(30);
    expect(next.count).toBe(69);
    store.configure({ ...DEFAULT_MEMORY_SETTINGS, retentionDays: 30 }, next.token);
    expect(store.expireBatch()).toBe(64);
    expect(store.expireBatch()).toBe(5);
    expect(store.expireBatch()).toBe(0);
    expect(store.browse({}).records.map((record) => record.id)).toEqual([r.id]);
    const old = store.previewRetention(30);
    store.close();
    store = new MemoryStore(join(dir, "memory"));
    expect(() =>
      store.configure({ ...DEFAULT_MEMORY_SETTINGS, retentionDays: 30 }, old.token),
    ).toThrow("changed");
  });
  it("discards learning-only evidence when Off while preserving saved records and citations", () => {
    const c = store.register("toggle", "Toggle", null);
    const saved = publish(c.id, source(c.id));
    store.append(c.id, "pending", [source(c.id, "An unprocessed fact")], true);
    const range = store.range(c.id);
    store.configure({ ...DEFAULT_MEMORY_SETTINGS, enabled: false });
    store.configure(DEFAULT_MEMORY_SETTINGS);
    expect(store.range(c.id).sources).toEqual([]);
    expect(store.detail(saved.id).incomplete).toBe(false);
    expect(() =>
      store.publish(
        c.id,
        range.cursor,
        range.boundary,
        generation(must(range.sources[0])),
        "fixture",
      ),
    ).toThrow("changed");
  });
  it("stores an explicit agent memory as its own evidence, outside automatic extraction", () => {
    const c = store.register("project:explicit", "Chat", dir);
    const stored = must(store.remember(c.id, candidate("Deploys run from main."), "fixture"));
    expect(stored).toMatchObject({
      evidence: "agent-reported",
      pinned: false,
      scope: "project",
      state: "active",
    });
    // The synthetic source carries the claim, and never reaches the learning extractor.
    expect(store.range(c.id).sources).toEqual([]);
    expect(store.tail(c.id)).toEqual([]);
    expect(store.detail(stored.id).sources.map((s) => s.text)).toEqual(["Deploys run from main."]);
    expect(store.detail(stored.id).incomplete).toBe(false);
    expect(store.eligible(c.id).map((r) => r.text)).toEqual(["Deploys run from main."]);
  });
  it("dedupes an identical explicit memory and leaves no orphan evidence behind", () => {
    const c = store.register("project:explicit", "Chat", dir);
    const first = must(store.remember(c.id, candidate("Deploys run from main."), "fixture"));
    expect(countRows("sources")).toBe(1);
    expect(store.remember(c.id, candidate("Deploys run from main."), "fixture")).toBeUndefined();
    expect(store.browse({ conversationId: c.id }).records.map((r) => r.id)).toEqual([first.id]);
    expect(countRows("sources")).toBe(1);
    expect(countRows("suppressed_capture")).toBe(1);
  });
  it("disputes an explicit memory that contradicts what is already known", () => {
    const c = store.register("project:explicit", "Chat", dir);
    const known = publish(c.id, source(c.id));
    const stored = must(store.remember(c.id, candidate("Use SQLite for the cache.", "cache"), "x"));
    expect(stored.state).toBe("disputed");
    expect(store.detail(known.id).record.state).toBe("disputed");
  });
  it("refuses an explicit memory while Memory is Off", () => {
    const c = store.register("project:explicit", "Chat", dir);
    store.configure({ ...DEFAULT_MEMORY_SETTINGS, enabled: false });
    expect(() => store.remember(c.id, candidate("Deploys run from main."), "fixture")).toThrow(
      "Memory is off",
    );
  });
  it("records an agent edit as agent-reported and lets it neither pin nor unpin", () => {
    const c = store.register("project:explicit", "Chat", dir);
    const record = publish(c.id, source(c.id));
    store.action({
      type: "edit",
      id: record.id,
      revision: record.revision,
      text: "Agent correction",
      pinned: true,
      actor: "agent",
    });
    const edited = store.detail(record.id).record;
    expect(edited).toMatchObject({
      text: "Agent correction",
      evidence: "agent-reported",
      pinned: false,
    });
    // A person pins it, and an agent edit cannot lift the pin.
    store.action({
      type: "edit",
      id: record.id,
      revision: edited.revision,
      text: "Human wording",
      pinned: true,
    });
    const pinned = store.detail(record.id).record;
    expect(pinned).toMatchObject({ pinned: true, evidence: "human-edited" });
    store.action({
      type: "edit",
      id: record.id,
      revision: pinned.revision,
      text: "Agent wording",
      pinned: false,
      actor: "agent",
    });
    expect(store.detail(record.id).record).toMatchObject({
      pinned: true,
      evidence: "agent-reported",
      text: "Agent wording",
    });
  });
  it("lets only a person forget a pinned memory", () => {
    const c = store.register("project:explicit", "Chat", dir);
    const record = publish(c.id, source(c.id));
    store.action({
      type: "edit",
      id: record.id,
      revision: record.revision,
      text: record.text,
      pinned: true,
    });
    const pinned = store.detail(record.id).record;
    expect(() =>
      store.action({ type: "forget", id: record.id, revision: pinned.revision, actor: "agent" }),
    ).toThrow("Pinned memories can only be forgotten by a person.");
    // Nothing was suppressed, deleted, or stripped of its continuity checkpoint.
    expect(store.detail(record.id).record).toEqual(pinned);
    expect(store.detail(record.id).sources).toHaveLength(1);
    expect(store.checkpoint(c.id)).not.toBe("");
    // The person's own forget still works, so the Memories page is unaffected.
    store.action({ type: "forget", id: record.id, revision: pinned.revision });
    expect(() => store.detail(record.id)).toThrow("forgotten");
  });
  it("forgets an unpinned memory on an agent's behalf", () => {
    const c = store.register("project:explicit", "Chat", dir);
    const stored = must(store.remember(c.id, candidate("Deploys run from main."), "fixture"));
    store.action({ type: "forget", id: stored.id, revision: stored.revision, actor: "agent" });
    expect(() => store.detail(stored.id)).toThrow("forgotten");
    expect(countRows("sources")).toBe(0);
  });
  it("shows an agent its own conversation, its project and global records only", () => {
    const mine = store.register("project:mine", "Mine", dir);
    const theirs = store.register("project:theirs", "Theirs", null);
    const ours = must(store.remember(mine.id, candidate("Deploys run from main."), "fixture"));
    const hidden = must(store.remember(theirs.id, candidate("Their note.", "notes"), "fixture"));
    expect(store.visible(mine.id, [], {}).records.map((r) => r.id)).toEqual([ours.id]);
    expect(store.visible(mine.id, [], { type: "lesson" }).records).toEqual([]);
    expect(store.visible(mine.id, [], { state: "disputed" }).records).toEqual([]);
    expect(store.scoped(mine.id, [], ours.id)?.record.id).toBe(ours.id);
    expect(store.scoped(mine.id, [], hidden.id)).toBeUndefined();
    // Promotion is what brings another conversation's record into scope.
    store.action({ type: "promote", id: hidden.id, revision: hidden.revision });
    expect(store.scoped(mine.id, [], hidden.id)?.record.scope).toBe("global");
    // A cursor pages past what the agent has already seen.
    const page = store.visible(mine.id, [], { cursor: hidden.id });
    expect(page.records.map((r) => r.id)).toEqual([ours.id]);
    expect(page.next).toBeNull();
    expect(
      store
        .visible(mine.id, [], {})
        .records.map((r) => r.id)
        .sort(),
    ).toEqual([ours.id, hidden.id].sort());
  });
  it("rejects linked and unsafe storage instead of resetting it", async () => {
    const linked = join(dir, "linked");
    await mkdir(linked, { mode: 0o700 });
    await symlink(join(dir, "memory", "memory.sqlite"), join(linked, "memory.sqlite"));
    expect(() => new MemoryStore(linked)).toThrow();
    await setMode(join(dir, "memory", "memory.sqlite"), 0o644);
    expect(() => new MemoryStore(join(dir, "memory"))).toThrow("permissions");
    await setMode(join(dir, "memory", "memory.sqlite"), 0o600);
  });
});

describe.skipIf(!sqliteFtsAvailable())("a deleted chat's memories", () => {
  it("go when only that chat kept them; project, shared and other chats' memories stay", () => {
    const gone = join(dir, "chats", "gone");
    const texts = () =>
      store
        .browse({})
        .records.map((record) => record.text)
        .sort();
    // Two branches of the deleted chat keep memories of their own.
    const own = store.register(`${gone}:branch:0`, "Chat", null);
    publish(own.id, source(own.id, "Use Redis for the cache."));
    const rewound = store.register(`${gone}:branch:1`, "Chat", null);
    publish(rewound.id, source(rewound.id, "Cache keys expire hourly."));
    // The same chat also learned something for its project, and one memory was shared.
    const project = store.register(`${gone}:branch:2`, "Chat", dir);
    publish(project.id, source(project.id, "The project deploys on Fridays."));
    const shared = store.register(`${gone}:branch:3`, "Chat", null);
    const promoted = publish(shared.id, source(shared.id, "Prefer small pull requests."));
    store.action({ type: "promote", id: promoted.id, revision: promoted.revision });
    // Another chat, even one whose folder name starts the same, keeps its own.
    const other = store.register(`${gone}-2:branch:0`, "Chat", null);
    publish(other.id, source(other.id, "The other chat uses Postgres."));
    expect(texts()).toHaveLength(5);

    expect(store.forgetChat(gone)).toBe(2);
    expect(texts()).toEqual([
      "Prefer small pull requests.",
      "The other chat uses Postgres.",
      "The project deploys on Fridays.",
    ]);
    // The sources only the gone memories cited go; those the remaining ones cite stay.
    expect(countRows("sources")).toBe(3);
    expect(store.forgetChat(gone)).toBe(0);
  });
});
