import type { DetailFrame } from "./details.js";
import type { DesktopRun, Snapshot } from "./index.js";
import { loadedProjects } from "./index.js";

/**
 * Run lists grow with project history, so a live frame carries only the records that changed
 * since the previous live frame. A full read carries every record and the keys later frames
 * refer to. Positions, not app revisions, decide whether a receiver can apply a patch.
 */
export interface RunDeltaFull {
  /** Encoder instance. Keys and positions of another instance are meaningless. */
  id: string;
  /** Position of this observation in the encoder's sequence. */
  at: number;
  /** Ordered record keys per run list. A patch names only the lists whose order changed. */
  order: Record<string, string[]>;
}
export interface RunDeltaPatch extends RunDeltaFull {
  /** The receiver needs a base at or after this position. */
  from: number;
  changed: [key: string, run: DesktopRun][];
  /** Side values that changed, each replaced whole. */
  values: Record<string, unknown>;
}
export type RunDelta = RunDeltaFull | RunDeltaPatch;

interface RunDeltaInput {
  lists: {
    name: string;
    runs: readonly DesktopRun[];
    /** Records sharing a scope and run ID are one record in every list. */
    scope(run: DesktopRun): string;
  }[];
  values: Record<string, unknown>;
}

/** What a receiver holds after a full read or an applied patch. */
export interface RunDeltaBase {
  id: string;
  at: number;
  order: Record<string, readonly string[]>;
  lists: Record<string, DesktopRun[]>;
  values: Record<string, unknown>;
}

interface Tracked {
  text: string;
  mark: number;
}

/** One per stream. Reads and live frames may interleave in any order. */
export class RunDeltaEncoder {
  private readonly entries = new Map<string, Tracked & { key: string; run: DesktopRun }>();
  private readonly orders = new Map<string, Tracked & { keys: string[] }>();
  private readonly values = new Map<string, Tracked & { value: unknown }>();
  private counter = 0;
  private keys = 0;
  /** Position every receiver of the next patch is assumed to have reached. */
  private cursor: number | undefined;

  constructor(
    private readonly id: string,
    /** Largest patch worth sending, in characters. A larger one becomes a request to reread. */
    private readonly budget: number,
  ) {}

  read(input: RunDeltaInput): RunDeltaFull {
    const at = this.observe(input);
    this.cursor ??= at;
    return {
      id: this.id,
      at,
      order: Object.fromEntries([...this.orders].map(([name, order]) => [name, order.keys])),
    };
  }

  patch(input: RunDeltaInput): RunDeltaPatch {
    const at = this.observe(input);
    const from = this.cursor;
    this.cursor = at;
    // An empty patch from its own position is decodable by nobody: every receiver rereads.
    const reread: RunDeltaPatch = { id: this.id, at, from: at, changed: [], order: {}, values: {} };
    if (from === undefined) return reread;
    const patch: RunDeltaPatch = { id: this.id, at, from, changed: [], order: {}, values: {} };
    let size = 0;
    for (const entry of this.entries.values()) {
      if (entry.mark <= from) continue;
      patch.changed.push([entry.key, entry.run]);
      size += entry.text.length;
    }
    for (const [name, order] of this.orders) {
      if (order.mark <= from) continue;
      patch.order[name] = order.keys;
      size += order.text.length;
    }
    for (const [name, value] of this.values) {
      if (value.mark <= from) continue;
      patch.values[name] = value.value;
      size += value.text.length;
    }
    return size > this.budget ? reread : patch;
  }

  private observe(input: RunDeltaInput): number {
    const mark = ++this.counter;
    const seen = new Map<string, string>();
    const lists = new Set<string>();
    for (const list of input.lists) {
      lists.add(list.name);
      const keys: string[] = [];
      for (const run of list.runs) {
        const text = JSON.stringify(run);
        const record = `${list.scope(run)}\n${run.record.id}`;
        let identity = record;
        // A record may repeat across lists. Copies that differ keep separate keys.
        for (let copy = 2; seen.has(identity) && seen.get(identity) !== text; copy++)
          identity = `${record}\n${copy}`;
        seen.set(identity, text);
        let entry = this.entries.get(identity);
        if (!entry) {
          entry = { key: (this.keys++).toString(36), text, mark, run };
          this.entries.set(identity, entry);
        } else if (entry.text !== text) {
          entry.text = text;
          entry.mark = mark;
        }
        entry.run = run;
        keys.push(entry.key);
      }
      const text = keys.join(" ");
      if (this.orders.get(list.name)?.text !== text)
        this.orders.set(list.name, { keys, text, mark });
    }
    // A record or list that returns later is new again, so no receiver needs a dropped one.
    for (const identity of this.entries.keys())
      if (!seen.has(identity)) this.entries.delete(identity);
    for (const name of this.orders.keys()) if (!lists.has(name)) this.orders.delete(name);
    for (const [name, value] of Object.entries(input.values)) {
      const text = JSON.stringify(value);
      const previous = this.values.get(name);
      if (previous?.text === text) previous.value = value;
      else this.values.set(name, { text, mark, value });
    }
    for (const name of this.values.keys())
      if (!Object.hasOwn(input.values, name)) this.values.delete(name);
    return mark;
  }
}

/** `present` names the lists and values of the frame; a patch carries no content in them. */
function expand(
  base: RunDeltaBase | undefined,
  delta: RunDelta,
  present: Pick<RunDeltaBase, "lists" | "values">,
): RunDeltaBase | "stale" | "gap" {
  if (base?.id === delta.id && delta.at <= base.at) return "stale";
  if (!("from" in delta)) {
    const order: RunDeltaBase["order"] = {};
    for (const [name, runs] of Object.entries(present.lists)) {
      const keys = delta.order[name];
      if (keys?.length !== runs.length) return "gap";
      order[name] = keys;
    }
    return { id: delta.id, at: delta.at, order, lists: present.lists, values: present.values };
  }
  if (base?.id !== delta.id || delta.from > base.at) return "gap";
  const changed = new Map(delta.changed);
  let pool: Map<string, DesktopRun> | undefined;
  const order: RunDeltaBase["order"] = {};
  const lists: RunDeltaBase["lists"] = {};
  for (const name of Object.keys(present.lists)) {
    const moved = delta.order[name];
    const keys = moved ?? base.order[name];
    const previous = base.lists[name];
    if (!keys || (!moved && !previous)) return "gap";
    let runs = previous;
    if (moved) {
      if (!pool) {
        pool = new Map();
        for (const [list, entries] of Object.entries(base.lists))
          for (const [index, run] of entries.entries()) {
            const key = base.order[list]?.[index];
            if (key !== undefined) pool.set(key, run);
          }
        for (const [key, run] of changed) pool.set(key, run);
      }
      runs = [];
      for (const key of moved) {
        const run = pool.get(key);
        if (!run) return "gap";
        runs.push(run);
      }
    } else if (previous && keys.some((key) => changed.has(key))) {
      // Unchanged lists keep their array, so consumers can skip work by identity.
      runs = previous.map((run, index) => changed.get(keys[index] ?? "") ?? run);
    }
    if (!runs) return "gap";
    order[name] = keys;
    lists[name] = runs;
  }
  const values: RunDeltaBase["values"] = {};
  for (const name of Object.keys(present.values)) {
    const source = Object.hasOwn(delta.values, name) ? delta.values : base.values;
    if (!Object.hasOwn(source, name)) return "gap";
    values[name] = source[name];
  }
  return { id: delta.id, at: delta.at, order, lists, values };
}

const RUNS = "runs";
const projectRuns = (id: string) => `project:${id}`;
const projectIds = (id: string) => `ids:${id}`;

function snapshotInput(snapshot: Snapshot): RunDeltaInput {
  const projects = loadedProjects(snapshot);
  return {
    lists: [
      // The app's own runs are Relay's workers; a project's runs are listed by project.
      { name: RUNS, runs: snapshot.runs, scope: () => "relay" },
      ...projects.flatMap((project) =>
        project.workerSummaries
          ? [
              {
                name: projectRuns(project.id),
                runs: project.workerSummaries,
                scope: () => project.id,
              },
            ]
          : [],
      ),
    ],
    values: Object.fromEntries(
      projects.map((project) => [projectIds(project.id), project.workerIds]),
    ),
  };
}

function snapshotPresent(snapshot: Snapshot): Pick<RunDeltaBase, "lists" | "values"> {
  const input = snapshotInput(snapshot);
  return {
    lists: Object.fromEntries(input.lists.map((list) => [list.name, [...list.runs]])),
    values: input.values,
  };
}

/** Tags a full app summary so later live frames can build on it. */
export function encodeSnapshotRead(encoder: RunDeltaEncoder, snapshot: Snapshot): Snapshot {
  return { ...snapshot, runDelta: encoder.read(snapshotInput(snapshot)) };
}

/** Replaces the run lists of a live app summary with what changed since the previous one. */
export function encodeSnapshotUpdate(encoder: RunDeltaEncoder, snapshot: Snapshot): Snapshot {
  const runDelta = encoder.patch(snapshotInput(snapshot));
  return {
    ...snapshot,
    runs: [],
    ...(snapshot.knownProjects
      ? {
          knownProjects: snapshot.knownProjects.map((entry) =>
            entry.loaded
              ? {
                  ...entry,
                  loaded: {
                    ...entry.loaded,
                    workerIds: [],
                    ...(entry.loaded.workerSummaries ? { workerSummaries: [] } : {}),
                  },
                }
              : entry,
          ),
        }
      : {}),
    runDelta,
  };
}

/**
 * Restores complete run lists. An untagged snapshot is already complete and leaves the base
 * alone. "gap" means the frame cannot be applied and a full read is needed.
 */
export function expandSnapshot(
  base: RunDeltaBase | undefined,
  frame: Snapshot,
): { snapshot: Snapshot; base: RunDeltaBase | undefined } | "stale" | "gap" {
  const { runDelta, ...snapshot } = frame;
  if (!runDelta) return { snapshot: frame, base };
  const next = expand(base, runDelta, snapshotPresent(snapshot));
  if (!("from" in runDelta)) return { snapshot, base: typeof next === "string" ? base : next };
  if (typeof next === "string") return next;
  return {
    base: next,
    snapshot: {
      ...snapshot,
      runs: next.lists[RUNS] ?? [],
      ...(snapshot.knownProjects
        ? {
            knownProjects: snapshot.knownProjects.map((entry) =>
              entry.loaded && entry.instanceId
                ? {
                    ...entry,
                    loaded: {
                      ...entry.loaded,
                      workerIds: next.values[projectIds(entry.instanceId)] as string[],
                      ...(entry.loaded.workerSummaries
                        ? { workerSummaries: next.lists[projectRuns(entry.instanceId)] ?? [] }
                        : {}),
                    },
                  }
                : entry,
            ),
          }
        : {}),
    },
  };
}

// Conversation and target details stay bounded by their own windows; only projects grow.
const detailInput = (runs: readonly DesktopRun[]): RunDeltaInput => ({
  lists: [{ name: RUNS, runs, scope: () => "" }],
  values: {},
});

/** Tags a full project detail read so later live frames can build on it. */
export function encodeDetailRead(encoder: RunDeltaEncoder, frame: DetailFrame): DetailFrame {
  if (frame.closed || frame.payload.kind !== "project") return frame;
  const runDelta = encoder.read(detailInput(frame.payload.runs));
  return { ...frame, payload: { ...frame.payload, runDelta } };
}

/** Replaces the runs of a live project detail frame with what changed since the previous one. */
export function encodeDetailUpdate(encoder: RunDeltaEncoder, frame: DetailFrame): DetailFrame {
  if (frame.closed || frame.payload.kind !== "project") return frame;
  const runDelta = encoder.patch(detailInput(frame.payload.runs));
  return { ...frame, payload: { ...frame.payload, runs: [], runDelta } };
}

/** The detail counterpart of `expandSnapshot`. */
export function expandDetail(
  base: RunDeltaBase | undefined,
  frame: DetailFrame,
): { frame: DetailFrame; base: RunDeltaBase | undefined } | "stale" | "gap" {
  if (frame.closed || frame.payload.kind !== "project" || !frame.payload.runDelta)
    return { frame, base };
  const { runDelta, ...payload } = frame.payload;
  const next = expand(base, runDelta, { lists: { [RUNS]: payload.runs }, values: {} });
  if (!("from" in runDelta))
    return { frame: { ...frame, payload }, base: typeof next === "string" ? base : next };
  if (typeof next === "string") return next;
  return { base: next, frame: { ...frame, payload: { ...payload, runs: next.lists[RUNS] ?? [] } } };
}
