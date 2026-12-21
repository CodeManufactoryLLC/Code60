import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FACTORY_GATE_ASKS, FACTORY_LINE_DEFAULTS } from "../../../bridge/index.js";
import { PLUGIN_MIGRATIONS } from "../index.js";
import { newSpec, specStore } from "../specs/store.js";
import { migratePlugins, type PluginStore, sqliteStore } from "../store.js";
import { factoryLineStore, heldAsks, type LineAsk } from "./line.js";
import { FACTORY_MIGRATIONS, factoryStore } from "./store.js";

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const AT = "2026-12-17T00:00:00.000Z";

/** A database whose plugin tables are as `migrations` leave them. */
function database(migrations = PLUGIN_MIGRATIONS): PluginStore {
  const db = new (sqlite().DatabaseSync)(":memory:");
  db.exec("CREATE TABLE code60_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const store = sqliteStore(db);
  migratePlugins(store, migrations);
  return store;
}

const ask = (fields: Partial<LineAsk> = {}): LineAsk => ({
  project: "/repo",
  specId: randomUUID(),
  revision: 1,
  step: "requirements",
  stage: "ready",
  at: AT,
  ...fields,
});

const factoryFormat = (store: PluginStore) =>
  store.get("SELECT value FROM code60_meta WHERE key = 'plugin:factory:schema'")?.value;

describe("Factory settings migration", () => {
  it("keeps the old review settings and adds the original verification behavior", () => {
    const store = database([
      { ...FACTORY_MIGRATIONS, scripts: FACTORY_MIGRATIONS.scripts.slice(0, 6) },
    ]);
    store.run(
      "INSERT INTO code60_factory(project_path,enabled,revision,updated_at,settings) VALUES(?,1,2,?,?)",
      "/repo",
      AT,
      JSON.stringify({ maxReviews: 4, reviewNotes: "Check types" }),
    );
    migratePlugins(store, [FACTORY_MIGRATIONS]);
    expect(factoryStore(store).state("/repo")).toMatchObject({
      enabled: true,
      revision: 2,
      settings: {
        maxReviews: 4,
        reviewNotes: "Check types",
        verification: {
          skipIndependentVerification: false,
          newVerifierPerRound: true,
          monotonicScope: false,
          enforceMaxRounds: false,
          untilResolved: false,
          maxRounds: 3,
          level: "high",
        },
      },
    });
    expect(factoryFormat(store)).toBe("7");
  });
  it.each([1, 2, 3, 4, 5, 6])(
    "keeps existing items from format %i and protects new model settings",
    (version) => {
      const legacy = [
        {
          ...FACTORY_MIGRATIONS,
          scripts: FACTORY_MIGRATIONS.scripts.slice(0, version),
          columns: [],
        },
      ];
      const store = database(legacy);
      const taskId = randomUUID();
      const specId = randomUUID();
      store.run(
        "INSERT INTO code60_factory_items (project_path, task_id, spec_id, approved_revision, updated_at) VALUES (?, ?, ?, ?, ?)",
        "/repo",
        taskId,
        specId,
        2,
        AT,
      );
      migratePlugins(store, [FACTORY_MIGRATIONS]);
      const factory = factoryStore(store);
      const old = { taskId, specId, approvedRevision: 2 };
      expect(factory.itemOfTask("/repo", taskId)).toEqual(old);
      factory.saveItem(
        "/repo",
        {
          ...old,
          provider: "codex",
          modelSettings: [{ configId: "model", category: "model", value: "two" }],
        },
        AT,
      );
      expect(factory.itemOfSpec("/repo", specId)?.modelSettings).toEqual([
        { configId: "model", category: "model", value: "two" },
      ]);
      expect(() => migratePlugins(store, legacy)).toThrow(/newer version/);
    },
  );
});

describe("the line's record of gate requests", () => {
  it("adds its column to a database an older Code60 wrote, keeping its gates and format", () => {
    // Before the column: the Factory's tables as the previous release left them.
    const older = PLUGIN_MIGRATIONS.map((plugin) =>
      plugin === FACTORY_MIGRATIONS ? { ...plugin, columns: [] } : plugin,
    );
    const store = database(older);
    const settings = {
      ...FACTORY_LINE_DEFAULTS,
      ready: { ...FACTORY_LINE_DEFAULTS.ready, control: "system" as const },
    };
    // Written as that release wrote it, without the column.
    store.run(
      "INSERT INTO code60_factory_line (id, settings, revision, pulled_at, updated_at) " +
        "VALUES (1, ?, 1, NULL, ?)",
      JSON.stringify(settings),
      AT,
    );
    const format = factoryFormat(store);
    migratePlugins(store, PLUGIN_MIGRATIONS);
    expect(factoryFormat(store)).toBe(format);
    expect(factoryLineStore(store).read()).toMatchObject({ settings, revision: 1, asked: [] });
    // An older Code60 still opens it: the column never raised the format (VER-4.1.3).
    expect(() => migratePlugins(store, older)).not.toThrow();
  });

  it("records a request on a line nobody saved without saving its gates, and keeps it", () => {
    const store = database();
    const line = factoryLineStore(store);
    const first = ask();
    line.asked(first, () => true);
    expect(line.read()).toMatchObject({
      revision: 0,
      settings: FACTORY_LINE_DEFAULTS,
      asked: [first],
    });
    // A person's save and a gate's pull leave the record alone.
    line.pulled("ready", AT);
    line.save(FACTORY_LINE_DEFAULTS, 0, AT);
    expect(line.read().asked).toEqual([first]);
  });

  it("keeps one record per spec, drops those `keep` refuses, and holds at most its limit", () => {
    const store = database();
    const line = factoryLineStore(store);
    const kept = ask();
    const dropped = ask();
    line.asked(kept, () => true);
    line.asked(dropped, () => true);
    const again = { ...kept, revision: 2, step: "design" as const, stage: "ready" as const };
    line.asked(again, (earlier) => earlier.specId !== dropped.specId);
    expect(line.read().asked).toEqual([again]);
    const many = Array.from({ length: FACTORY_GATE_ASKS + 5 }, () => ask());
    for (const entry of many) line.asked(entry, () => true);
    expect(line.read().asked).toEqual(many.slice(-FACTORY_GATE_ASKS));
  });

  it("reads past a record it cannot read, keeping the entries it can", () => {
    const store = database();
    const line = factoryLineStore(store);
    const good = ask();
    line.asked(good, () => true);
    const write = (text: string) => store.run("UPDATE code60_factory_line SET asked = ?", text);
    for (const text of ["not json", "{}", "null"]) {
      write(text);
      expect(line.read().asked).toEqual([]);
    }
    const { project: _project, ...noProject } = ask();
    write(JSON.stringify([1, null, { ...good, specId: "not a uuid" }, noProject, good]));
    expect(line.read().asked).toEqual([good]);
  });

  it("holds only a spec that is still at the revision it was asked at", () => {
    const store = database();
    const spec = newSpec("Inbox alerts", "One inbox.", AT);
    specStore(store).create("/repo", spec);
    const current = ask({ specId: spec.id, revision: spec.revision });
    const changed = ask({ specId: spec.id, revision: spec.revision + 1 });
    const gone = ask();
    const elsewhere = ask({ specId: spec.id, revision: spec.revision, project: "/other" });
    expect(heldAsks(store, [current, changed, gone, elsewhere])).toEqual([current]);
  });
});
