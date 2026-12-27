import {
  type CampaignAnswer,
  type CampaignAutonomy,
  type CampaignLimits,
  type CampaignQuestion,
  DEFAULT_CAMPAIGN_LIMITS,
} from "../../../bridge/index.js";
import type { PluginMigrations, PluginStore } from "../store.js";
import { DELIVERY_TABLES } from "./delivery-store.js";
import { convertWorkstreams } from "./from-workstreams.js";
import { RULE_ROW_TABLES, RULE_TABLES } from "./rules.js";
import { WAKE_TABLES } from "./wake-store.js";

export interface CampaignRecord {
  id: string;
  project: string;
  title: string;
  /** The folder's name inside the project's campaigns folder; it never changes. */
  folder: string;
  archived: boolean;
  /** When it was archived; absent while it is not, and for campaigns archived before this was kept. */
  archivedAt?: string;
  limits: CampaignLimits;
  createdAt: string;
  updatedAt: string;
  /** When the person was last in it; absent before their first visit. */
  visitedAt?: string;
  /** The Work Owner's last re-orientation brief. */
  brief?: { text: string; at: string };
}

/** A question with the exact file text it was asked about. */
interface AskedQuestion extends CampaignQuestion {
  text?: string;
}

export const CAMPAIGNS_MIGRATIONS: PluginMigrations = {
  plugin: "campaigns",
  scripts: [
    convertWorkstreams,
    "CREATE TABLE IF NOT EXISTS code60_campaigns (" +
      "id TEXT PRIMARY KEY, project_path TEXT NOT NULL, title TEXT NOT NULL, " +
      "folder TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, " +
      "created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS code60_campaign_questions (" +
      "id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, question TEXT NOT NULL, path TEXT, " +
      "digest TEXT, body TEXT, asked_at TEXT NOT NULL, answer TEXT, answered_at TEXT);" +
      "CREATE INDEX IF NOT EXISTS code60_campaign_questions_owner " +
      "ON code60_campaign_questions (campaign_id, answer)",
    `${DELIVERY_TABLES};` +
      "CREATE TABLE IF NOT EXISTS code60_campaign_defaults (" +
      "id INTEGER PRIMARY KEY CHECK (id = 1), autonomy TEXT NOT NULL, daily_minutes INTEGER)",
    WAKE_TABLES,
    RULE_TABLES,
  ],
  columns: [
    { table: "code60_campaigns", name: "autonomy", type: "TEXT" },
    { table: "code60_campaigns", name: "daily_minutes", type: "INTEGER" },
    { table: "code60_campaigns", name: "visited_at", type: "TEXT" },
    { table: "code60_campaigns", name: "brief", type: "TEXT" },
    { table: "code60_campaigns", name: "brief_at", type: "TEXT" },
    { table: "code60_campaigns", name: "archived_at", type: "TEXT" },
    { table: "code60_campaign_pulls", name: "told", type: "TEXT" },
    { table: "code60_campaign_pulls", name: "merged_at", type: "TEXT" },
    { table: "code60_campaign_actions", name: "asked_by", type: "TEXT" },
    { table: "code60_campaign_updates", name: "assistant_id", type: "TEXT" },
  ],
};

/** The tables whose rows belong to one campaign, by their `campaign_id`. */
const CAMPAIGN_ROW_TABLES = [
  "code60_campaign_questions",
  "code60_campaign_actions",
  "code60_campaign_pulls",
  "code60_campaign_files",
  "code60_campaign_updates",
  ...RULE_ROW_TABLES,
] as const;

const COLUMNS =
  "id, project_path AS project, title, folder, archived, autonomy, daily_minutes, " +
  "visited_at, brief, brief_at, archived_at, created_at AS createdAt, updated_at AS updatedAt";
const readLimits = (row: Record<string, unknown>): CampaignLimits => ({
  autonomy:
    row.autonomy === null
      ? DEFAULT_CAMPAIGN_LIMITS.autonomy
      : (String(row.autonomy) as CampaignAutonomy),
  dailyMinutes: row.daily_minutes === null ? null : Number(row.daily_minutes),
});
const readRecord = (row: Record<string, unknown>): CampaignRecord => ({
  id: String(row.id),
  project: String(row.project),
  title: String(row.title),
  folder: String(row.folder),
  archived: Number(row.archived) === 1,
  ...(Number(row.archived) === 1 && row.archived_at !== null
    ? { archivedAt: String(row.archived_at) }
    : {}),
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

/** Campaigns and the questions they ask, in the connected database. Tasks live in files. */
export function campaignStore(store: PluginStore) {
  const get = (id: string) => {
    const row = store.get(`SELECT ${COLUMNS} FROM code60_campaigns WHERE id = ?`, id);
    return row && readRecord(row);
  };
  return {
    get,
    all: () =>
      store
        .all(`SELECT ${COLUMNS} FROM code60_campaigns ORDER BY created_at DESC, id`)
        .map(readRecord),
    insert: (record: CampaignRecord) =>
      store.run(
        "INSERT INTO code60_campaigns (id, project_path, title, folder, archived, autonomy, " +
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
    defaults: (): CampaignLimits => {
      const row = store.get("SELECT * FROM code60_campaign_defaults WHERE id = 1");
      return row ? readLimits(row) : DEFAULT_CAMPAIGN_LIMITS;
    },
    setDefaults: (limits: CampaignLimits) =>
      store.run(
        "INSERT INTO code60_campaign_defaults (id, autonomy, daily_minutes) VALUES (1, ?, ?) " +
          "ON CONFLICT (id) DO UPDATE SET autonomy = excluded.autonomy, " +
          "daily_minutes = excluded.daily_minutes",
        limits.autonomy,
        limits.dailyMinutes,
      ),
    setLimits: (id: string, limits: CampaignLimits, at: string) =>
      store.run(
        "UPDATE code60_campaigns SET autonomy = ?, daily_minutes = ?, updated_at = ? " +
          "WHERE id = ?",
        limits.autonomy,
        limits.dailyMinutes,
        at,
        id,
      ),
    rename: (id: string, title: string, at: string) =>
      store.run(
        "UPDATE code60_campaigns SET title = ?, updated_at = ? WHERE id = ?",
        title,
        at,
        id,
      ),
    archive: (id: string, archived: boolean, at: string) =>
      store.run(
        "UPDATE code60_campaigns SET archived = ?, archived_at = ?, updated_at = ? WHERE id = ?",
        archived ? 1 : 0,
        archived ? at : null,
        at,
        id,
      ),
    /** Removes the campaign and every row that names it. GitHub is never asked. */
    remove: (id: string) => {
      for (const table of CAMPAIGN_ROW_TABLES)
        store.run(`DELETE FROM ${table} WHERE campaign_id = ?`, id);
      store.run("DELETE FROM code60_campaigns WHERE id = ?", id);
    },
    touch: (id: string, at: string) =>
      store.run("UPDATE code60_campaigns SET updated_at = ? WHERE id = ?", at, id),
    /** The person was here at `at`. Never moves back. */
    visited: (id: string, at: string) =>
      store.run(
        "UPDATE code60_campaigns SET visited_at = ? " +
          "WHERE id = ? AND (visited_at IS NULL OR visited_at < ?)",
        at,
        id,
        at,
      ),
    saveBrief: (id: string, text: string, at: string) =>
      store.run("UPDATE code60_campaigns SET brief = ?, brief_at = ? WHERE id = ?", text, at, id),
    ask: (campaign: string, question: AskedQuestion) =>
      store.run(
        "INSERT INTO code60_campaign_questions (id, campaign_id, question, path, digest, " +
          "body, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        question.id,
        campaign,
        question.question,
        question.path ?? null,
        question.digest ?? null,
        question.text ?? null,
        question.askedAt,
      ),
    /** Questions the person has not answered, oldest first. */
    waiting: (campaign: string) =>
      store
        .all(
          "SELECT * FROM code60_campaign_questions WHERE campaign_id = ? AND answer IS NULL " +
            "ORDER BY asked_at, rowid",
          campaign,
        )
        .map(readQuestion),
    /** The person wrote in the chat, which answers each question asked by then without a file. */
    replied: (campaign: string, asked: string, at: string) =>
      store.run(
        "UPDATE code60_campaign_questions SET answer = 'reply', answered_at = ? " +
          "WHERE campaign_id = ? AND path IS NULL AND answer IS NULL AND asked_at <= ?",
        at,
        campaign,
        asked,
      ),
    /** Records the one answer a question gets. False when it already has one. */
    answer: (campaign: string, id: string, answer: CampaignAnswer, at: string) =>
      store.run(
        "UPDATE code60_campaign_questions SET answer = ?, answered_at = ? " +
          "WHERE id = ? AND campaign_id = ? AND answer IS NULL",
        answer,
        at,
        id,
        campaign,
      ) > 0,
    /** A question about the same file replaces the one still waiting, so one answer is asked for. */
    withdraw: (campaign: string, path: string) =>
      store.run(
        "DELETE FROM code60_campaign_questions WHERE campaign_id = ? AND path = ? " +
          "AND answer IS NULL",
        campaign,
        path,
      ),
    /** The version of a file the person approved last. */
    approved: (campaign: string, path: string) => {
      const row = store.get(
        "SELECT * FROM code60_campaign_questions WHERE campaign_id = ? AND path = ? " +
          "AND answer = 'approve' ORDER BY answered_at DESC, rowid DESC LIMIT 1",
        campaign,
        path,
      );
      return row && readQuestion(row);
    },
  };
}
