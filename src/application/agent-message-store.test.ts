import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AgentMessageStore,
  agentMessageStore,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
} from "./plugins/index.js";
import { openProjectDatabase } from "./projects.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

/** An in-memory database with every plugin's tables. */
function memoryMessages() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, PLUGIN_MIGRATIONS);
  return agentMessageStore(store);
}

const RELAY = "relay";
const OWNER = "workstream:stream-1";
const AT = 1_800_000_000_000;

type NewAgentMessage = Parameters<AgentMessageStore["insert"]>[0];
const message = (id: string, overrides: Partial<NewAgentMessage> = {}): NewAgentMessage => ({
  id,
  project: "/repo",
  from: RELAY,
  to: OWNER,
  kind: "request",
  text: `Text of ${id}`,
  createdAt: AT,
  ...overrides,
});

describe("agentMessageStore", () => {
  it("registers its table with the plugin migrations", () => {
    expect(PLUGIN_MIGRATIONS.map((migrations) => migrations.plugin)).toContain("agent-messages");
  });

  it("inserts a record as open and undelivered and reads it back", () => {
    const messages = memoryMessages();
    const inserted = messages.insert(message("m1"));
    expect(inserted).toEqual({
      id: "m1",
      project: "/repo",
      from: RELAY,
      to: OWNER,
      kind: "request",
      text: "Text of m1",
      state: "open",
      createdAt: AT,
    });
    expect(messages.get("m1")).toEqual(inserted);
    expect(messages.get("missing")).toBeUndefined();
    expect(() => messages.insert(message("m1"))).toThrow();
  });

  it("keeps a delivered request open until its one reply is accepted", () => {
    const messages = memoryMessages();
    messages.insert(message("m1", { kind: "question" }));
    expect(messages.markDelivered("m1", AT + 1)).toBe(true);
    expect(messages.markDelivered("m1", AT + 2)).toBe(false);
    expect(messages.get("m1")).toMatchObject({ state: "open", deliveredAt: AT + 1 });

    const reply = messages.insert(
      message("r1", { from: OWNER, to: RELAY, kind: "notice", repliesTo: "m1", createdAt: AT + 3 }),
    );
    expect(reply).toMatchObject({ state: "open", repliesTo: "m1" });
    expect(messages.get("r1")).toEqual(reply);
    expect(messages.markAnswered("m1", "r1", AT + 3)).toBe(true);
    expect(messages.get("m1")).toMatchObject({
      state: "answered",
      answeredBy: "r1",
      answeredAt: AT + 3,
      deliveredAt: AT + 1,
    });

    // A second reply is refused and changes nothing.
    expect(messages.markAnswered("m1", "r2", AT + 9)).toBe(false);
    expect(messages.get("m1")).toMatchObject({ answeredBy: "r1", answeredAt: AT + 3 });
    expect(messages.markAnswered("missing", "r1", AT)).toBe(false);
    expect(messages.markDelivered("missing", AT)).toBe(false);
  });

  it("closes a notice on delivery and still accepts one reply to it", () => {
    const messages = memoryMessages();
    messages.insert(message("n1", { kind: "notice" }));
    expect(messages.get("n1")?.state).toBe("open");
    expect(messages.markDelivered("n1", AT + 1)).toBe(true);
    expect(messages.get("n1")).toMatchObject({ state: "closed", deliveredAt: AT + 1 });

    expect(messages.markAnswered("n1", "r1", AT + 2)).toBe(true);
    expect(messages.get("n1")).toMatchObject({
      state: "answered",
      answeredBy: "r1",
      answeredAt: AT + 2,
    });
    expect(messages.markAnswered("n1", "r2", AT + 3)).toBe(false);
  });

  it("closes a reply on delivery and leaves an answered record answered", () => {
    const messages = memoryMessages();
    messages.insert(message("m1"));
    messages.insert(message("r1", { from: OWNER, to: RELAY, repliesTo: "m1" }));
    // Answered before its own delivery was recorded: delivery must not reopen or close it.
    messages.markAnswered("m1", "r1", AT + 1);
    messages.markDelivered("m1", AT + 2);
    expect(messages.get("m1")).toMatchObject({ state: "answered", deliveredAt: AT + 2 });
    messages.markDelivered("r1", AT + 3);
    expect(messages.get("r1")).toMatchObject({ state: "closed", deliveredAt: AT + 3 });
  });

  it("lists the open requests and questions an address sent or received, oldest first", () => {
    const messages = memoryMessages();
    messages.insert(message("later", { createdAt: AT + 5 }));
    messages.insert(message("first", { kind: "question" }));
    messages.insert(message("tie", { createdAt: AT + 5 }));
    messages.insert(message("back", { from: OWNER, to: RELAY, createdAt: AT + 6 }));
    messages.insert(message("other-stream", { to: "workstream:stream-2" }));
    messages.insert(message("other-project", { project: "/other", createdAt: AT + 7 }));
    messages.insert(message("notice", { kind: "notice" }));
    messages.insert(message("answered"));
    messages.insert(message("reply", { from: OWNER, to: RELAY, repliesTo: "answered" }));
    messages.markAnswered("answered", "reply", AT + 8);

    messages.insert(message("old-spec", { to: "spec:spec-1" }));

    const ids = (address: string) => messages.openFor(address).map((record) => record.id);
    expect(ids(OWNER)).toEqual(["first", "later", "tie", "back", "other-project"]);
    // A spec's chat of an earlier Code60 can answer nothing, so its messages count for no one.
    expect(ids(RELAY)).toEqual(["first", "other-stream", "later", "tie", "back", "other-project"]);
    expect(ids("spec:spec-1")).toEqual([]);
    expect(ids("workstream:stream-2")).toEqual(["other-stream"]);
    expect(ids("workstream:none")).toEqual([]);
  });

  it("lists every record no receiver has taken, in any project, oldest first", () => {
    const messages = memoryMessages();
    messages.insert(message("b", { createdAt: AT + 2 }));
    messages.insert(message("a", { kind: "notice", project: "/other" }));
    messages.insert(message("c", { from: OWNER, to: RELAY, repliesTo: "b", createdAt: AT + 3 }));
    messages.insert(message("taken"));
    messages.markDelivered("taken", AT + 1);
    // An answer does not stand in for delivery.
    messages.markAnswered("b", "c", AT + 3);

    expect(messages.undelivered().map((record) => record.id)).toEqual(["a", "b", "c"]);
    messages.markDelivered("a", AT + 4);
    expect(messages.undelivered()).toEqual([messages.get("b"), messages.get("c")]);
  });
});

describe("agentMessageStore across a restart", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "code60-agent-messages-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("keeps records, their state and undelivered messages in a reopened database", () => {
    const path = join(root, "messages.sqlite");
    const db = openProjectDatabase(path, true);
    const before = agentMessageStore(db.pluginStore());
    before.insert(message("asked"));
    before.markDelivered("asked", AT + 1);
    before.insert(message("done", { kind: "question" }));
    before.insert(message("done-reply", { from: OWNER, to: RELAY, repliesTo: "done" }));
    before.markDelivered("done", AT + 1);
    before.markAnswered("done", "done-reply", AT + 2);
    before.insert(message("noted", { kind: "notice" }));
    before.markDelivered("noted", AT + 1);
    before.insert(message("queued", { createdAt: AT + 3 }));
    const saved = ["asked", "done", "done-reply", "noted", "queued"].map((id) => before.get(id));
    db.close();

    const reopened = openProjectDatabase(path, false);
    try {
      const after = agentMessageStore(reopened.pluginStore());
      expect(saved.map((record) => after.get(record?.id ?? ""))).toEqual(saved);
      expect(after.get("done")).toMatchObject({ state: "answered", answeredBy: "done-reply" });
      expect(after.get("noted")?.state).toBe("closed");
      expect(after.undelivered().map((record) => record.id)).toEqual(["done-reply", "queued"]);
      expect(after.openFor(OWNER).map((record) => record.id)).toEqual(["asked", "queued"]);

      // A reply after the restart still closes its request, once.
      after.insert(message("late", { from: OWNER, to: RELAY, repliesTo: "asked" }));
      expect(after.markAnswered("asked", "late", AT + 9)).toBe(true);
      expect(after.markAnswered("asked", "later", AT + 10)).toBe(false);
      expect(after.get("asked")).toMatchObject({
        state: "answered",
        answeredBy: "late",
        answeredAt: AT + 9,
      });
      expect(after.openFor(OWNER).map((record) => record.id)).toEqual(["queued"]);
    } finally {
      reopened.close();
    }
  });
});
