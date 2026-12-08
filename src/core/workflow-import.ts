import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The store workflows used before they moved onto run records (KB-ARCH-013 section 2.3). */
export const LEGACY_WORKFLOW_DATABASE = "workflows.sqlite";
/** The name the old store takes once every workflow in it has been imported. */
export const IMPORTED_WORKFLOW_DATABASE = "workflows.sqlite.imported";

export interface LegacyWorkflowEvent {
  sequence: number;
  time: string;
  kind: string;
  detail: Record<string, unknown>;
}

export interface LegacyWorkflow {
  id: string;
  /** The saved workflow state, or undefined when its JSON could not be read. */
  body: unknown;
  events: LegacyWorkflowEvent[];
}

export function legacyWorkflowDatabase(stateDir: string): string | undefined {
  const path = join(stateDir, LEGACY_WORKFLOW_DATABASE);
  return existsSync(path) ? path : undefined;
}

function parse(text: unknown): unknown {
  try {
    return JSON.parse(String(text));
  } catch {
    return undefined;
  }
}

/**
 * Reads every workflow and its events from the old SQLite store. Nothing is changed except that
 * the write-ahead log is folded into the main file, so the store stays one readable file.
 */
export function readLegacyWorkflows(path: string): LegacyWorkflow[] {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const events = db.prepare(
      "SELECT sequence,time,kind,detail FROM events WHERE run=? ORDER BY sequence",
    );
    return db
      .prepare("SELECT id, body FROM runs ORDER BY rowid")
      .all()
      .map((row) => {
        const id = String(row.id);
        return {
          id,
          body: parse(row.body),
          events: events.all(id).map((event) => {
            const detail = parse(event.detail);
            return {
              sequence: Number(event.sequence),
              time: String(event.time),
              kind: String(event.kind),
              detail:
                detail !== null && typeof detail === "object" && !Array.isArray(detail)
                  ? (detail as Record<string, unknown>)
                  : {},
            };
          }),
        };
      });
  } finally {
    db.close();
  }
}

/**
 * Sets the old store aside after a complete import. It is renamed, never deleted, so it stays
 * readable for one more release.
 */
export function retireLegacyWorkflowDatabase(stateDir: string): void {
  const path = join(stateDir, LEGACY_WORKFLOW_DATABASE);
  renameSync(path, join(stateDir, IMPORTED_WORKFLOW_DATABASE));
  for (const suffix of ["-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}
