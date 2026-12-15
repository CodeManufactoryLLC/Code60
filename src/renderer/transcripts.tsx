import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { ApplicationClient, DesktopRun } from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { Button as AppButton } from "./carbon/button.js";
import type { PluginProject } from "./plugins/index.js";
import { ScopeLifetime } from "./scope-lifetime.js";

export interface TranscriptState {
  events: Readonly<Record<string, readonly RunEvent[]>>;
  errors: Readonly<Record<string, string>>;
  pending: number;
}

/** Saved transcripts a cache keeps beyond those the shown page needs, most recently read first. */
const RECENT_TRANSCRIPTS = 20;

/** One project owns its cache. Disposing it prevents queued reads and stale publications. */
export class TranscriptCache extends ScopeLifetime {
  private state: TranscriptState = { events: {}, errors: {}, pending: 0 };
  private listeners = new Set<() => void>();
  private requests = new Map<string, Promise<void>>();
  private versions = new Map<string, string>();
  /** Every run this cache holds, least recently requested first. */
  private recency = new Set<string>();
  /** What `retain` last asked to keep; absent, the cache keeps every transcript it reads. */
  private kept: { needed: ReadonlySet<string>; recent: number } | undefined;
  private batch: Promise<void> = Promise.resolve();
  constructor(
    private api: Pick<ApplicationClient, "action">,
    identity = "transcripts",
  ) {
    super(identity);
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(next: TranscriptState) {
    if (!this.capture()()) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
  override dispose() {
    super.dispose();
    this.requests.clear();
    this.versions.clear();
    this.recency.clear();
    this.kept = undefined;
    this.state = { events: {}, errors: {}, pending: 0 };
  }
  /**
   * Keeps the transcripts in `needed` and the `recent` others requested last, and forgets the
   * rest, so a page that listed every run does not leave them all in memory once it is left.
   * Reads already queued are trimmed the same way when they finish. A forgotten run is read again
   * when a page asks for it.
   */
  retain(needed: Iterable<string>, recent = RECENT_TRANSCRIPTS) {
    this.kept = { needed: new Set(needed), recent };
    this.trim();
  }
  private trim() {
    if (!this.kept) return;
    const { needed, recent } = this.kept;
    const others = [...this.recency].filter((id) => !needed.has(id));
    const drop = new Set(others.slice(0, Math.max(0, others.length - recent)));
    if (!drop.size) return;
    const events = { ...this.state.events };
    const errors = { ...this.state.errors };
    for (const id of drop) {
      this.recency.delete(id);
      this.versions.delete(id);
      delete events[id];
      delete errors[id];
    }
    this.publish({ ...this.state, events, errors });
  }
  /** Each run names the open project that holds it when known, so a read reaches any project. */
  load(
    runs: readonly { id: string; version: string; projectId?: string }[],
    retry = false,
  ): Promise<void> {
    // Snapshot updates can request another manifest while a read batch is running.
    // Serialize batches so all callers share the same four-request limit.
    const current = this.capture();
    const next = this.batch.then(() =>
      current() ? this.loadBatch(runs, retry, current) : undefined,
    );
    this.batch = next.catch(() => {});
    return next;
  }
  private async loadBatch(
    runs: readonly { id: string; version: string; projectId?: string }[],
    retry: boolean,
    current: () => boolean,
  ) {
    for (const { id } of runs) {
      this.recency.delete(id);
      this.recency.add(id);
    }
    const queue = [...runs];
    const worker = async () => {
      while (current() && queue.length) {
        const run = queue.shift();
        if (!run) return;
        await this.read(run.id, run.version, retry, current, run.projectId);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
    if (current()) this.trim();
  }
  private read(
    id: string,
    version: string,
    retry: boolean,
    current: () => boolean,
    projectId?: string,
  ): Promise<void> {
    const pending = this.requests.get(id);
    if (pending)
      return pending.then(() =>
        current() && this.versions.get(id) !== version
          ? this.read(id, version, retry, current, projectId)
          : undefined,
      );
    if (this.versions.get(id) === version && (!retry || !this.state.errors[id]))
      return Promise.resolve();
    this.versions.set(id, version);
    // A run trimmed while it waited in the queue is held again, so the next trim can forget it.
    this.recency.add(id);
    const errors = { ...this.state.errors };
    delete errors[id];
    this.publish({ ...this.state, errors, pending: this.state.pending + 1 });
    const request = this.api
      .action({ type: "events", id, ...(projectId ? { projectId } : {}) })
      .then((result) => {
        // A run `retain` forgot while its read was out stays forgotten.
        if (!current() || this.versions.get(id) !== version) return;
        if (!Array.isArray(result)) throw new Error("Could not load the saved transcript.");
        this.publish({ ...this.state, events: { ...this.state.events, [id]: result } });
      })
      .catch(() => {
        if (!current() || this.versions.get(id) !== version) return;
        this.publish({
          ...this.state,
          errors: {
            ...this.state.errors,
            [id]: "Saved transcript could not be read. It may be missing or corrupt.",
          },
        });
      })
      .finally(() => {
        if (!current()) return;
        this.requests.delete(id);
        this.publish({ ...this.state, pending: Math.max(0, this.state.pending - 1) });
      });
    this.requests.set(id, request);
    return request;
  }
}

/** Destinations that show every saved transcript in the project. */
const allTranscriptPages: ReadonlySet<string> = new Set([
  "messages",
  "events",
  "episodic-memory",
  "mission-control",
]);

/**
 * Which saved transcripts a destination reads: Chat reads only the selected conversation, the
 * history pages read every run, and every other destination reads none. Saved transcripts can be
 * megabytes, so a page that does not show them must not load them.
 */
export function transcriptReads(page: string): "all" | "selected" | "none" {
  if (page === "chat") return "selected";
  return allTranscriptPages.has(page) ? "all" : "none";
}

/**
 * Pages that read every loaded project's transcripts, not only the shown project's: Events and
 * Messages list them all, and the Memory Tester extracts from any loaded project.
 */
export function everyProjectHistory(page: string): boolean {
  return page === "events" || page === "messages" || page === "episodic-memory";
}

/** The runs, live runs and streamed events of every loaded project but the shown one. */
export function otherProjectHistory(
  state:
    | {
        projectViews?:
          | Readonly<
              Record<
                string,
                {
                  runs: readonly DesktopRun[];
                  events: Record<string, readonly RunEvent[]>;
                  detail?: { liveIds: readonly string[] } | undefined;
                }
              >
            >
          | undefined;
      }
    | undefined,
  shown: string | null | undefined,
): {
  runs: DesktopRun[];
  liveIds: string[];
  events: Record<string, readonly RunEvent[]>;
} {
  const runs: DesktopRun[] = [];
  const liveIds: string[] = [];
  const events: Record<string, readonly RunEvent[]> = {};
  for (const [projectId, view] of Object.entries(state?.projectViews ?? {})) {
    if (projectId === shown) continue;
    for (const run of view.runs) if (!run.relay) runs.push({ projectId, ...run });
    liveIds.push(...(view.detail?.liveIds ?? []));
    Object.assign(events, view.events);
  }
  return { runs, liveIds, events };
}

const emptyEvents: Readonly<Record<string, readonly RunEvent[]>> = {};

/**
 * The streamed events of runs that stopped being live and whose saved transcript is not read
 * yet. A live run's streamed events are remembered; a remembered run is let go once the cache
 * holds its transcript or a read error, or when no read of it is coming (`reading` lacks it).
 * Returns `previous` itself when nothing changed, so memoized views are not rebuilt.
 */
export function handedOff(
  previous: Readonly<Record<string, readonly RunEvent[]>>,
  streamed: Readonly<Record<string, readonly RunEvent[]>>,
  liveIds: readonly string[],
  reading: ReadonlySet<string>,
  saved: Pick<TranscriptState, "events" | "errors">,
): Readonly<Record<string, readonly RunEvent[]>> {
  const next: Record<string, readonly RunEvent[]> = {};
  const live = new Set(liveIds);
  for (const [id, events] of Object.entries(previous))
    if (live.has(id)) next[id] = streamed[id] ?? events;
    else if (reading.has(id) && !saved.events[id] && !saved.errors[id]) next[id] = events;
  for (const id of liveIds) {
    const events = streamed[id];
    if (events) next[id] = events;
  }
  const before = Object.keys(previous);
  const after = Object.keys(next);
  return before.length === after.length && after.every((id) => previous[id] === next[id])
    ? previous
    : next;
}

const emptyRuns: DesktopRun[] = [];
const emptyIds: string[] = [];
export function useTranscripts(
  api: Pick<ApplicationClient, "action">,
  scope: string,
  active: boolean,
  runs: readonly DesktopRun[] = emptyRuns,
  liveIds: readonly string[] = emptyIds,
  streamed: Readonly<Record<string, readonly RunEvent[]>> = emptyEvents,
  ownerCache?: TranscriptCache,
) {
  const cache = useMemo(
    () => ownerCache ?? new TranscriptCache(api, scope),
    [api, scope, ownerCache],
  );
  const state = useSyncExternalStore(cache.subscribe, cache.snapshot);
  // The log changes when a recorded run advances a turn, ends, or resumes.
  const manifest = JSON.stringify(
    runs
      .filter((run) => !liveIds.includes(run.record.id))
      .map(({ record, projectId }) => ({
        id: record.id,
        version: `${record.status}:${record.turns}:${record.endedAt ?? ""}`,
        ...(projectId ? { projectId } : {}),
      })),
  );
  useLayoutEffect(() => {
    cache.activate();
    return ownerCache ? undefined : () => cache.dispose();
  }, [cache, ownerCache]);
  // The saved transcripts this page reads, so the cache keeps them and forgets the rest.
  const reading = useMemo(
    () => new Set<string>(active ? JSON.parse(manifest).map((run: { id: string }) => run.id) : []),
    [manifest, active],
  );
  useEffect(() => {
    // A page that shows no saved transcripts keeps only the recently read ones.
    cache.retain(reading);
    if (active) void cache.load(JSON.parse(manifest));
  }, [cache, manifest, active, reading]);
  // The project stream drops a run's events once it stops being live; they stay shown here until
  // its saved transcript is read, so a worker that just finished does not flash empty.
  const handoff = useRef<Readonly<Record<string, readonly RunEvent[]>>>({});
  handoff.current = handedOff(handoff.current, streamed, liveIds, reading, state);
  const held = handoff.current;
  const events = useMemo(
    () => ({
      ...held,
      ...streamed,
      ...state.events,
      ...Object.fromEntries(liveIds.map((id) => [id, streamed[id] ?? []])),
    }),
    [held, streamed, state.events, liveIds],
  );
  return {
    ...state,
    events,
    read: async () => {
      await cache.load(JSON.parse(manifest));
      return {
        ...held,
        ...streamed,
        ...cache.snapshot().events,
        ...Object.fromEntries(liveIds.map((id) => [id, streamed[id] ?? []])),
      };
    },
    retry: () => {
      void cache.load(JSON.parse(manifest), true);
    },
  };
}
export type Transcripts = ReturnType<typeof useTranscripts>;

/** A run a history page lists, named by its project. */
export interface HistoryRun {
  record: { id: string; agent: string };
  /** The folder name of the run's project. */
  project?: string;
}

/** What Events and Messages show: every project's runs, or one project's. */
export interface HistoryPageProps {
  runs: readonly HistoryRun[];
  data: Transcripts;
  /** Every known project, for the project filter. */
  projects: readonly PluginProject[];
  /** A listed project's stored ID, or `ALL_PROJECTS`. */
  filter: string;
  workspace: string;
  onFilter(value: string): void;
}

export function TranscriptNotice({ data }: { data: Transcripts }) {
  const failures = Object.entries(data.errors);
  return (
    <>
      {data.pending > 0 && <p role="status">Loading saved transcripts…</p>}
      {failures.length > 0 && (
        <div className="transcript-errors" role="alert">
          <details>
            <summary>{failures.length} transcripts unavailable. Results are incomplete.</summary>
            <ul>
              {failures.map(([id, error]) => (
                <li key={id}>
                  <code>{id}</code>: {error}
                </li>
              ))}
            </ul>
          </details>
          <AppButton type="button" onClick={data.retry}>
            Retry reads
          </AppButton>
        </div>
      )}
    </>
  );
}
