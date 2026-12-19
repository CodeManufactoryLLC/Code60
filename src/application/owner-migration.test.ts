import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { agentActor, type OwnerAddress, type WorkflowOrigin } from "../bridge/index.js";
import {
  deriveOwner,
  needsDirectory,
  type OwnerDirectory,
  ownerDirectory,
  runOwnerResolver,
} from "./owner-migration.js";
import { migratePlugins, PLUGIN_MIGRATIONS, specStore, sqliteStore } from "./plugins/index.js";

const specId = randomUUID();
const application = new Map<string, OwnerAddress>([
  ["relay-run", "relay"],
  ["relay-conversation", "relay"],
  ["helper-run", "assistant:helper"],
  ["helper-conversation", "assistant:helper"],
]);
// Project chats as the loaded projects hold them: a live one, a saved one and a Work Owner.
const sessions = [
  { chat: { runs: () => [{ id: "chat-7" }] }, chatDirectory: "/chats/folder-7" },
  { saved: { runId: "chat-8", directoryId: "folder-8" } },
  { chat: { runs: () => [{ id: "work-owner-run" }] }, spec: { id: specId } },
  // A Work Owner before it created its spec is still its chat; a chat never run has no id.
  { saved: { runId: "new-owner-run" }, spec: {} },
  { saved: { runId: null } },
];
const known = ownerDirectory(application, [{ state: { conversations: { sessions } } }]);
if (!known) throw new Error("The directory should be ready");
const empty: OwnerDirectory = { conversations: new Map() };
const chat = (chatId: string): WorkflowOrigin => ({ kind: "chat", chatId, projectId: "p1" });
const workflow = (origin: WorkflowOrigin | undefined) => ({ kind: "workflow" as const, origin });

describe("deriveOwner for records saved before owners (REQ-2.1, REQ-2.2)", () => {
  it("gives a spec its own Work Owner", () => {
    expect(deriveOwner({ kind: "spec", specId }, empty)).toBe(`spec:${specId}`);
  });

  it("gives a Factory build the spec it builds", () => {
    const origin: WorkflowOrigin = { kind: "factory", taskId: "t1", specId, specRevision: 2 };
    expect(deriveOwner(workflow(origin), empty)).toBe(`spec:${specId}`);
    expect(needsDirectory(workflow(origin))).toBe(false);
  });

  it("gives a chat-started workflow the conversation that started it", () => {
    expect(deriveOwner(workflow(chat("relay-run")), known)).toBe("relay");
    expect(deriveOwner(workflow(chat("helper-run")), known)).toBe("assistant:helper");
    expect(deriveOwner(workflow(chat("work-owner-run")), known)).toBe(`spec:${specId}`);
    expect(deriveOwner(workflow(chat("chat-7")), known)).toBe("chat:chat-7");
    expect(deriveOwner(workflow(chat("chat-8")), known)).toBe("chat:chat-8");
    expect(deriveOwner(workflow(chat("new-owner-run")), known)).toBe("chat:new-owner-run");
    expect(needsDirectory(workflow(chat("chat-7")))).toBe(true);
  });

  it("does not guess at a chat no conversation is known by now", () => {
    // It may be Relay's or an assistant's earlier run; it stays with the person for now.
    expect(deriveOwner(workflow(chat("old-run")), known)).toBeUndefined();
  });

  it("is not ready until Relay's conversation is open", () => {
    expect(ownerDirectory(undefined, [{ state: { conversations: { sessions } } }])).toBeUndefined();
  });

  it("leaves a scheduled or unmarked workflow to the person", () => {
    const scheduled: WorkflowOrigin = {
      kind: "scheduled",
      automationId: "a1",
      automationName: "Nightly",
      executionId: "e1",
      scheduledFor: null,
    };
    expect(deriveOwner(workflow(scheduled), known)).toBeUndefined();
    expect(deriveOwner(workflow(undefined), known)).toBeUndefined();
  });

  it("gives a worker the conversation that dispatched it", () => {
    const relayWorker = {
      kind: "worker" as const,
      owner: "relay" as const,
      firstPromptSender: { from: agentActor("relay", "relay-conversation") },
    };
    expect(deriveOwner(relayWorker, empty)).toBe("relay");
    expect(needsDirectory(relayWorker)).toBe(false);
    const assistantWorker = {
      kind: "worker" as const,
      owner: "relay" as const,
      firstPromptSender: { from: agentActor("assistant", "helper-conversation") },
    };
    expect(needsDirectory(assistantWorker)).toBe(true);
    expect(deriveOwner(assistantWorker, known)).toBe("assistant:helper");
  });

  it("gives a project chat's worker that chat, named by its folder", () => {
    const worker = (id: string) => ({
      kind: "worker" as const,
      firstPromptSender: { from: agentActor("chat", id) },
    });
    expect(needsDirectory(worker("folder-7"))).toBe(true);
    expect(deriveOwner(worker("folder-7"), known)).toBe("chat:chat-7");
    expect(deriveOwner(worker("folder-8"), known)).toBe("chat:chat-8");
    expect(deriveOwner(worker("gone-folder"), known)).toBeUndefined();
    // A chat's worker never takes Relay's or an assistant's address.
    expect(deriveOwner(worker("relay-run"), known)).toBeUndefined();
  });

  it("resolves older worker runs only once the directory is known", () => {
    const record = { firstPromptSender: { from: agentActor("chat", "folder-7") } };
    expect(runOwnerResolver(() => undefined)(record)).toBeUndefined();
    expect(runOwnerResolver(() => known)(record)).toBe("chat:chat-7");
  });

  it("leaves a worker with nothing to go on to the person", () => {
    const unknownAssistant = {
      kind: "worker" as const,
      owner: "relay" as const,
      firstPromptSender: { from: agentActor("assistant", "gone-conversation") },
    };
    expect(deriveOwner(unknownAssistant, known)).toBeUndefined();
    expect(deriveOwner({ kind: "worker", owner: "relay" }, known)).toBeUndefined();
    expect(deriveOwner({ kind: "worker" }, known)).toBeUndefined();
  });

  it("never derives an address that is not one", () => {
    expect(deriveOwner(workflow(chat("x".repeat(200))), empty)).toBeUndefined();
  });
});

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
function memoryStore() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, PLUGIN_MIGRATIONS);
  return store;
}
const at = "2026-12-18T00:00:00.000Z";
const steps = {
  intent: { status: "draft" },
  requirements: { status: "empty" },
  design: { status: "empty" },
  plan: { status: "empty" },
};

describe("specs saved before owners", () => {
  it("reads an older spec with its owner, writes it with the next save and refuses a change", () => {
    const store = memoryStore();
    const id = randomUUID();
    // The content as it was saved before owners existed (REQ-2.3).
    const content = { intent: "Old", requirements: [], design: null, plan: null, steps };
    store.run(
      "INSERT INTO code60_specs (id, project_path, title, content, revision, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      "/repo",
      "Old spec",
      JSON.stringify(content),
      1,
      at,
      at,
    );
    const specs = specStore(store);
    const read = specs.get("/repo", id);
    expect(read.owner).toBe(`spec:${id}`);
    const savedOwner = () =>
      store.get(
        "SELECT json_extract(content, '$.owner') AS owner FROM code60_specs WHERE id = ?",
        id,
      )?.owner;
    expect(savedOwner()).toBeNull();
    specs.save("/repo", { ...read, revision: 2 });
    expect(savedOwner()).toBe(`spec:${id}`);
    expect(() => specs.save("/repo", { ...read, owner: "relay", revision: 3 })).toThrow(
      "A spec's owner cannot change.",
    );
    expect(specs.get("/repo", id)).toMatchObject({ owner: `spec:${id}`, revision: 2 });
  });

  it("saves a new spec as its own Work Owner's and refuses any other owner", () => {
    const specs = specStore(memoryStore());
    const base = {
      title: "New",
      intent: "New",
      requirements: [],
      design: null,
      plan: null,
      steps: steps as never,
      context: [],
      revision: 1,
      createdAt: at,
      updatedAt: at,
    };
    const id = randomUUID();
    specs.create("/repo", { ...base, id });
    expect(specs.get("/repo", id).owner).toBe(`spec:${id}`);
    expect(() => specs.create("/repo", { ...base, id: randomUUID(), owner: "relay" })).toThrow(
      "A spec is owned by its own Work Owner.",
    );
  });
});
