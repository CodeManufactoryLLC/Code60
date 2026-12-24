import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_MEMORY_SETTINGS,
  type MemoryAction,
  type MemoryBrowse,
  type MemoryCandidate,
  type MemoryDetail,
  type MemoryGeneration,
  type MemoryPage,
  type MemoryRecord,
  type MemorySettings,
  type MemorySource,
  memoryRecordSchema,
  memorySettingsSchema,
  memorySourceSchema,
  parseValue,
} from "../bridge/index.js";
import { checkpointText, validateMemoryGeneration } from "../core/index.js";
import {
  createPrivateFileSync,
  hostPlatform,
  privateDirectorySync,
  verifyPrivateSync,
} from "../platform/index.js";
import { migrateMemorySettings } from "./memory-migration.js";

const normalize = (text: string) => text.toLocaleLowerCase("en").replace(/\s+/g, " ").trim();
const json = (value: unknown) => JSON.stringify(value);
const decode = <T>(value: unknown): T => JSON.parse(String(value)) as T;
const now = () => new Date().toISOString();
/** JavaScript `String.prototype.trim()` whitespace, so SQL agrees with `chunkText()` on blank text. */
const WHITESPACE_CODE_POINTS = [
  9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201,
  8202, 8232, 8233, 8239, 8287, 12288, 65279,
];
/** Blank memories produce no chunks; selecting them for embedding would never make progress. */
const EMBEDDABLE_TEXT = `trim(json_extract(m.value,'$.text'),char(${WHITESPACE_CODE_POINTS.join(",")}))<>''`;

/** A Relay or Custom Assistant connection's capture key; its first group is the owning Relay. */
const RELAY_SESSION =
  /^(relay:.+):session:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Runs only in a Node sidecar. SQLite has a separate schema from project databases. */
export class MemoryStore {
  private readonly db: DatabaseSync;
  private preview: { token: string; days: number; changes: number; settings: string } | undefined;
  constructor(root: string) {
    privateDirectorySync(root);
    const file = join(root, "memory.sqlite");
    try {
      createPrivateFileSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
      throw new Error("Unsafe memory database");
    if (!hostPlatform().ownerOnly(file, info))
      throw new Error("Memory database permissions are unsafe");
    verifyPrivateSync(file);
    const sqlite = process.getBuiltinModule("node:sqlite") as
      | typeof import("node:sqlite")
      | undefined;
    if (!sqlite)
      throw new Error(
        "Could not open memory storage: this version of Node.js has no built-in database support. Install Node.js 24 or later.",
      );
    this.db = new sqlite.DatabaseSync(file);
    const after = lstatSync(file);
    if (after.dev !== info.dev || after.ino !== info.ino) {
      this.db.close();
      throw new Error("Memory database changed");
    }
    this.db.exec("PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000;");
    const version = Number(this.db.prepare("PRAGMA user_version").get()?.user_version);
    if (version > 3) {
      this.db.close();
      throw new Error("A newer Code60 created this memory database");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, identity TEXT UNIQUE NOT NULL, label TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, project TEXT, label TEXT NOT NULL,
        remember INTEGER NOT NULL DEFAULT 1, cursor INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS sources (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, cid TEXT NOT NULL,
        turn INTEGER NOT NULL, committed INTEGER NOT NULL DEFAULT 0, value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sources_range ON sources(cid, committed, seq);
      CREATE TABLE IF NOT EXISTS checkpoints (
        cid TEXT NOT NULL, boundary INTEGER NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY(cid, boundary)
      );
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY, project TEXT, cid TEXT NOT NULL, scope TEXT NOT NULL,
        type TEXT NOT NULL, state TEXT NOT NULL, created TEXT NOT NULL, fingerprint TEXT NOT NULL,
        value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS memory_scope ON memories(project, scope, state, created);
      CREATE INDEX IF NOT EXISTS memory_fingerprint ON memories(fingerprint);
      CREATE INDEX IF NOT EXISTS memory_subject ON memories(json_extract(value,'$.subject'));
      CREATE TABLE IF NOT EXISTS revisions (id TEXT NOT NULL, revision INTEGER NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS suppressed (source TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS suppressed_capture (source TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS state_effects (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, cause TEXT NOT NULL, memory TEXT NOT NULL,
        before_state TEXT NOT NULL, before_revision INTEGER NOT NULL, after_revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vectors (id TEXT NOT NULL, part INTEGER NOT NULL, model TEXT NOT NULL, value BLOB NOT NULL, PRIMARY KEY(id, part));
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(id UNINDEXED, text);
    `);
    try {
      if (version < 2) {
        this.transaction(() => {
          const row = this.db.prepare("SELECT value FROM meta WHERE key='settings'").get();
          const excluded = Boolean(
            this.db.prepare("SELECT 1 FROM conversations WHERE remember=0 LIMIT 1").get(),
          );
          const settings = migrateMemorySettings(row ? decode(row.value) : undefined, excluded);
          this.db.prepare("INSERT OR REPLACE INTO meta VALUES ('settings',?)").run(json(settings));
          if (!settings.enabled) this.discardLearning();
          this.db.exec(
            "UPDATE conversations SET remember=1; DROP TABLE IF EXISTS calls; PRAGMA user_version=2;",
          );
        });
      }
      if (version < 3) this.transaction(() => this.migrateOwners());
      // Sources never committed by a completed turn cannot be recovered after restart.
      this.db.exec("DELETE FROM sources WHERE committed=0;");
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close() {
    this.db.close();
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  settings(): MemorySettings {
    const row = this.db.prepare("SELECT value FROM meta WHERE key='settings'").get();
    return row
      ? parseValue(memorySettingsSchema, decode(row.value))
      : structuredClone(DEFAULT_MEMORY_SETTINGS);
  }
  configure(settings: MemorySettings, token?: string) {
    settings = parseValue(memorySettingsSchema, settings);
    if (token !== undefined) {
      const preview = this.preview;
      this.preview = undefined;
      if (
        !preview ||
        preview.token !== token ||
        preview.days !== settings.retentionDays ||
        preview.settings !== json(this.settings()) ||
        preview.changes !== this.changes()
      )
        throw new Error("Memories changed. Review the retention change again.");
    }
    this.transaction(() => {
      this.db.prepare("INSERT OR REPLACE INTO meta VALUES ('settings',?)").run(json(settings));
      if (!settings.enabled) this.discardLearning();
    });
  }
  private changes() {
    return Number(this.db.prepare("SELECT total_changes() AS n").get()?.n);
  }
  previewRetention(days: number) {
    const token = randomUUID();
    const count = days
      ? Number(
          this.db
            .prepare(
              "SELECT count(*) AS n FROM memories WHERE created<=? AND json_extract(value,'$.pinned')=0",
            )
            .get(new Date(Date.now() - days * 86400000).toISOString())?.n,
        )
      : 0;
    this.preview = { token, days, changes: this.changes(), settings: json(this.settings()) };
    return { token, count };
  }
  private discardLearning() {
    this.db.exec(`
      INSERT OR IGNORE INTO suppressed_capture SELECT id FROM sources;
      UPDATE conversations SET cursor=COALESCE((SELECT MAX(seq) FROM sources WHERE cid=conversations.id),cursor);
      DELETE FROM checkpoints;
      DELETE FROM sources WHERE id NOT IN (
        SELECT json_extract(c.value,'$.sourceId') FROM memories m,json_each(m.value,'$.citations') c
      );
    `);
  }
  /**
   * Version 3 separates who recalls a conversation's memories (`owner`) from the row that captures
   * its turns. Relay and Custom Assistants capture each connection under its own key, because turn
   * ordinals and Undo are per connection, but what they learn belongs to the Relay itself. Rows
   * written before then own themselves, except Relay sessions, which go back to their Relay.
   */
  private migrateOwners() {
    const columns = this.db.prepare("PRAGMA table_info(conversations)").all();
    if (!columns.some((column) => column.name === "owner"))
      this.db.exec("ALTER TABLE conversations ADD COLUMN owner TEXT");
    this.db.exec("UPDATE conversations SET owner=id WHERE owner IS NULL");
    const update = this.db.prepare("UPDATE conversations SET owner=? WHERE id=?");
    for (const row of this.db.prepare("SELECT id,key FROM conversations").all()) {
      const [key] = decode(row.key) as [unknown];
      if (typeof key !== "string") continue;
      const relay = RELAY_SESSION.exec(key)?.[1];
      if (relay) update.run(relay, String(row.id));
    }
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS conversations_owner ON conversations(owner); PRAGMA user_version=3;",
    );
  }
  /**
   * `owner` names whose memories this conversation recalls. Leave it out for a conversation that
   * owns its own; Relay passes its stable identity so every connection shares what it learned.
   */
  register(key: string, label: string, path: string | null, owner?: string) {
    const project = path ? this.project(path) : null;
    const fullKey = json([key, project]);
    const previous = this.db.prepare("SELECT id FROM conversations WHERE key=?").get(fullKey);
    const id = previous ? String(previous.id) : randomUUID();
    if (!previous)
      this.db
        .prepare("INSERT INTO conversations (id,key,project,label,owner) VALUES (?,?,?,?,?)")
        .run(id, fullKey, project, label.slice(0, 256), owner ?? id);
    return { id, projectId: project };
  }
  project(path: string, expected?: { device: bigint; inode: bigint }) {
    const canonical = realpathSync(path);
    const info = statSync(canonical, { bigint: true });
    if (
      !info.isDirectory() ||
      (expected && (info.dev !== expected.device || info.ino !== expected.inode))
    )
      throw new Error("Memory target identity changed");
    const identity = json([
      canonical,
      String(info.dev),
      String(info.ino),
      String(info.birthtimeNs),
    ]);
    const row = this.db.prepare("SELECT id FROM projects WHERE identity=?").get(identity);
    const project = row ? String(row.id) : randomUUID();
    if (!row)
      this.db.prepare("INSERT INTO projects VALUES (?,?,?)").run(project, identity, canonical);
    return project;
  }
  conversation(id: string) {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id=?").get(id);
    if (!row) throw new Error("Memory conversation is unavailable");
    return row;
  }
  rewind(key: string, turn: number): string[] {
    if (!Number.isSafeInteger(turn) || turn < 0) throw new Error("Invalid memory rewind boundary");
    return this.transaction(() => {
      const rows = this.db
        .prepare("SELECT id FROM conversations WHERE json_extract(key,'$[0]')=?")
        .all(key);
      const ids = rows.map((row) => String(row.id));
      for (const cid of ids) {
        this.db
          .prepare(
            "INSERT OR IGNORE INTO suppressed SELECT id FROM sources WHERE cid=? AND json_extract(value,'$.ordinal')>=?",
          )
          .run(cid, turn);
        this.db
          .prepare(
            "INSERT OR IGNORE INTO suppressed_capture SELECT id FROM sources WHERE cid=? AND json_extract(value,'$.ordinal')>=?",
          )
          .run(cid, turn);
        this.db.prepare("DELETE FROM checkpoints WHERE cid=?").run(cid);
      }
      const restored = new Map<string, { record: MemoryRecord; revision: number }>();
      const effects = this.db
        .prepare(`SELECT e.* FROM state_effects e JOIN memories m ON m.id=e.cause
          WHERE EXISTS (
            SELECT 1 FROM json_each(m.value,'$.citations') c JOIN suppressed s
            ON s.source=json_extract(c.value,'$.sourceId')
          ) ORDER BY e.seq DESC`)
        .all();
      for (const effect of effects) {
        const id = String(effect.memory);
        let entry = restored.get(id);
        if (!entry) {
          const row = this.db.prepare("SELECT value FROM memories WHERE id=?").get(id);
          if (row) {
            const record = parseValue(memoryRecordSchema, decode(row.value));
            entry = { record, revision: record.revision };
          }
        }
        // A later human edit, resolution or promotion keeps its own revision.
        if (entry && entry.revision === Number(effect.after_revision)) {
          entry.record = parseValue(memoryRecordSchema, {
            ...entry.record,
            state: String(effect.before_state),
          });
          entry.revision = Number(effect.before_revision);
          restored.set(id, entry);
        }
        this.db.prepare("DELETE FROM state_effects WHERE seq=?").run(Number(effect.seq));
      }
      for (const { record, revision } of restored.values()) {
        this.db
          .prepare("UPDATE state_effects SET after_revision=? WHERE memory=? AND after_revision=?")
          .run(record.revision + 1, record.id, revision);
        this.write({ ...record, revision: record.revision + 1, updatedAt: now() });
      }
      return ids;
    });
  }
  /**
   * A project chat was deleted (Settings, Archive). Removes what it alone kept: memories scoped
   * to its own conversations, and the sources and checkpoints of those conversations that no
   * remaining memory cites. Project-scoped and shared memories stay, with their evidence.
   * `directory` is the chat's folder; every branch of the chat is keyed `<directory>:branch:<n>`.
   * Returns how many memories went.
   */
  forgetChat(directory: string): number {
    const prefix = `${directory}:branch:`;
    return this.transaction(() => {
      const cids = this.db
        .prepare("SELECT id FROM conversations WHERE substr(json_extract(key,'$[0]'),1,?)=?")
        .all(prefix.length, prefix)
        .map((row) => String(row.id));
      let removed = 0;
      for (const cid of cids) {
        const own = this.db
          .prepare("SELECT id FROM memories WHERE cid=? AND scope='conversation'")
          .all(cid)
          .map((row) => String(row.id));
        for (const id of own) {
          this.db.prepare("DELETE FROM memories WHERE id=?").run(id);
          this.db.prepare("DELETE FROM state_effects WHERE cause=? OR memory=?").run(id, id);
          this.db.prepare("DELETE FROM revisions WHERE id=?").run(id);
          this.db.prepare("DELETE FROM vectors WHERE id=?").run(id);
          this.db.prepare("DELETE FROM memory_fts WHERE id=?").run(id);
        }
        removed += own.length;
        this.db
          .prepare(
            `DELETE FROM sources WHERE cid=? AND NOT EXISTS (
              SELECT 1 FROM memories m, json_each(m.value,'$.citations') c
              WHERE json_extract(c.value,'$.sourceId')=sources.id)`,
          )
          .run(cid);
        this.db.prepare("DELETE FROM checkpoints WHERE cid=?").run(cid);
        // A conversation that remaining memories still name stays, so they keep their origin.
        if (!this.db.prepare("SELECT 1 FROM memories WHERE cid=? LIMIT 1").get(cid))
          this.db.prepare("DELETE FROM conversations WHERE id=?").run(cid);
      }
      return removed;
    });
  }
  append(cid: string, turn: string | number, sources: MemorySource[], complete: boolean) {
    this.conversation(cid);
    if (!this.settings().enabled) return;
    if (this.bytes() > 512 * 1_048_576)
      throw new Error(
        "Memory storage reached 512 MiB. Forget derived history before capturing more.",
      );
    this.transaction(() => {
      for (const input of sources) {
        const source = parseValue(memorySourceSchema, input);
        if (source.conversationId !== cid) throw new Error("Memory source owner mismatch");
        this.db
          .prepare("INSERT OR IGNORE INTO sources(id,cid,turn,value) VALUES (?,?,?,?)")
          .run(source.id, cid, turn, json(source));
      }
      if (complete)
        this.db.prepare("UPDATE sources SET committed=1 WHERE cid=? AND turn=?").run(cid, turn);
    });
  }
  /**
   * Stores one memory an agent asked for explicitly. The claim is its own evidence:
   * a synthetic assistant source carries it, and that source goes straight into
   * `suppressed_capture` so the learning extractor never reads it back as transcript. Everything
   * else is the ordinary `saveCandidate` path, which brings fingerprint dedupe, conflict detection
   * and the record caps with it, and derives `agent-reported` evidence on its own because the lone
   * citation is not a human turn. Returns the stored record, or undefined when an identical memory
   * already exists.
   */
  remember(cid: string, candidate: Omit<MemoryCandidate, "citations">, provider: string) {
    const conversation = this.conversation(cid);
    if (!this.settings().enabled) throw new Error("Memory is off");
    if (this.bytes() > 512 * 1_048_576)
      throw new Error(
        "Memory storage reached 512 MiB. Forget derived history before capturing more.",
      );
    const project = conversation.project == null ? null : String(conversation.project);
    return this.transaction(() => {
      const source = parseValue(memorySourceSchema, {
        id: randomUUID(),
        conversationId: cid,
        role: "assistant",
        at: now(),
        text: candidate.text,
        ordinal: 0,
        start: 0,
      });
      this.db
        .prepare("INSERT INTO sources(id,cid,turn,committed,value) VALUES (?,?,?,1,?)")
        .run(source.id, cid, `remember:${source.id}`, json(source));
      this.db.prepare("INSERT OR IGNORE INTO suppressed_capture VALUES (?)").run(source.id);
      const stored = this.saveCandidate(
        cid,
        project,
        {
          ...candidate,
          citations: [
            { sourceId: source.id, start: 0, end: source.text.length, quote: source.text },
          ],
        },
        [source],
        provider,
      );
      if (stored) return stored;
      // A duplicate stores nothing, so its evidence must not linger as an uncited source row.
      this.db.prepare("DELETE FROM suppressed_capture WHERE source=?").run(source.id);
      this.db.prepare("DELETE FROM sources WHERE id=?").run(source.id);
      return undefined;
    });
  }
  range(cid: string) {
    const conversation = this.conversation(cid);
    const checkpoint = this.db
      .prepare("SELECT value FROM checkpoints WHERE cid=? ORDER BY boundary DESC LIMIT 1")
      .get(cid);
    const rows = this.db
      .prepare(`SELECT seq,value FROM sources s WHERE cid=? AND committed=1 AND seq>?
      AND NOT EXISTS (SELECT 1 FROM suppressed WHERE source=s.id)
      AND NOT EXISTS (SELECT 1 FROM suppressed_capture WHERE source=s.id) ORDER BY seq LIMIT 64`)
      .all(cid, Number(conversation.cursor));
    const sources: MemorySource[] = [];
    let bytes = 0;
    let boundary = Number(conversation.cursor);
    for (const row of rows) {
      const source = parseValue(memorySourceSchema, decode(row.value));
      const size = Buffer.byteLength(json(source));
      if (sources.length && bytes + size > 24000) break;
      sources.push(source);
      bytes += size;
      boundary = Number(row.seq);
    }
    return {
      sources,
      boundary,
      cursor: Number(conversation.cursor),
      previous: checkpoint ? String(checkpoint.value) : "",
      projectId: conversation.project == null ? null : String(conversation.project),
    };
  }
  publish(
    cid: string,
    cursor: number,
    boundary: number,
    value: MemoryGeneration,
    provider: string,
    previous?: string,
  ) {
    const range = this.range(cid);
    if (
      !this.settings().enabled ||
      cursor !== range.cursor ||
      boundary !== range.boundary ||
      (previous !== undefined && previous !== range.previous)
    )
      throw new Error("Memory sources changed while generating");
    const generation = validateMemoryGeneration(value, range.sources, range.previous);
    this.transaction(() => {
      this.db
        .prepare("INSERT OR REPLACE INTO checkpoints VALUES (?,?,?)")
        .run(cid, boundary, checkpointText(generation));
      for (const candidate of generation.memories) {
        this.saveCandidate(cid, range.projectId, candidate, range.sources, provider);
      }
      this.db.prepare("UPDATE conversations SET cursor=? WHERE id=?").run(boundary, cid);
    });
  }
  private saveCandidate(
    cid: string,
    project: string | null,
    candidate: MemoryCandidate,
    sources: MemorySource[],
    provider: string,
  ): MemoryRecord | undefined {
    const fingerprint = normalize(candidate.text);
    const owner = String(this.conversation(cid).owner);
    const eventAt = sources.find((s) => s.id === candidate.citations[0]?.sourceId)?.at ?? now();
    const duplicate = this.db
      .prepare(
        `SELECT id FROM memories m WHERE fingerprint=? AND project IS ? AND (scope='project' OR cid IN (SELECT id FROM conversations WHERE owner=?)) AND type=? AND json_extract(value,'$.condition') IS ? AND json_extract(value,'$.subject')=? AND (type NOT IN ('episodic','history') OR json_extract(value,'$.eventAt')=?)
          AND NOT EXISTS (SELECT 1 FROM json_each(m.value,'$.citations') c JOIN suppressed s ON s.source=json_extract(c.value,'$.sourceId'))`,
      )
      .get(
        fingerprint,
        project,
        owner,
        candidate.type,
        candidate.condition,
        candidate.subject,
        eventAt,
      );
    if (duplicate) return undefined;
    if (Number(this.db.prepare("SELECT count(*) AS n FROM memories").get()?.n) >= 100000)
      throw new Error("Memory record limit reached");
    const previous = this.db
      .prepare(
        `SELECT value FROM memories m WHERE project IS ? AND (scope='project' OR cid IN (SELECT id FROM conversations WHERE owner=?)) AND state IN ('active','disputed') AND json_extract(value,'$.subject')=? AND type=? AND json_extract(value,'$.condition') IS ? AND fingerprint<>?
          AND NOT EXISTS (SELECT 1 FROM json_each(m.value,'$.citations') c JOIN suppressed s ON s.source=json_extract(c.value,'$.sourceId')) LIMIT 65`,
      )
      .all(project, owner, candidate.subject, candidate.type, candidate.condition, fingerprint)
      .map((row) => parseValue(memoryRecordSchema, decode(row.value)));
    if (previous.length > 64) throw new Error("Too many conflicting memories for this subject");
    const human = candidate.citations.every(
      (c) => sources.find((s) => s.id === c.sourceId)?.role === "human",
    );
    const stamp = now();
    const record: MemoryRecord = {
      ...candidate,
      id: randomUUID(),
      version: 1,
      revision: 1,
      conversationId: cid,
      projectId: project,
      scope: project ? "project" : "conversation",
      evidence: human ? "user-stated" : "agent-reported",
      state: "active",
      pinned: false,
      createdAt: stamp,
      updatedAt: stamp,
      eventAt,
      provider,
      promptVersion: 1,
      supersedes: null,
      lastUsedAt: null,
    };
    if (previous.length && candidate.type !== "episodic" && candidate.type !== "history") {
      const protectedRecord = previous.some((r) => r.pinned || r.evidence === "human-edited");
      if (candidate.correction && human && !protectedRecord) {
        record.supersedes = previous[0]?.id ?? null;
        for (const r of previous) this.deriveState(record.id, r, "superseded", stamp);
      } else {
        record.state = "disputed";
        for (const r of previous.filter((r) => !r.pinned && r.evidence !== "human-edited"))
          this.deriveState(record.id, r, "disputed", stamp);
      }
    }
    this.write(record);
    return record;
  }
  private deriveState(
    cause: string,
    record: MemoryRecord,
    state: MemoryRecord["state"],
    at: string,
  ) {
    this.db
      .prepare(
        "INSERT INTO state_effects(cause,memory,before_state,before_revision,after_revision) VALUES (?,?,?,?,?)",
      )
      .run(cause, record.id, record.state, record.revision, record.revision + 1);
    this.write({ ...record, state, revision: record.revision + 1, updatedAt: at });
  }
  private write(value: MemoryRecord) {
    const record = parseValue(memoryRecordSchema, value);
    this.db
      .prepare(`INSERT INTO memories VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET project=excluded.project,cid=excluded.cid,scope=excluded.scope,
        type=excluded.type,state=excluded.state,created=excluded.created,
        fingerprint=excluded.fingerprint,value=excluded.value`)
      .run(
        record.id,
        record.projectId,
        record.conversationId,
        record.scope,
        record.type,
        record.state,
        record.createdAt,
        normalize(record.text),
        json(record),
      );
    this.db.prepare("DELETE FROM memory_fts WHERE id=?").run(record.id);
    this.db.prepare("INSERT INTO memory_fts(id,text) VALUES (?,?)").run(record.id, record.text);
    this.db
      .prepare("INSERT INTO revisions VALUES (?,?,?,?)")
      .run(record.id, record.revision, record.text, record.updatedAt);
    this.db.prepare("DELETE FROM vectors WHERE id=?").run(record.id);
  }
  browse(query: MemoryBrowse): MemoryPage {
    const clauses = ["1=1"];
    const values: (string | number)[] = [];
    for (const [field, value] of [
      ["project", query.projectId],
      ["cid", query.conversationId],
      ["type", query.type],
      ["state", query.state],
    ] as const) {
      if (value) {
        clauses.push(`${field}=?`);
        values.push(value);
      }
    }
    if (query.cursor) {
      clauses.push("rowid<(SELECT rowid FROM memories WHERE id=?)");
      values.push(query.cursor);
    }
    const rows = this.db
      .prepare(
        `SELECT value FROM memories WHERE ${clauses.join(" AND ")} ORDER BY rowid DESC LIMIT 26`,
      )
      .all(...values);
    const records = rows.slice(0, 25).map((r) => parseValue(memoryRecordSchema, decode(r.value)));
    return { records, next: rows.length > 25 ? (records.at(-1)?.id ?? null) : null };
  }
  private scopeOf(cid: string, projects: readonly string[]) {
    const conversation = this.conversation(cid);
    return {
      clause:
        "(scope='global' OR (scope='conversation' AND cid IN (SELECT id FROM conversations WHERE owner=?)) OR (scope='project' AND (project=? OR project IN (SELECT value FROM json_each(?)))))",
      values: [
        String(conversation.owner),
        conversation.project == null ? null : String(conversation.project),
        json(projects),
      ] as (string | null)[],
    };
  }
  /**
   * The records a memory tool may list from one conversation: its own, its project's and anything
   * shared globally, on the same scope and retention terms as recall. Unlike `eligible` it keeps
   * every state, so an agent can find a disputed record and correct it.
   */
  visible(
    cid: string,
    projects: readonly string[],
    query: { type?: MemoryRecord["type"]; state?: MemoryRecord["state"]; cursor?: string } = {},
  ): MemoryPage {
    const scope = this.scopeOf(cid, projects);
    const clauses = [
      "(json_extract(value,'$.pinned')=1 OR created>?)",
      "NOT EXISTS (SELECT 1 FROM json_each(m.value,'$.citations') c JOIN suppressed s ON s.source=json_extract(c.value,'$.sourceId'))",
      scope.clause,
    ];
    const values: (string | null)[] = [this.retentionCutoff(), ...scope.values];
    if (query.type) {
      clauses.push("type=?");
      values.push(query.type);
    }
    if (query.state) {
      clauses.push("state=?");
      values.push(query.state);
    }
    if (query.cursor) {
      clauses.push("rowid<(SELECT rowid FROM memories WHERE id=?)");
      values.push(query.cursor);
    }
    const rows = this.db
      .prepare(
        `SELECT value FROM memories m WHERE ${clauses.join(" AND ")} ORDER BY rowid DESC LIMIT 26`,
      )
      .all(...values);
    const records = rows.slice(0, 25).map((r) => parseValue(memoryRecordSchema, decode(r.value)));
    return { records, next: rows.length > 25 ? (records.at(-1)?.id ?? null) : null };
  }
  /**
   * One record a memory tool may act on, or undefined when it belongs to another conversation.
   * An agent is told the same thing either way: a record outside its scope is simply unavailable.
   */
  scoped(cid: string, projects: readonly string[], id: string): MemoryDetail | undefined {
    const scope = this.scopeOf(cid, projects);
    const row = this.db
      .prepare(`SELECT 1 AS ok FROM memories m WHERE id=? AND ${scope.clause}`)
      .get(id, ...scope.values);
    return row ? this.detail(id) : undefined;
  }
  detail(id: string): MemoryDetail {
    const row = this.db.prepare("SELECT value FROM memories WHERE id=?").get(id);
    if (!row) throw new Error("Memory was forgotten or is unavailable");
    const record = parseValue(memoryRecordSchema, decode(row.value));
    const sources = [...new Set(record.citations.map((c) => c.sourceId))].flatMap((id) => {
      const row = this.db.prepare("SELECT value FROM sources WHERE id=?").get(id);
      return row ? [parseValue(memorySourceSchema, decode(row.value))] : [];
    });
    const revisions = this.db
      .prepare("SELECT revision,text,at FROM revisions WHERE id=? ORDER BY revision DESC LIMIT 50")
      .all(id)
      .map((r) => ({ revision: Number(r.revision), text: String(r.text), at: String(r.at) }));
    return {
      record,
      sources,
      revisions,
      incomplete: sources.length !== new Set(record.citations.map((c) => c.sourceId)).size,
    };
  }
  action(action: MemoryAction) {
    if (action.type === "configure") return this.configure(action.settings);
    if (action.type === "forget-scope") {
      return this.transaction(() => {
        // Shared evidence retained for explicit global memories must never regenerate local ones.
        this.db
          .prepare(
            "INSERT OR IGNORE INTO suppressed_capture SELECT s.id FROM sources s JOIN conversations c ON c.id=s.cid WHERE c.project IS ?",
          )
          .run(action.projectId);
        this.db
          .prepare(
            `INSERT OR IGNORE INTO suppressed SELECT s.id FROM sources s JOIN conversations c ON c.id=s.cid WHERE c.project IS ?
            AND NOT EXISTS(SELECT 1 FROM memories m,json_each(m.value,'$.citations') citation
              WHERE m.scope='global' AND json_extract(citation.value,'$.sourceId')=s.id)`,
          )
          .run(action.projectId);
        this.db
          .prepare(
            "DELETE FROM checkpoints WHERE cid IN (SELECT id FROM conversations WHERE project IS ?)",
          )
          .run(action.projectId);
        this.db
          .prepare(
            "UPDATE conversations SET cursor=COALESCE((SELECT MAX(seq) FROM sources WHERE cid=conversations.id),cursor) WHERE project IS ?",
          )
          .run(action.projectId);
        this.db
          .prepare(
            "DELETE FROM sources WHERE cid IN (SELECT id FROM conversations WHERE project IS ?) AND id IN (SELECT source FROM suppressed)",
          )
          .run(action.projectId);
        for (;;) {
          const rows = this.db
            .prepare("SELECT id FROM memories WHERE project IS ? AND scope!='global' LIMIT 100")
            .all(action.projectId);
          if (!rows.length) break;
          for (const row of rows) this.forget(String(row.id), true);
        }
      });
    }
    if (!("id" in action)) throw new Error("Unsupported memory storage action");
    const record = this.detail(action.id).record;
    if (record.revision !== action.revision)
      throw new Error("Memory changed. Refresh before editing.");
    const agent = (action.type === "edit" || action.type === "forget") && action.actor === "agent";
    // Pinning is the person's own "keep this". Checked here, against the record as stored, so no
    // tool handler can skip it and no stale read can slip past it.
    if (agent && action.type === "forget" && record.pinned)
      throw new Error("Pinned memories can only be forgotten by a person.");
    this.transaction(() => {
      if (action.type === "forget") return this.forget(record.id);
      const next = { ...record, revision: record.revision + 1, updatedAt: now() };
      if (action.type === "edit") {
        if (!action.text.trim()) throw new Error("Memory text cannot be blank");
        next.text = action.text;
        // An agent can neither pin nor unpin: unpinning would walk straight around the guard above.
        next.pinned = agent ? record.pinned : action.pinned;
        next.evidence = agent ? "agent-reported" : "human-edited";
        next.state = "active";
      } else if (action.type === "promote") next.scope = "global";
      else if (action.type === "resolve") {
        next.state = "active";
        next.evidence = "human-edited";
        next.pinned = true;
      }
      this.write(next);
    });
  }
  private forget(id: string, preserveGlobal = false) {
    const record = this.detail(id).record;
    const citations = record.citations.filter(
      (citation) =>
        !preserveGlobal ||
        !this.db
          .prepare(
            `SELECT 1 FROM memories m,json_each(m.value,'$.citations') c
      WHERE m.scope='global' AND json_extract(c.value,'$.sourceId')=? LIMIT 1`,
          )
          .get(citation.sourceId),
    );
    for (const citation of citations)
      this.db.prepare("INSERT OR IGNORE INTO suppressed VALUES (?)").run(citation.sourceId);
    for (const citation of citations)
      this.db.prepare("DELETE FROM sources WHERE id=?").run(citation.sourceId);
    this.db.prepare("DELETE FROM checkpoints WHERE cid=?").run(record.conversationId);
    // The cursor stays put: re-reading earlier turns would recreate the other memories they
    // support and mark edited ones as disputed. Suppressed sources cannot recreate this one.
    this.db.prepare("DELETE FROM memories WHERE id=?").run(id);
    this.db.prepare("DELETE FROM state_effects WHERE cause=? OR memory=?").run(id, id);
    this.db.prepare("DELETE FROM revisions WHERE id=?").run(id);
    this.db.prepare("DELETE FROM vectors WHERE id=?").run(id);
    this.db.prepare("DELETE FROM memory_fts WHERE id=?").run(id);
  }
  eligible(cid: string, after = "", limit = 256, projects: readonly string[] = []): MemoryRecord[] {
    if (!this.settings().enabled) return [];
    const conversation = this.conversation(cid);
    return this.db
      .prepare(`SELECT id,value FROM memories m WHERE id>? AND state='active' AND
      (json_extract(value,'$.pinned')=1 OR created>?) AND
      NOT EXISTS (SELECT 1 FROM json_each(m.value,'$.citations') c JOIN suppressed s ON s.source=json_extract(c.value,'$.sourceId')) AND
      (scope='global' OR (scope='conversation' AND cid IN (SELECT id FROM conversations WHERE owner=?)) OR (scope='project' AND (project=? OR project IN (SELECT value FROM json_each(?)))))
      ORDER BY id LIMIT ?`)
      .all(
        after,
        this.retentionCutoff(),
        String(conversation.owner),
        conversation.project == null ? null : String(conversation.project),
        json(projects),
        limit,
      )
      .map((row) => parseValue(memoryRecordSchema, decode(row.value)));
  }
  /**
   * Keyword lookup for the Search page. It sees what the Memories page lists, active records of
   * every scope, and never what recall would hand an agent; Search decides what counts as a match.
   */
  find(query: string, limit = 50): MemoryRecord[] {
    const terms = query.match(/[\p{L}\p{N}_]{2,}/gu)?.slice(0, 32);
    if (!terms?.length) return [];
    const match = terms.map((s) => `"${s.replaceAll('"', '""')}"`).join(" OR ");
    return this.db
      .prepare(`SELECT m.value FROM memory_fts JOIN memories m ON m.id=memory_fts.id
      WHERE memory_fts MATCH ? AND m.state='active' ORDER BY rank,m.id LIMIT ?`)
      .all(match, Math.max(1, Math.min(limit, 200)))
      .map((row) => parseValue(memoryRecordSchema, decode(row.value)));
  }
  lexical(cid: string, query: string, projects: readonly string[] = []): string[] {
    if (!this.settings().enabled) return [];
    const terms = query.match(/[\p{L}\p{N}_]{2,}/gu)?.slice(0, 32);
    if (!terms?.length) return [];
    const match = terms.map((s) => `"${s.replaceAll('"', '""')}"`).join(" OR ");
    const conversation = this.conversation(cid);
    return this.db
      .prepare(`SELECT m.id FROM memory_fts JOIN memories m ON m.id=memory_fts.id
      WHERE memory_fts MATCH ? AND m.state='active' AND
      (json_extract(m.value,'$.pinned')=1 OR m.created>?) AND
      NOT EXISTS (SELECT 1 FROM json_each(m.value,'$.citations') c JOIN suppressed s ON s.source=json_extract(c.value,'$.sourceId')) AND
      (m.scope='global' OR (m.scope='conversation' AND m.cid IN (SELECT id FROM conversations WHERE owner=?)) OR (m.scope='project' AND (m.project=? OR m.project IN (SELECT value FROM json_each(?)))))
      ORDER BY rank,m.id LIMIT 100`)
      .all(
        match,
        this.retentionCutoff(),
        String(conversation.owner),
        conversation.project == null ? null : String(conversation.project),
        json(projects),
      )
      .map((row) => String(row.id));
  }
  private retentionCutoff() {
    const days = this.settings().retentionDays;
    return days ? new Date(Date.now() - days * 86400000).toISOString() : "";
  }
  vectors(id: string, model: string): Float32Array[] {
    return this.db
      .prepare("SELECT value FROM vectors WHERE id=? AND model=? ORDER BY part")
      .all(id, model)
      .map((row) => {
        const bytes = row.value as Uint8Array;
        const copy = Uint8Array.from(bytes);
        return new Float32Array(copy.buffer);
      });
  }
  setVectors(id: string, model: string, vectors: Float32Array[]) {
    if (this.bytes() > 512 * 1_048_576) throw new Error("Memory storage quota reached");
    this.transaction(() => {
      this.db.prepare("DELETE FROM vectors WHERE id=?").run(id);
      for (const [part, vector] of vectors.entries())
        this.db
          .prepare("INSERT INTO vectors VALUES (?,?,?,?)")
          .run(
            id,
            part,
            model,
            new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength),
          );
    });
  }
  reindex() {
    this.db.exec("DELETE FROM vectors");
  }
  unindexed(model: string, limit = 8): MemoryRecord[] {
    return this.db
      .prepare(`SELECT value FROM memories m WHERE state='active' AND ${EMBEDDABLE_TEXT} AND
      NOT EXISTS(SELECT 1 FROM vectors v WHERE v.id=m.id AND v.model=?)
      ORDER BY m.id LIMIT ?`)
      .all(model, limit)
      .map((r) => parseValue(memoryRecordSchema, decode(r.value)));
  }
  markUsed(ids: string[]) {
    const stamp = now();
    for (const id of ids.slice(0, 32))
      this.db
        .prepare("UPDATE memories SET value=json_set(value,'$.lastUsedAt',?) WHERE id=?")
        .run(stamp, id);
  }
  tail(cid: string): MemorySource[] {
    return this.db
      .prepare(`SELECT value FROM sources s WHERE cid=? AND committed=1 AND
      NOT EXISTS(SELECT 1 FROM suppressed WHERE source=s.id) AND
      NOT EXISTS(SELECT 1 FROM suppressed_capture WHERE source=s.id) ORDER BY seq DESC LIMIT 8`)
      .all(cid)
      .reverse()
      .map((row) => parseValue(memorySourceSchema, decode(row.value)));
  }
  checkpoint(cid: string): string {
    return String(
      this.db
        .prepare("SELECT value FROM checkpoints WHERE cid=? ORDER BY boundary DESC LIMIT 1")
        .get(cid)?.value ?? "",
    );
  }
  private bytes() {
    return (
      (Number(this.db.prepare("PRAGMA page_count").get()?.page_count ?? 0) -
        Number(this.db.prepare("PRAGMA freelist_count").get()?.freelist_count ?? 0)) *
      Number(this.db.prepare("PRAGMA page_size").get()?.page_size ?? 0)
    );
  }
  expireBatch(): number {
    const days = this.settings().retentionDays;
    if (!days) return 0;
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    const rows = this.db
      .prepare(
        "SELECT value FROM memories WHERE created<=? AND json_extract(value,'$.pinned')=0 LIMIT 64",
      )
      .all(cutoff);
    this.transaction(() => {
      for (const row of rows) {
        const record = parseValue(memoryRecordSchema, decode(row.value));
        this.db.prepare("DELETE FROM memories WHERE id=?").run(record.id);
        this.db.prepare("DELETE FROM revisions WHERE id=?").run(record.id);
        this.db.prepare("DELETE FROM vectors WHERE id=?").run(record.id);
        this.db.prepare("DELETE FROM memory_fts WHERE id=?").run(record.id);
        this.db.prepare("DELETE FROM checkpoints WHERE cid=?").run(record.conversationId);
        for (const citation of record.citations) {
          this.db
            .prepare("INSERT OR IGNORE INTO suppressed_capture VALUES (?)")
            .run(citation.sourceId);
        }
      }
      this.db.exec(`
        DELETE FROM sources WHERE id IN (SELECT source FROM suppressed_capture)
        AND id NOT IN (
          SELECT json_extract(c.value,'$.sourceId') FROM memories m,json_each(m.value,'$.citations') c
        );
      `);
    });
    return rows.length;
  }
  snapshot() {
    const settings = this.settings();
    return {
      settings,
      count: Number(this.db.prepare("SELECT count(*) AS n FROM memories").get()?.n),
      bytes: this.bytes(),
      indexPending: Number(
        this.db
          .prepare(
            `SELECT count(*) AS n FROM memories m WHERE state='active' AND ${EMBEDDABLE_TEXT} AND NOT EXISTS(SELECT 1 FROM vectors v WHERE v.id=m.id)`,
          )
          .get()?.n ?? 0,
      ),
      projects: this.db.prepare("SELECT id,label FROM projects ORDER BY label LIMIT 500").all(),
      conversations: this.db
        .prepare("SELECT id,label FROM conversations ORDER BY rowid DESC LIMIT 500")
        .all()
        .map((r) => ({ id: String(r.id), label: String(r.label) })),
    };
  }
}
