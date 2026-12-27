import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  CONVERSATION_KINDS,
  normalizeSearchScopes,
  type ProjectEntry,
  type ProjectSearchIdentity,
  type ProjectSearchPage,
  type ProjectSearchQuery,
  type ProjectSearchResult,
  type ProjectSearchSource,
  SEARCH_SCOPE_KINDS,
  SEARCH_SCOPES,
  SEARCH_SOURCE_LIMIT,
  type SearchProject,
  type SearchScope,
  searchEvidenceExcerpt,
  searchKeywords,
} from "../bridge/index.js";
import { PRIVATE_FILE_MODE, privateDirectory } from "../platform/index.js";
import type { SearchEvidence, SearchEvidenceReader } from "./project-search-reader.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const PAGE_SIZE = 50;
/** Matches carried per conversation row; the row still reports how many there are. */
const CONVERSATION_MATCHES = 8;
type View = Pick<ProjectSearchQuery, "scopes" | "sort">;
/** Evidence that belongs to no project, such as help and memories. */
export type GlobalEvidenceReader = (
  query: string,
  signal: AbortSignal,
  add: (source: SearchEvidence & { label?: string }) => void,
  issue: (description: string) => void,
) => Promise<void>;
interface Query {
  request: ProjectSearchQuery;
  root: string;
  db: DatabaseSync;
  abort: AbortController;
  done: Promise<void>;
  current(): boolean;
  warnings: Set<string>;
  partial: boolean;
  roots: Map<string, { dev: bigint; ino: bigint }>;
  /** Each cursor's place: the selection and sort it belongs to, and the rows before it. */
  cursors: Map<string, { selection: string; sort: View["sort"]; offset: number }>;
  pages: Map<string, string>;
  /** Distinct rows per selection, counted once: the search is immutable. */
  totals: Map<string, number>;
  counts: Record<SearchScope, number>;
  closed: boolean;
  cleanup: Promise<void> | undefined;
}

/** One database-scoped immutable submitted search. Only excerpts live in its private SQLite file. */
export class ProjectSearch {
  constructor(private readonly temporaryRoot = tmpdir()) {}
  private active: Query | undefined;
  private setup: Promise<void> = Promise.resolve();

  async search(
    request: ProjectSearchQuery,
    projects: readonly ProjectEntry[],
    reader: SearchEvidenceReader,
    current: () => boolean,
    global: GlobalEvidenceReader = async () => {},
  ): Promise<ProjectSearchPage> {
    this.active?.abort.abort();
    const prepared = this.setup.then(async () => {
      if (this.active) await this.dispose(this.active);
      if (!current()) throw new Error("The database changed. Search again.");
      const root = await mkdtemp(join(this.temporaryRoot, "code60-project-search-"));
      let db: DatabaseSync | undefined;
      try {
        await privateDirectory(root);
        const path = join(root, "results.sqlite");
        await writeFile(path, "", { flag: "wx", mode: PRIVATE_FILE_MODE });
        const sqlite = process.getBuiltinModule("node:sqlite");
        if (!sqlite)
          throw new Error(
            "Could not search: this version of Node.js has no built-in database support. Install Node.js 24 or later.",
          );
        db = new sqlite.DatabaseSync(path);
        db.exec(
          "PRAGMA journal_mode=MEMORY; CREATE TABLE sources (id TEXT PRIMARY KEY, matched INTEGER NOT NULL, score INTEGER NOT NULL, context INTEGER NOT NULL, at REAL NOT NULL, kind TEXT NOT NULL, grp TEXT NOT NULL, source TEXT NOT NULL); CREATE INDEX ranked ON sources(matched,score DESC,at DESC,id); CREATE INDEX grouped ON sources(matched,kind,grp); CREATE TABLE conversations (grp TEXT PRIMARY KEY, title TEXT NOT NULL)",
        );
        const state: Query = {
          request,
          root,
          db,
          abort: new AbortController(),
          done: Promise.resolve(),
          current,
          warnings: new Set(),
          partial: false,
          roots: new Map(),
          cursors: new Map(),
          pages: new Map(),
          totals: new Map(),
          counts: Object.fromEntries(SEARCH_SCOPES.map((scope) => [scope, 0])) as Record<
            SearchScope,
            number
          >,
          closed: false,
          cleanup: undefined,
        };
        this.active = state;
        state.done = this.scan(state, projects, reader, global);
        void state.done.catch(() => {});
        return state;
      } catch (error) {
        db?.close();
        await rm(root, { recursive: true, force: true });
        throw error;
      }
    });
    this.setup = prepared.then(
      () => {},
      () => {},
    );
    const state = await prepared;
    try {
      await state.done;
      this.assert(state, request);
      return this.page(request, request);
    } catch (error) {
      const cancelled = state.abort.signal.aborted;
      await this.dispose(state);
      if (cancelled) throw new Error("Search cancelled");
      throw error;
    }
  }

  private async scan(
    state: Query,
    projects: readonly ProjectEntry[],
    reader: SearchEvidenceReader,
    global: GlobalEvidenceReader,
  ): Promise<void> {
    const { query } = state.request;
    const exactQuery = query.trim().toLocaleLowerCase();
    const terms = [...new Set(exactQuery.split(/\s+/).filter(Boolean))];
    const words = searchKeywords(query);
    // Questions match on their meaningful words: "how do I connect a provider" needs "connect"
    // and "provider", not "how", "do" and "i".
    const required = words.length ? words : terms;
    const insert = state.db.prepare(
      "INSERT OR IGNORE INTO sources VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const title = state.db.prepare("INSERT OR REPLACE INTO conversations VALUES (?, ?)");
    const context: { source: ProjectSearchSource; score: number; at: number; grp: string }[] = [];
    const names = new Map<string, number>();
    for (const project of projects) {
      const name = basename(project.path);
      names.set(name, (names.get(name) ?? 0) + 1);
    }
    const add = (
      project: SearchProject | null,
      evidence: SearchEvidence & { label?: string | undefined },
    ) => {
      this.assert(state, state.request, false);
      const haystack =
        `${evidence.title}\n${evidence.text}\n${evidence.runId ?? ""}`.toLocaleLowerCase();
      const matched = required.every((term) => haystack.includes(term));
      const heading = evidence.title.toLocaleLowerCase();
      const exact = evidence.id.toLocaleLowerCase() === exactQuery;
      const score =
        (exact ? 2000 : evidence.runId?.toLocaleLowerCase() === exactQuery ? 500 : 0) +
        required.filter((term) => heading.includes(term)).length * 10;
      const contextScore =
        words.filter((term) => haystack.includes(term)).length * 100 +
        (evidence.kind === "file" ? 20 : 0);
      const id = digest(JSON.stringify([project?.id ?? null, evidence.id]));
      const { label, ...rest } = evidence;
      const source: ProjectSearchSource = {
        ...rest,
        id,
        title: evidence.title.slice(0, 512),
        text: searchEvidenceExcerpt(evidence.text, query),
        project,
        ...(label ? { label: label.slice(0, 256) } : {}),
        ...(project ? {} : { ref: evidence.id }),
      };
      const grp =
        CONVERSATION_KINDS.includes(evidence.kind) && evidence.runId
          ? `run:${project?.id ?? ""}:${evidence.runId}`
          : id;
      if (evidence.kind === "run") title.run(grp, source.title);
      const at = Date.parse(evidence.at) || 0;
      if (matched)
        insert.run(id, 1, score, contextScore, at, source.kind, grp, JSON.stringify(source));
      // Help and memories join a question's context only when they share one of its words.
      else if (project || contextScore > 0) {
        context.push({ source, score: contextScore, at, grp });
        context.sort(
          (a, b) => b.score - a.score || b.at - a.at || a.source.id.localeCompare(b.source.id),
        );
        context.length = Math.min(context.length, SEARCH_SOURCE_LIMIT);
      }
    };
    const queue = [...projects];
    state.db.exec("BEGIN");
    try {
      const worker = async () => {
        for (;;) {
          this.assert(state, state.request);
          const entry = queue.shift();
          if (!entry) return;
          const name = basename(entry.path) || entry.path;
          const project: SearchProject = {
            id: digest(entry.path),
            name: (names.get(name) ?? 0) > 1 ? entry.path : name,
            path: entry.path,
          };
          const issue = (description: string) => {
            state.partial = true;
            if (state.warnings.size < 20) state.warnings.add(`${project.name}: ${description}.`);
          };
          add(project, { id: entry.path, kind: "project", title: name, text: entry.path, at: "" });
          try {
            const canonical = await realpath(entry.path);
            const info = await lstat(entry.path, { bigint: true });
            if (!info.isDirectory() || info.isSymbolicLink() || canonical !== entry.path)
              throw new Error("Unavailable project");
            state.roots.set(entry.path, { dev: info.dev, ino: info.ino });
            await reader(
              entry.path,
              query,
              true,
              state.abort.signal,
              (evidence) => add(project, evidence),
              issue,
            );
          } catch {
            this.assert(state, state.request);
            issue("Project could not be completely searched");
          }
        }
      };
      const everywhere = async () => {
        try {
          await global(
            query,
            state.abort.signal,
            (evidence) => add(null, evidence),
            (description) => {
              state.partial = true;
              if (state.warnings.size < 20) state.warnings.add(`${description}.`);
            },
          );
        } catch {
          this.assert(state, state.request);
          state.partial = true;
          state.warnings.add("Help and memories could not be completely searched.");
        }
      };
      // Each worker reads one source at a time, including bounded file evidence retrieval.
      const results = await Promise.allSettled([
        everywhere(),
        ...Array.from({ length: Math.min(4, queue.length) }, worker),
      ]);
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      this.assert(state, state.request);
      for (const entry of context)
        insert.run(
          entry.source.id,
          0,
          0,
          entry.score,
          entry.at,
          entry.source.kind,
          entry.grp,
          JSON.stringify(entry.source),
        );
      for (const scope of SEARCH_SCOPES) {
        const kinds = SEARCH_SCOPE_KINDS[scope];
        state.counts[scope] = Number(
          state.db
            .prepare(
              `SELECT COUNT(DISTINCT grp) AS n FROM sources WHERE matched=1 AND kind IN (${kinds.map(() => "?").join(",")})`,
            )
            .get(...kinds)?.n,
        );
      }
      state.db.exec("COMMIT");
    } catch (error) {
      state.db.exec("ROLLBACK");
      throw error;
    }
  }

  private assert(state: Query, identity: ProjectSearchIdentity, scope = true) {
    state.abort.signal.throwIfAborted();
    if (
      state.closed ||
      this.active !== state ||
      state.request.requestId !== identity.requestId ||
      state.request.databaseEpoch !== identity.databaseEpoch ||
      (scope && !state.current())
    )
      throw new Error("Search is no longer current. Search again.");
  }
  private query(identity: ProjectSearchIdentity): Query {
    const state = this.active;
    if (!state) throw new Error("Search expired. Search again.");
    this.assert(state, identity);
    return state;
  }
  page(identity: ProjectSearchIdentity, view: View, cursor?: string): ProjectSearchPage {
    const state = this.query(identity);
    const scopes = normalizeSearchScopes(view.scopes);
    // The order of checking never matters: one selection has one key, one total and one cursor chain.
    const selection = scopes.join(",");
    const position =
      cursor === undefined ? { selection, sort: view.sort, offset: 0 } : state.cursors.get(cursor);
    if (!position || position.selection !== selection || position.sort !== view.sort)
      throw new Error("Invalid search cursor");
    const shared = {
      requestId: identity.requestId,
      scopes,
      sort: view.sort,
      counts: { ...state.counts },
      partial: state.partial,
      warnings: [...state.warnings],
    };
    const kinds = [...new Set(scopes.flatMap((scope) => SEARCH_SCOPE_KINDS[scope]))];
    if (!kinds.length) return { ...shared, results: [], nextCursor: null, total: 0 };
    const marks = kinds.map(() => "?").join(",");
    const order = view.sort === "newest" ? "latest DESC,grp" : "best DESC,latest DESC,grp";
    const groups = state.db
      .prepare(
        `SELECT grp, MAX(score) AS best, MAX(at) AS latest, COUNT(*) AS n FROM sources WHERE matched=1 AND kind IN (${marks}) GROUP BY grp ORDER BY ${order} LIMIT ? OFFSET ?`,
      )
      .all(...kinds, PAGE_SIZE, position.offset);
    const members = state.db.prepare(
      `SELECT source FROM sources WHERE matched=1 AND grp=? AND kind IN (${marks}) ORDER BY score DESC,at DESC,id LIMIT ?`,
    );
    const titles = state.db.prepare("SELECT title FROM conversations WHERE grp=?");
    const results = groups.flatMap((group): ProjectSearchResult[] => {
      const grp = String(group.grp);
      const sources = members
        .all(grp, ...kinds, CONVERSATION_MATCHES)
        .map((row) => JSON.parse(String(row.source)) as ProjectSearchSource);
      const best = sources[0];
      if (!best) return [];
      if (!grp.startsWith("run:")) return [best];
      return [
        {
          ...best,
          conversation: {
            title: String(titles.get(grp)?.title ?? best.title),
            matchCount: Number(group.n),
            matches: sources.sort(
              (a, b) => (a.eventIndex ?? -1) - (b.eventIndex ?? -1) || a.id.localeCompare(b.id),
            ),
          },
        },
      ];
    });
    // Counted over the union of kinds: Conversations and Thinking share conversation rows, so
    // their separate counts cannot be added.
    let total = state.totals.get(selection);
    if (total === undefined) {
      total = Number(
        state.db
          .prepare(
            `SELECT COUNT(DISTINCT grp) AS n FROM sources WHERE matched=1 AND kind IN (${marks})`,
          )
          .get(...kinds)?.n,
      );
      state.totals.set(selection, total);
    }
    const next = position.offset + groups.length;
    let nextCursor: string | null = null;
    if (next < total) {
      const key = `${selection}:${view.sort}:${next}`;
      nextCursor = state.pages.get(key) ?? randomUUID();
      state.pages.set(key, nextCursor);
      state.cursors.set(nextCursor, { selection, sort: view.sort, offset: next });
    }
    return { ...shared, results, nextCursor, total };
  }
  evidence(identity: ProjectSearchIdentity): { query: string; sources: ProjectSearchSource[] } {
    const state = this.query(identity);
    const rows = state.db
      .prepare(
        "SELECT source FROM sources WHERE kind != 'thought' ORDER BY matched DESC, CASE WHEN matched=1 THEN score ELSE context END DESC, at DESC,id LIMIT ?",
      )
      .all(SEARCH_SOURCE_LIMIT);
    return {
      query: state.request.query,
      sources: rows.map((row) => JSON.parse(String(row.source)) as ProjectSearchSource),
    };
  }
  async source(
    identity: ProjectSearchIdentity,
    id: string,
  ): Promise<ProjectSearchSource & { project: SearchProject }> {
    const state = this.query(identity);
    const row = state.db.prepare("SELECT source FROM sources WHERE id=?").get(id);
    if (!row) throw new Error("Unknown search source");
    const source = JSON.parse(String(row.source)) as ProjectSearchSource;
    if (!source.project) throw new Error("This result opens without a project");
    const captured = state.roots.get(source.project.path);
    const info = await lstat(source.project.path, { bigint: true });
    if (
      !captured ||
      (await realpath(source.project.path)) !== source.project.path ||
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.dev !== captured.dev ||
      info.ino !== captured.ino
    )
      throw new Error("The project directory changed. Search again.");
    this.assert(state, identity);
    return { ...source, project: source.project };
  }
  async cancel(identity?: ProjectSearchIdentity): Promise<void> {
    await this.setup;
    const state = this.active;
    if (
      !state ||
      (identity &&
        (state.request.requestId !== identity.requestId ||
          state.request.databaseEpoch !== identity.databaseEpoch))
    )
      return;
    await this.dispose(state);
  }
  private dispose(state: Query): Promise<void> {
    if (state.cleanup) return state.cleanup;
    state.abort.abort();
    state.cleanup = (async () => {
      await state.done.catch(() => {});
      state.closed = true;
      state.db.close();
      await rm(state.root, { recursive: true, force: true });
      if (this.active === state) this.active = undefined;
    })();
    return state.cleanup;
  }
}
