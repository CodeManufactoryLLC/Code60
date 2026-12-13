import type { DatabaseSync, SQLInputValue } from "node:sqlite";

type SqlValue = SQLInputValue;
type SqlRow = Record<string, unknown>;

/** The connected database as a plugin sees it: plain statements and one kind of transaction. */
export interface PluginStore {
  all(sql: string, ...params: SqlValue[]): SqlRow[];
  get(sql: string, ...params: SqlValue[]): SqlRow | undefined;
  /** Returns the number of changed rows. */
  run(sql: string, ...params: SqlValue[]): number;
  exec(sql: string): void;
  /** Runs `write` in an immediate transaction and rolls back when it throws. */
  transaction<T>(write: () => T): T;
}

/**
 * One schema step: SQL, or code for a step SQL cannot express. Code runs inside the migration's
 * transaction, so it must not open one of its own.
 */
type PluginMigration = string | ((store: PluginStore) => void);

/** Ordered schema steps for one plugin's own tables; index 0 is version 1. */
export interface PluginMigrations {
  readonly plugin: string;
  readonly scripts: readonly PluginMigration[];
}

export function sqliteStore(database: DatabaseSync): PluginStore {
  return {
    all: (sql, ...params) => database.prepare(sql).all(...params),
    get: (sql, ...params) => database.prepare(sql).get(...params),
    run: (sql, ...params) => Number(database.prepare(sql).run(...params).changes),
    exec: (sql) => database.exec(sql),
    transaction: (write) => {
      database.exec("BEGIN IMMEDIATE");
      try {
        const result = write();
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

const versionKey = (plugin: string) => `plugin:${plugin}:schema`;

/**
 * Brings each plugin's tables up to date. Versions live in `code60_meta`, so the core schema
 * number does not change and older builds still open the database. Must run inside the caller's
 * transaction when the database is being created or upgraded.
 */
export function migratePlugins(store: PluginStore, plugins: readonly PluginMigrations[]): void {
  for (const { plugin, scripts } of plugins) {
    const saved = store.get("SELECT value FROM code60_meta WHERE key = ?", versionKey(plugin));
    const version = saved === undefined ? 0 : Number(saved.value);
    if (!Number.isInteger(version) || version < 0)
      throw new Error(`The ${plugin} plugin has an unreadable database format`);
    if (version > scripts.length)
      throw new Error(`The ${plugin} plugin data was saved by a newer version of Code60`);
    if (version === scripts.length) continue;
    for (const script of scripts.slice(version))
      if (typeof script === "string") store.exec(script);
      else script(store);
    store.run(
      "INSERT INTO code60_meta (key, value) VALUES (?, ?) " +
        "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      versionKey(plugin),
      String(scripts.length),
    );
  }
}

/** True when any plugin's tables are behind, so opening can skip a write transaction otherwise. */
export function pluginsBehind(store: PluginStore, plugins: readonly PluginMigrations[]): boolean {
  return plugins.some(({ plugin, scripts }) => {
    const saved = store.get("SELECT value FROM code60_meta WHERE key = ?", versionKey(plugin));
    return (saved === undefined ? 0 : Number(saved.value)) !== scripts.length;
  });
}
