import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Spec } from "../../../bridge/index.js";
import { migratePlugins, PLUGIN_MIGRATIONS, sqliteStore } from "../index.js";
import { specStore } from "./store.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

function memoryStore() {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, PLUGIN_MIGRATIONS);
  return store;
}

const at = "2026-12-13T00:00:00.000Z";
const spec = (): Spec => ({
  id: randomUUID(),
  title: "Inbox",
  intent: "Show waiting runs.",
  requirements: [],
  design: null,
  plan: null,
  steps: {
    intent: { status: "draft" },
    requirements: { status: "empty" },
    design: { status: "empty" },
    plan: { status: "empty" },
  },
  context: [
    {
      id: randomUUID(),
      kind: "note",
      title: "Why",
      text: "Runs wait.",
      addedAt: at,
      updatedAt: at,
    },
    { id: randomUUID(), kind: "file", path: "src/a.ts", text: "a", copiedAt: at, addedAt: at },
    { id: randomUUID(), kind: "link", url: "https://example.com", label: "Docs", addedAt: at },
  ],
  revision: 1,
  createdAt: at,
  updatedAt: at,
});

describe("spec store context", () => {
  it("saves context with the spec and reads it back", () => {
    const specs = specStore(memoryStore());
    const saved = spec();
    specs.create("/repo", saved);
    expect(specs.get("/repo", saved.id).context).toEqual(saved.context);
    const next = { ...saved, context: saved.context.slice(1), revision: 2 };
    specs.save("/repo", next);
    expect(specs.get("/repo", saved.id).context).toEqual(next.context);
    expect(specs.list("/repo")).toEqual([expect.objectContaining({ contextItems: 2 })]);
  });

  it("reads a row saved before context existed as having none", () => {
    const store = memoryStore();
    const old = spec();
    const { context: _context, ...content } = old;
    store.run(
      "INSERT INTO code60_specs (id, project_path, title, content, revision, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
      old.id,
      "/repo",
      old.title,
      JSON.stringify({
        intent: content.intent,
        requirements: content.requirements,
        design: content.design,
        plan: content.plan,
        steps: content.steps,
      }),
      1,
      at,
      at,
    );
    expect(specStore(store).get("/repo", old.id).context).toEqual([]);
    expect(specStore(store).list("/repo")[0]?.contextItems).toBe(0);
  });

  it("leaves no context behind when the spec is deleted", () => {
    const store = memoryStore();
    const specs = specStore(store);
    const saved = spec();
    specs.create("/repo", saved);
    expect(specs.delete("/repo", saved.id)).toBe(true);
    expect(() => specs.get("/repo", saved.id)).toThrow("no longer exists");
    expect(store.all("SELECT content FROM code60_specs")).toEqual([]);
  });
});
