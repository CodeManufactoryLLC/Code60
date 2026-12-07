import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  absoluteInstallationPath,
  code60Paths,
  createInstallationParents,
  hasSpecialBits,
  hostPlatform,
  installationDirectory,
  installationFileCode,
  PRIVATE_FILE_MODE,
  removeOwnedInstallationFile,
  syncInstallationDirectory,
} from "../platform/index.js";
import type { DesktopPreferences } from "./preferences.js";
import { openProjectDatabase, SCHEMA } from "./projects.js";

export function setupDatabasePath(env: NodeJS.ProcessEnv) {
  return code60Paths(env).defaultDatabase;
}
/** A read-only inspection: never initializes empty SQLite files or migrates schemas. */
export async function inspectSetupDatabase(path: string) {
  absoluteInstallationPath(path);
  await installationDirectory(dirname(path));
  const before = await lstat(path, { bigint: true });
  if (
    !before.isFile() ||
    before.nlink !== 1n ||
    !hostPlatform().ownedByCurrentUser(path, before) ||
    hasSpecialBits(before.mode) ||
    hostPlatform().othersCanWrite(path, before)
  )
    throw Error("Unsafe database file; existing data preserved");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=2000");
    const values = new Map(
      db
        .prepare("SELECT key,value FROM code60_meta LIMIT 16")
        .all()
        .map((row) => [row.key, row.value]),
    );
    if (values.get("app") !== "code60") throw Error("Not a Code60 database");
    const schema = Number(values.get("schema"));
    if (schema > SCHEMA) throw Error("Database was created by a newer version of Code60");
    if (!Number.isInteger(schema) || schema < 1) throw Error("Unsupported Code60 database schema");
    for (const table of [
      "code60_projects",
      "code60_commands",
      "code60_run_configurations",
      "code60_prompt_templates",
      "code60_project_tasks",
    ])
      if (table === "code60_projects" || schema === SCHEMA)
        db.prepare(`SELECT * FROM ${table} LIMIT 0`).all();
    const after = await lstat(path, { bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino || after.ctimeNs !== before.ctimeNs)
      throw Error("Database identity changed during inspection");
  } finally {
    db.close();
  }
}
export async function prepareSetupDatabase(
  env: NodeJS.ProcessEnv,
  preferences: DesktopPreferences,
  connected?: string,
) {
  if (!preferences.selection || !preferences.selectInitial)
    throw Error("Strict database selection is unavailable");
  const selection = await preferences.selection();
  const path = selection.path ?? setupDatabasePath(env);
  if (connected && connected !== path)
    throw Error(
      "The connected database differs from saved selection; use the browser to resolve it",
    );
  if (!selection.path) {
    await createInstallationParents(dirname(path), true);
    const exists = await lstat(path).catch((error: unknown) => {
      if (installationFileCode(error) !== "ENOENT") throw error;
      return null;
    });
    if (!exists) {
      const temporary = join(dirname(path), `.code60-database-${randomUUID()}.sqlite`);
      const file = await hostPlatform().openNoFollow(
        temporary,
        constants.O_RDWR | constants.O_CREAT | constants.O_EXCL,
        { mode: PRIVATE_FILE_MODE },
      );
      const owned = await file.stat({ bigint: true });
      try {
        openProjectDatabase(temporary, true).close();
        await file.sync();
        await inspectSetupDatabase(temporary);
        await link(temporary, path).catch((error: unknown) => {
          if (installationFileCode(error) !== "EEXIST") throw error;
        });
      } finally {
        try {
          await file.close();
        } finally {
          await removeOwnedInstallationFile(temporary, owned);
        }
      }
      await syncInstallationDirectory(dirname(path));
    }
  }
  await inspectSetupDatabase(path);
  // Compare the entire private preference identity, preserving concurrent edits.
  if (!selection.path) await preferences.selectInitial(path, selection.identity);
  else if (
    JSON.stringify((await preferences.selection()).identity) !== JSON.stringify(selection.identity)
  )
    throw Error("Database selection changed during setup");
  return path;
}
