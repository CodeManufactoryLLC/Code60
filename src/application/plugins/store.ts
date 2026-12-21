import type { DatabaseSync, SQLInputValue } from "node:sqlite";

type SqlValue = SQLInputValue;
type SqlRow = Record<string, unknown>;

/** The connected database as a plugin sees it: plain statements and one kind of transaction. */
export interface PluginStore {
  readonly capabilityRoot?: string | undefined;
  all(sql: string, ...params: SqlValue[]): SqlRow[];
  get(sql: string, ...params: SqlValue[]): SqlRow | undefined;
  /** Returns the number of changed rows. */
  run(sql: string, ...params: SqlValue[]): number;
  exec(sql: string): void;
  /** Runs `write` in an immediate transaction and rolls back when it throws. */
  transaction<T>(write: () => T): T;
  /** Compensate sidecar writes if this transaction or its parent rolls back. */
  onRollback(undo: () => void): void;
}

/**
 * One schema step: SQL, or code for a step SQL cannot express. Code runs inside the migration's
 * transaction, so it must not open one of its own.
 */
type PluginMigration = string | ((store: PluginStore) => void);

/**
 * A nullable column that older readers ignore, since they name the columns they read and write.
 * It is added when missing and never raises the plugin's format (VER-4.1.3), so an older Code60
 * still opens the database.
 */
interface PluginColumn {
  readonly table: string;
  readonly name: string;
  readonly type: "INTEGER" | "TEXT";
}

/** Ordered schema steps for one plugin's own tables; index 0 is version 1. */
export interface PluginMigrations {
  readonly plugin: string;
  readonly scripts: readonly PluginMigration[];
  /** Added after the scripts, to tables they created. */
  readonly columns?: readonly PluginColumn[];
}

export function sqliteStore(database: DatabaseSync, capabilityRoot?: string): PluginStore {
  let pending: Array<() => void> | undefined;
  return {
    capabilityRoot,
    onRollback: (undo) => pending?.push(undo),
    all: (sql, ...params) => database.prepare(sql).all(...params),
    get: (sql, ...params) => database.prepare(sql).get(...params),
    run: (sql, ...params) => Number(database.prepare(sql).run(...params).changes),
    exec: (sql) => database.exec(sql),
    transaction: (write) => {
      const parent = pending;
      const undo: Array<() => void> = [];
      database.exec(parent ? "SAVEPOINT plugin_write" : "BEGIN IMMEDIATE");
      pending = undo;
      try {
        const result = write();
        database.exec(parent ? "RELEASE plugin_write" : "COMMIT");
        parent?.push(...undo);
        return result;
      } catch (error) {
        // SQLite can roll back automatically (for example, a full disk). The
        // sidecar still needs compensation even when no SQL transaction remains.
        if (database.isTransaction)
          database.exec(parent ? "ROLLBACK TO plugin_write; RELEASE plugin_write" : "ROLLBACK");
        for (const revert of undo.reverse()) {
          try {
            revert();
          } catch {
            // A moved or edited file is no longer ours to restore. Continue with other files.
          }
        }
        throw error;
      } finally {
        pending = parent;
      }
    },
  };
}

const versionKey = (plugin: string) => `plugin:${plugin}:schema`;

const IDENTIFIER = /^[a-z][a-z0-9_]*$/;
/** The plugin's additive columns that the database does not have yet. */
const missingColumns = (store: PluginStore, columns: readonly PluginColumn[] = []) =>
  columns.filter(({ table, name }) => {
    if (!IDENTIFIER.test(table) || !IDENTIFIER.test(name))
      throw new Error(`Invalid plugin column ${table}.${name}`);
    return !store.all(`PRAGMA table_info(${table})`).some((column) => column.name === name);
  });

/**
 * Brings each plugin's tables up to date. Versions live in `code60_meta`, so the core schema
 * number does not change and older builds still open the database. Must run inside the caller's
 * transaction when the database is being created or upgraded.
 */
export function migratePlugins(store: PluginStore, plugins: readonly PluginMigrations[]): void {
  for (const { plugin, scripts, columns } of plugins) {
    const saved = store.get("SELECT value FROM code60_meta WHERE key = ?", versionKey(plugin));
    const version = saved === undefined ? 0 : Number(saved.value);
    if (!Number.isInteger(version) || version < 0)
      throw new Error(`The ${plugin} plugin has an unreadable database format`);
    if (version > scripts.length)
      throw new Error(`The ${plugin} plugin data was saved by a newer version of Code60`);
    if (version < scripts.length) {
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
    for (const { table, name, type } of missingColumns(store, columns))
      store.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

/** True when any plugin's tables are behind, so opening can skip a write transaction otherwise. */
export function pluginsBehind(store: PluginStore, plugins: readonly PluginMigrations[]): boolean {
  return plugins.some(({ plugin, scripts, columns }) => {
    const saved = store.get("SELECT value FROM code60_meta WHERE key = ?", versionKey(plugin));
    const version = saved === undefined ? 0 : Number(saved.value);
    if (version !== scripts.length) return true;
    return missingColumns(store, columns).length > 0;
  });
}
