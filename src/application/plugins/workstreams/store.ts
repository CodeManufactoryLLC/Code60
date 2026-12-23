import {
  DEFAULT_WORKSTREAM_LIMITS,
  type WorkstreamAnswer,
  type WorkstreamAutonomy,
  type WorkstreamLimits,
  type WorkstreamQuestion,
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";
import { DELIVERY_TABLES } from "./delivery-store.js";
import { WAKE_TABLES } from "./wake-store.js";

export interface WorkstreamRecord {
  id: string;
  project: string;
  title: string;
  /** The folder's name inside the project's workstreams folder; it never changes. */
  folder: string;
  archived: boolean;
  limits: WorkstreamLimits;
  createdAt: string;
  updatedAt: string;
  /** When the person was last in it; absent before their first visit. */
  visitedAt?: string;
  /** The Work Owner's last re-orientation brief. */
  brief?: { text: string; at: string };
}

/** A question with the exact file text it was asked about. */
interface AskedQuestion extends WorkstreamQuestion {
  text?: string;
}

export const WORKSTREAMS_MIGRATIONS: PluginMigrations = {
  plugin: "workstreams",
  scripts: [
    "CREATE TABLE IF NOT EXISTS code60_workstreams (" +
      "id TEXT PRIMARY KEY, project_path TEXT NOT NULL, title TEXT NOT NULL, " +
      "folder TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, " +
      "created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS code60_workstream_questions (" +
      "id TEXT PRIMARY KEY, workstream_id TEXT NOT NULL, question TEXT NOT NULL, path TEXT, " +
      "digest TEXT, body TEXT, asked_at TEXT NOT NULL, answer TEXT, answered_at TEXT);" +
      "CREATE INDEX IF NOT EXISTS code60_workstream_questions_owner " +
      "ON code60_workstream_questions (workstream_id, answer)",
    `${DELIVERY_TABLES};` +
      "CREATE TABLE IF NOT EXISTS code60_workstream_defaults (" +
      "id INTEGER PRIMARY KEY CHECK (id = 1), autonomy TEXT NOT NULL, daily_minutes INTEGER)",
    WAKE_TABLES,
  ],
  columns: [
    { table: "code60_workstreams", name: "autonomy", type: "TEXT" },
    { table: "code60_workstreams", name: "daily_minutes", type: "INTEGER" },
    { table: "code60_workstreams", name: "visited_at", type: "TEXT" },
    { table: "code60_workstreams", name: "brief", type: "TEXT" },
    { table: "code60_workstreams", name: "brief_at", type: "TEXT" },
    { table: "code60_workstream_pulls", name: "told", type: "TEXT" },
    { table: "code60_workstream_pulls", name: "merged_at", type: "TEXT" },
  ],
};

const COLUMNS =
  "id, project_path AS project, title, folder, archived, autonomy, daily_minutes, " +
  "visited_at, brief, brief_at, created_at AS createdAt, updated_at AS updatedAt";
const readLimits = (row: Record<string, unknown>): WorkstreamLimits => ({
  autonomy:
    row.autonomy === null
      ? DEFAULT_WORKSTREAM_LIMITS.autonomy
      : (String(row.autonomy) as WorkstreamAutonomy),
  dailyMinutes: row.daily_minutes === null ? null : Number(row.daily_minutes),
});
const readRecord = (row: Record<string, unknown>): WorkstreamRecord => ({
  id: String(row.id),
  project: String(row.project),
  title: String(row.title),
  folder: String(row.folder),
  archived: Number(row.archived) === 1,
  limits: readLimits(row),
  createdAt: String(row.createdAt),
  updatedAt: String(row.updatedAt),
  ...(row.visited_at === null ? {} : { visitedAt: String(row.visited_at) }),
  ...(row.brief === null || row.brief_at === null
    ? {}
    : { brief: { text: String(row.brief), at: String(row.brief_at) } }),
});
const readQuestion = (row: Record<string, unknown>): AskedQuestion => ({
  id: String(row.id),
  question: String(row.question),
  ...(row.path === null ? {} : { path: String(row.path) }),
  ...(row.digest === null ? {} : { digest: String(row.digest) }),
  ...(row.body === null ? {} : { text: String(row.body) }),
  askedAt: String(row.asked_at),
});

/** Workstreams and the questions they ask, in the connected database. Tasks live in files. */
export function workstreamStore(store: PluginStore) {
  const get = (id: string) => {
    const row = store.get(`SELECT ${COLUMNS} FROM code60_workstreams WHERE id = ?`, id);
    return row && readRecord(row);
  };
  return {
    get,
    all: () =>
      store
        .all(`SELECT ${COLUMNS} FROM code60_workstreams ORDER BY updated_at DESC, id`)
        .map(readRecord),
    insert: (record: WorkstreamRecord) =>
      store.run(
        "INSERT INTO code60_workstreams (id, project_path, title, folder, archived, autonomy, " +
          "daily_minutes, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)",
        record.id,
        record.project,
        record.title,
        record.folder,
        record.limits.autonomy,
        record.limits.dailyMinutes,
        record.createdAt,
        record.updatedAt,
      ),
    defaults: (): WorkstreamLimits => {
      const row = store.get("SELECT * FROM code60_workstream_defaults WHERE id = 1");
      return row ? readLimits(row) : DEFAULT_WORKSTREAM_LIMITS;
    },
    setDefaults: (limits: WorkstreamLimits) =>
      store.run(
        "INSERT INTO code60_workstream_defaults (id, autonomy, daily_minutes) VALUES (1, ?, ?) " +
          "ON CONFLICT (id) DO UPDATE SET autonomy = excluded.autonomy, " +
          "daily_minutes = excluded.daily_minutes",
        limits.autonomy,
        limits.dailyMinutes,
      ),
    setLimits: (id: string, limits: WorkstreamLimits, at: string) =>
      store.run(
        "UPDATE code60_workstreams SET autonomy = ?, daily_minutes = ?, updated_at = ? " +
          "WHERE id = ?",
        limits.autonomy,
        limits.dailyMinutes,
        at,
        id,
      ),
    rename: (id: string, title: string, at: string) =>
      store.run(
        "UPDATE code60_workstreams SET title = ?, updated_at = ? WHERE id = ?",
        title,
        at,
        id,
      ),
    archive: (id: string, archived: boolean, at: string) =>
      store.run(
        "UPDATE code60_workstreams SET archived = ?, updated_at = ? WHERE id = ?",
        archived ? 1 : 0,
        at,
        id,
      ),
    touch: (id: string, at: string) =>
      store.run("UPDATE code60_workstreams SET updated_at = ? WHERE id = ?", at, id),
    /** The person was here at `at`. Never moves back. */
    visited: (id: string, at: string) =>
      store.run(
        "UPDATE code60_workstreams SET visited_at = ? " +
          "WHERE id = ? AND (visited_at IS NULL OR visited_at < ?)",
        at,
        id,
        at,
      ),
    saveBrief: (id: string, text: string, at: string) =>
      store.run("UPDATE code60_workstreams SET brief = ?, brief_at = ? WHERE id = ?", text, at, id),
    ask: (workstream: string, question: AskedQuestion) =>
      store.run(
        "INSERT INTO code60_workstream_questions (id, workstream_id, question, path, digest, " +
          "body, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        question.id,
        workstream,
        question.question,
        question.path ?? null,
        question.digest ?? null,
        question.text ?? null,
        question.askedAt,
      ),
    /** Questions the person has not answered, oldest first. */
    waiting: (workstream: string) =>
      store
        .all(
          "SELECT * FROM code60_workstream_questions WHERE workstream_id = ? AND answer IS NULL " +
            "ORDER BY asked_at, rowid",
          workstream,
        )
        .map(readQuestion),
    /** The person wrote in the chat, which answers each question asked by then without a file. */
    replied: (workstream: string, asked: string, at: string) =>
      store.run(
        "UPDATE code60_workstream_questions SET answer = 'reply', answered_at = ? " +
          "WHERE workstream_id = ? AND path IS NULL AND answer IS NULL AND asked_at <= ?",
        at,
        workstream,
        asked,
      ),
    /** Records the one answer a question gets. False when it already has one. */
    answer: (workstream: string, id: string, answer: WorkstreamAnswer, at: string) =>
      store.run(
        "UPDATE code60_workstream_questions SET answer = ?, answered_at = ? " +
          "WHERE id = ? AND workstream_id = ? AND answer IS NULL",
        answer,
        at,
        id,
        workstream,
      ) > 0,
    /** A question about the same file replaces the one still waiting, so one answer is asked for. */
    withdraw: (workstream: string, path: string) =>
      store.run(
        "DELETE FROM code60_workstream_questions WHERE workstream_id = ? AND path = ? " +
          "AND answer IS NULL",
        workstream,
        path,
      ),
    /** The version of a file the person approved last. */
    approved: (workstream: string, path: string) => {
      const row = store.get(
        "SELECT * FROM code60_workstream_questions WHERE workstream_id = ? AND path = ? " +
          "AND answer = 'approve' ORDER BY answered_at DESC, rowid DESC LIMIT 1",
        workstream,
        path,
      );
      return row && readQuestion(row);
    },
  };
}
