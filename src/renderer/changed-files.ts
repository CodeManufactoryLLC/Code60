import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ApplicationClient, Review, ReviewFile, ReviewSummary } from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { errorMessage } from "./error-message.js";

/** The latest captured revision of one review: the task's current change set. */
export interface ChangeSource {
  key: string;
  summary: ReviewSummary;
  revisionId: string;
}

/** One worker's version of one file inside one review revision. */
export interface FileChange {
  id: string;
  review: Review;
  revisionId: string;
  file: ReviewFile;
  worker: string;
}

export interface ChangedFileRow {
  path: string;
  additions: number;
  deletions: number;
  /** Changes whose line counts could not be computed (binary, oversized, unreadable). */
  uncounted: number;
  changes: FileChange[];
}

/**
 * The reviews the Changes tab and the changes tag count. A project chat counts only the reviews
 * it owns (`chatId` is the chat's first run, kept across resumes and app restarts), so workers it
 * dispatched count here and nowhere else, and a review with no owning chat counts in no chat.
 * Worker and relay views keep the project's whole list.
 */
export function changesReviews<T extends Pick<ReviewSummary, "chatId">>(
  reviews: readonly T[],
  chat: { kind?: string | undefined; run?: { id: string } | null | undefined } | undefined,
  workerId: string | undefined,
): readonly T[] {
  if (workerId || chat?.kind === "relay") return reviews;
  const chatId = chat?.run?.id;
  return chatId ? reviews.filter((review) => review.chatId === chatId) : [];
}

type ChangesChat = Parameters<typeof changesReviews>[1];
/** `changesReviews`, kept stable while the reviews and the chat's identity are unchanged. */
export function useChangesReviews(
  reviews: readonly ReviewSummary[],
  chat: ChangesChat,
  workerId: string | undefined,
): readonly ReviewSummary[] {
  const kind = chat?.kind;
  const id = chat?.run?.id;
  return useMemo(
    () => changesReviews(reviews, { kind, run: id ? { id } : null }, workerId),
    [reviews, kind, id, workerId],
  );
}

/**
 * Each review's latest revision already holds that task's whole diff from its base, so older
 * revisions would only repeat the same files. Revisions are immutable, so the key never goes stale.
 */
export function changeSources(reviews: readonly ReviewSummary[]): ChangeSource[] {
  return reviews.flatMap((summary) => {
    const latest = summary.revisions.at(-1);
    if (!latest || latest.fileCount === 0) return [];
    return [
      {
        key: JSON.stringify([
          summary.projectId ?? null,
          summary.databaseEpoch ?? null,
          summary.id,
          latest.id,
        ]),
        summary,
        revisionId: latest.id,
      },
    ];
  });
}

/** Groups every loaded revision's files by path; distinct worker versions stay separate changes. */
export function changedFileRows(
  loaded: readonly { review: Review; revisionId: string }[],
): ChangedFileRow[] {
  const rows = new Map<string, ChangedFileRow>();
  for (const { review, revisionId } of loaded) {
    const revision = review.revisions.find((item) => item.id === revisionId);
    for (const file of revision?.files ?? []) {
      const row = rows.get(file.path) ?? {
        path: file.path,
        additions: 0,
        deletions: 0,
        uncounted: 0,
        changes: [],
      };
      if (file.additions === undefined || file.deletions === undefined) row.uncounted += 1;
      else {
        row.additions += file.additions;
        row.deletions += file.deletions;
      }
      row.changes.push({
        id: `${review.id}:${revisionId}:${file.key}`,
        review,
        revisionId,
        file,
        worker: `${review.workers.find((worker) => worker.runId === file.runId)?.label ?? file.runId}${
          review.exploratory ? " (exploratory, never merged)" : ""
        }`,
      });
      rows.set(file.path, row);
    }
  }
  return [...rows.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export function pathParts(path: string): { directory: string; name: string } {
  const slash = path.lastIndexOf("/");
  return { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

const lines = (count: number, verb: string) => `${count} ${count === 1 ? "line" : "lines"} ${verb}`;

/** Screen-reader name for a row heading; the visible +N and −N are symbols only. */
export function changedFileLabel(row: ChangedFileRow): string {
  const counted = row.changes.length - row.uncounted;
  const parts = [row.path];
  if (counted) parts.push(lines(row.additions, "added"), lines(row.deletions, "removed"));
  if (row.uncounted) parts.push("line counts unavailable");
  return parts.join(", ");
}

export interface ChangeTotals {
  files: number;
  additions: number;
  deletions: number;
  /** Whether any change has line counts; otherwise the line totals mean nothing. */
  counted: boolean;
  /** Files with at least one change whose line counts could not be computed. */
  uncountedFiles: number;
}

/** The conversation's whole change set, as the Changes tab lists it: one file per path. */
export function changeTotals(rows: readonly ChangedFileRow[]): ChangeTotals {
  let additions = 0;
  let deletions = 0;
  let counted = false;
  let uncountedFiles = 0;
  for (const row of rows) {
    additions += row.additions;
    deletions += row.deletions;
    if (row.changes.length > row.uncounted) counted = true;
    if (row.uncounted) uncountedFiles += 1;
  }
  return { files: rows.length, additions, deletions, counted, uncountedFiles };
}

export const fileCount = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;

/** Accessible name of the chat's changes tag; the visible +N and −N are symbols only. */
export function changesTagLabel(totals: ChangeTotals): string {
  const parts = [fileCount(totals.files)];
  if (totals.counted)
    parts.push(lines(totals.additions, "added"), lines(totals.deletions, "removed"));
  if (totals.uncountedFiles)
    parts.push(`line counts unavailable for ${fileCount(totals.uncountedFiles)}`);
  return `View changes: ${parts.join(", ")}`;
}

type Entry = { review: Review } | { error: string } | { pending: true };
export interface ChangedFilesState {
  entries: ReadonlyMap<string, Entry>;
  open: ReadonlySet<string>;
}

/**
 * Reads each source's latest revision with line counts, at most `limit` at a time, and keeps
 * the expanded rows. It outlives the Changes tab so switching tabs neither re-reads nor collapses.
 */
export class ChangedFilesStore {
  private state: ChangedFilesState = { entries: new Map(), open: new Set() };
  private readonly listeners = new Set<() => void>();
  private wanted = new Map<string, { project: string; source: ChangeSource }>();
  private running = 0;
  private disposed = false;
  constructor(
    private readonly api: Pick<ApplicationClient, "readReview">,
    private readonly limit = 4,
  ) {}
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = () => this.state;
  dispose(): void {
    this.disposed = true;
    this.wanted.clear();
  }
  private set(next: Partial<ChangedFilesState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }
  /** Keeps only the given sources and reads any that are missing. */
  sync(project: string, sources: readonly ChangeSource[]): void {
    if (this.disposed) return;
    this.wanted = new Map(sources.map((source) => [source.key, { project, source }]));
    const entries = new Map(
      [...this.state.entries].filter(([key, entry]) => this.wanted.has(key) || "pending" in entry),
    );
    if (entries.size !== this.state.entries.size) this.set({ entries });
    this.pump();
  }
  /** Clears failed reads so the next pump reads them again. */
  retry(): void {
    const entries = new Map([...this.state.entries].filter(([, entry]) => !("error" in entry)));
    this.set({ entries });
    this.pump();
  }
  toggle(path: string, open: boolean): void {
    const next = new Set(this.state.open);
    if (open) next.add(path);
    else next.delete(path);
    this.set({ open: next });
  }
  private pump(): void {
    for (const [key, { project, source }] of this.wanted) {
      if (this.running >= this.limit) return;
      if (this.state.entries.has(key)) continue;
      this.running += 1;
      this.set({ entries: new Map(this.state.entries).set(key, { pending: true }) });
      void this.read(project, source).then((entry) => {
        this.running -= 1;
        const entries = new Map(this.state.entries);
        if (this.wanted.has(key)) entries.set(key, entry);
        else entries.delete(key);
        this.set({ entries });
        this.pump();
      });
    }
  }
  private async read(project: string, { summary, revisionId }: ChangeSource): Promise<Entry> {
    try {
      const review = await this.api.readReview({
        project: project || summary.project,
        ...(summary.projectId === undefined || summary.databaseEpoch === undefined
          ? {}
          : { projectId: summary.projectId, databaseEpoch: summary.databaseEpoch }),
        reviewId: summary.id,
        revisionId,
        requestId: randomId(),
      });
      return { review };
    } catch (cause) {
      return { error: errorMessage(cause) };
    }
  }
}

/**
 * The rows the Changes tab lists for `reviews`, read through the shared `store` while `active`.
 * The Changes tab and the chat's changes tag both read here, so their counts always agree.
 */
export function useChangedFileRows(
  store: ChangedFilesStore,
  reviews: readonly ReviewSummary[],
  project: string,
  active: boolean,
) {
  const sources = useMemo(() => changeSources(reviews), [reviews]);
  const identity = sources.map((source) => source.key).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: Source keys are the identity; summaries change on every capture.
  useEffect(() => {
    if (active) store.sync(project, sources);
  }, [store, project, identity, active]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const rows = useMemo(
    () =>
      changedFileRows(
        sources.flatMap((source) => {
          const entry = state.entries.get(source.key);
          return entry && "review" in entry
            ? [{ review: entry.review, revisionId: source.revisionId }]
            : [];
        }),
      ),
    [sources, state.entries],
  );
  const entries = sources.map((source) => state.entries.get(source.key));
  return {
    rows,
    open: state.open,
    loading: entries.some((entry) => !entry || "pending" in entry),
    errors: entries.flatMap((entry) => (entry && "error" in entry ? [entry.error] : [])),
  };
}

/**
 * One ChangedFilesStore per session panel, so a chat's Changes tab and its changes tag share
 * reads and expanded rows. Stores of panels that are no longer retained are disposed.
 */
export class ChangedFilesStores {
  private readonly stores = new Map<string, ChangedFilesStore>();
  private disposed = false;
  constructor(private readonly api: Pick<ApplicationClient, "readReview">) {}
  get(identity: string): ChangedFilesStore {
    let store = this.stores.get(identity);
    if (!store) {
      store = new ChangedFilesStore(this.api);
      if (this.disposed) store.dispose();
      else this.stores.set(identity, store);
    }
    return store;
  }
  /** Disposes every store whose panel identity is not in `identities`. */
  retain(identities: Iterable<string>): void {
    const live = new Set(identities);
    for (const [identity, store] of this.stores)
      if (!live.has(identity)) {
        store.dispose();
        this.stores.delete(identity);
      }
  }
  dispose(): void {
    this.disposed = true;
    this.retain([]);
  }
}
