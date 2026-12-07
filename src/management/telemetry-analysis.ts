import type { DevTelemetryErrorRecord, DevTelemetryRecord } from "../contracts/index.js";

/**
 * Pure analysis of contributor dev telemetry records (SEC-3.3) for `code60 telemetry`. Every
 * function takes parsed records and returns plain data, so output stays testable and the CLI
 * only formats.
 */
export interface TelemetryFilter {
  sinceMs?: number | undefined;
  /** Record name prefix, such as `git.` or `gateway.operation`. */
  name?: string | undefined;
  /** `key=value` pairs matched against attributes and context, as strings. */
  where?: readonly (readonly [string, string])[] | undefined;
  runId?: string | undefined;
}

export function parseTelemetryLines(text: string): {
  records: DevTelemetryRecord[];
  malformed: number;
} {
  const records: DevTelemetryRecord[] = [];
  let malformed = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as Partial<DevTelemetryRecord>;
      if (
        value?.v === 1 &&
        typeof value.name === "string" &&
        typeof value.kind === "string" &&
        typeof value.ts === "string"
      )
        records.push(value as DevTelemetryRecord);
      else malformed++;
    } catch {
      malformed++;
    }
  }
  return { records, malformed };
}

const lookup = (record: DevTelemetryRecord, key: string): unknown =>
  record.attrs?.[key] ??
  (record.ctx as Record<string, unknown> | undefined)?.[key] ??
  (record as unknown as Record<string, unknown>)[key];

export function filterRecords(
  records: readonly DevTelemetryRecord[],
  filter: TelemetryFilter,
): DevTelemetryRecord[] {
  return records.filter((record) => {
    if (filter.sinceMs !== undefined && Date.parse(record.ts) < filter.sinceMs) return false;
    if (filter.name && !record.name.startsWith(filter.name)) return false;
    if (filter.runId && record.ctx?.runId !== filter.runId) return false;
    for (const [key, expected] of filter.where ?? []) {
      const actual = lookup(record, key);
      const text = typeof actual === "string" ? actual : JSON.stringify(actual);
      if (text !== expected) return false;
    }
    return true;
  });
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

const round = (value: number) => Math.round(value * 10) / 10;

/** The first stack frame inside the repository, which is where a fix usually starts. */
export function repoFrame(stack: string | undefined): string | undefined {
  for (const line of stack?.split("\n").slice(1) ?? []) {
    const match = /((?:src|scripts|test)\/[^\s():]+:\d+:\d+)/.exec(line);
    if (match && !line.includes("node_modules")) return match[1];
  }
  return undefined;
}

export interface ErrorGroup {
  fingerprint: string;
  name: string;
  errorName: string;
  message: string;
  frame: string | undefined;
  count: number;
  first: string;
  last: string;
  procs: string[];
  attrs: Record<string, unknown> | undefined;
  stack: string | undefined;
  cause: DevTelemetryErrorRecord | undefined;
  runIds: string[];
}

/** Error records and failed spans, grouped by where they come from. */
export function groupErrors(records: readonly DevTelemetryRecord[]): ErrorGroup[] {
  const groups = new Map<string, ErrorGroup>();
  for (const record of records) {
    if (!record.err || (record.kind !== "error" && record.outcome !== "failed")) continue;
    const frame = repoFrame(record.err.stack);
    const normalized = record.err.message.replace(/\d+/g, "N").slice(0, 120);
    const task = typeof record.attrs?.task === "string" ? `:${record.attrs.task}` : "";
    const fingerprint = `${record.name}${task}|${record.err.name}|${frame ?? normalized}`;
    let group = groups.get(fingerprint);
    if (!group) {
      group = {
        fingerprint,
        name: record.name + task,
        errorName: record.err.name,
        message: record.err.message,
        frame,
        count: 0,
        first: record.ts,
        last: record.ts,
        procs: [],
        attrs: record.attrs,
        stack: record.err.stack,
        cause: record.err.cause,
        runIds: [],
      };
      groups.set(fingerprint, group);
    }
    group.count++;
    if (record.ts < group.first) group.first = record.ts;
    if (record.ts > group.last) group.last = record.ts;
    if (!group.procs.includes(record.proc)) group.procs.push(record.proc);
    const runId = record.ctx?.runId;
    if (runId && !group.runIds.includes(runId) && group.runIds.length < 5) group.runIds.push(runId);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
}

/** What distinguishes spans that share a name, so `gateway.operation` splits by operation. */
export function spanKey(record: DevTelemetryRecord): string {
  const attrs = record.attrs ?? {};
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  switch (record.name) {
    case "gateway.operation":
      return `${record.name} ${text(attrs.operation) ?? "?"}`;
    case "renderer.operation":
      return `${record.name} ${text(attrs.operation) ?? "?"}`;
    case "http.request":
      return `${record.name} ${text(attrs.method) ?? ""} ${text(attrs.path) ?? ""}`.trim();
    case "acp.request":
      return `${record.name} ${text(attrs.method) ?? "?"}`;
    case "git.command":
      return `${record.name} ${Array.isArray(attrs.args) ? String(attrs.args[0]) : "?"}`;
    case "process.spawn": {
      const argv = Array.isArray(attrs.argv) ? String(attrs.argv[0] ?? "") : "";
      return `${record.name} ${argv.split(/[\\/]/).pop() ?? argv}`;
    }
    case "run.tool_call":
      return `${record.name} ${text(attrs.toolKind) ?? "?"}`;
    default:
      return record.name;
  }
}

export interface SpanStats {
  key: string;
  count: number;
  failed: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  totalMs: number;
  slowest: { ts: string; durMs: number; ctx?: DevTelemetryRecord["ctx"] | undefined };
}

export function spanStats(records: readonly DevTelemetryRecord[]): SpanStats[] {
  const byKey = new Map<string, DevTelemetryRecord[]>();
  for (const record of records) {
    if (record.durMs === undefined || record.kind !== "span") continue;
    // Stream lifetimes measure how long a page stayed open, not how slow anything was.
    if (record.name === "sse.disconnect" || record.name === "process.spawn") continue;
    const key = spanKey(record);
    const list = byKey.get(key) ?? [];
    list.push(record);
    byKey.set(key, list);
  }
  const stats: SpanStats[] = [];
  for (const [key, list] of byKey) {
    const durations = list.map((record) => record.durMs ?? 0).sort((a, b) => a - b);
    let slowest = list[0] as DevTelemetryRecord;
    for (const record of list) if ((record.durMs ?? 0) > (slowest.durMs ?? 0)) slowest = record;
    stats.push({
      key,
      count: list.length,
      failed: list.filter((record) => record.outcome === "failed").length,
      p50: round(percentile(durations, 0.5)),
      p95: round(percentile(durations, 0.95)),
      p99: round(percentile(durations, 0.99)),
      max: round(durations[durations.length - 1] ?? 0),
      totalMs: round(durations.reduce((sum, value) => sum + value, 0)),
      slowest: { ts: slowest.ts, durMs: round(slowest.durMs ?? 0), ctx: slowest.ctx },
    });
  }
  return stats.sort((a, b) => b.p95 - a.p95 || b.max - a.max);
}

export interface TelemetrySummary {
  window: { from: string | undefined; to: string | undefined; records: number };
  launches: string[];
  processes: Record<string, number>;
  errors: ErrorGroup[];
  slow: SpanStats[];
  eventLoop: { samples: number; worstP99Ms: number; worstMaxMs: number } | undefined;
  gc: { pauses: number; maxMs: number; totalMs: number };
  memory:
    | { startRss: number; peakRss: number; endRss: number; startHeap: number; endHeap: number }
    | undefined;
  cpu: { meanPercent: number; maxPercent: number } | undefined;
  longTasks: { count: number; maxMs: number };
  slowInteractions: { count: number; maxMs: number };
  dropped: number;
  attention: string[];
}

/** Spans slower than this at p95 deserve a look, by name prefix. */
const SLOW_P95_MS: readonly (readonly [string, number])[] = [
  ["renderer.operation", 1000],
  ["gateway.operation", 1000],
  ["http.request", 1000],
  ["git.command", 5000],
  ["acp.request session/new", 15000],
  ["acp.request initialize", 10000],
  ["store.append", 250],
  ["run.permission_wait", Number.POSITIVE_INFINITY],
  ["run.turn", Number.POSITIVE_INFINITY],
  ["run.tool_call", Number.POSITIVE_INFINITY],
  ["acp.request session/prompt", Number.POSITIVE_INFINITY],
];

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

export function summarize(records: readonly DevTelemetryRecord[]): TelemetrySummary {
  const sorted = [...records].sort((a, b) => a.ts.localeCompare(b.ts));
  const processes: Record<string, number> = {};
  const launches: string[] = [];
  for (const record of sorted) {
    processes[record.proc] = (processes[record.proc] ?? 0) + 1;
    if (!launches.includes(record.launch)) launches.push(record.launch);
  }
  const metric = (name: string) => sorted.filter((record) => record.name === name);
  const loop = metric("process.event_loop_delay");
  const memory = metric("process.memory");
  const cpu = metric("process.cpu");
  const gc = metric("process.gc_pause");
  const longTasks = metric("renderer.long_task");
  const interactions = metric("renderer.slow_interaction");
  const maxDur = (list: DevTelemetryRecord[]) =>
    round(list.reduce((max, record) => Math.max(max, record.durMs ?? 0), 0));
  const errors = groupErrors(sorted);
  const slow = spanStats(sorted);
  const summary: TelemetrySummary = {
    window: { from: sorted[0]?.ts, to: sorted[sorted.length - 1]?.ts, records: sorted.length },
    launches,
    processes,
    errors,
    slow,
    eventLoop: loop.length
      ? {
          samples: loop.length,
          worstP99Ms: Math.max(...loop.map((record) => record.value ?? 0)),
          worstMaxMs: Math.max(...loop.map((record) => Number(record.attrs?.max ?? 0))),
        }
      : undefined,
    gc: {
      pauses: gc.length,
      maxMs: maxDur(gc),
      totalMs: round(gc.reduce((sum, record) => sum + (record.durMs ?? 0), 0)),
    },
    memory: memory.length
      ? {
          startRss: memory[0]?.value ?? 0,
          peakRss: Math.max(...memory.map((record) => record.value ?? 0)),
          endRss: memory[memory.length - 1]?.value ?? 0,
          startHeap: Number(memory[0]?.attrs?.heapUsed ?? 0),
          endHeap: Number(memory[memory.length - 1]?.attrs?.heapUsed ?? 0),
        }
      : undefined,
    cpu: cpu.length
      ? {
          meanPercent: round(
            cpu.reduce((sum, record) => sum + (record.value ?? 0), 0) / cpu.length,
          ),
          maxPercent: Math.max(...cpu.map((record) => record.value ?? 0)),
        }
      : undefined,
    longTasks: { count: longTasks.length, maxMs: maxDur(longTasks) },
    slowInteractions: { count: interactions.length, maxMs: maxDur(interactions) },
    dropped: metric("telemetry.dropped").reduce((sum, record) => sum + (record.value ?? 0), 0),
    attention: [],
  };
  summary.attention = attention(summary);
  return summary;
}

/** The few things most worth an agent's time, most severe first. */
function attention(summary: TelemetrySummary): string[] {
  const items: string[] = [];
  for (const group of summary.errors.filter((item) => item.name.startsWith("process.")))
    items.push(
      `CRASH ${group.name}: ${group.errorName}: ${group.message.split("\n")[0]}${group.frame ? ` at ${group.frame}` : ""}`,
    );
  for (const group of summary.errors
    .filter((item) => !item.name.startsWith("process."))
    .slice(0, 5))
    items.push(
      `ERROR x${group.count} ${group.name}: ${group.errorName}: ${group.message.split("\n")[0]?.slice(0, 160)}${group.frame ? ` at ${group.frame}` : ""}`,
    );
  for (const stats of summary.slow) {
    if (stats.count >= 5 && stats.failed / stats.count >= 0.2)
      items.push(`FAILING ${stats.key}: ${stats.failed}/${stats.count} failed`);
    const limit = SLOW_P95_MS.find(([prefix]) => stats.key.startsWith(prefix))?.[1] ?? 2000;
    if (stats.p95 > limit)
      items.push(`SLOW ${stats.key}: p95 ${stats.p95} ms, max ${stats.max} ms over ${stats.count}`);
  }
  if (
    summary.eventLoop &&
    (summary.eventLoop.worstP99Ms > 100 || summary.eventLoop.worstMaxMs > 500)
  )
    items.push(
      `EVENT LOOP blocked: worst p99 ${summary.eventLoop.worstP99Ms} ms, worst max ${summary.eventLoop.worstMaxMs} ms`,
    );
  if (summary.gc.maxMs > 100)
    items.push(`GC pauses: ${summary.gc.pauses}, longest ${summary.gc.maxMs} ms`);
  const memory = summary.memory;
  if (
    memory &&
    memory.endHeap > memory.startHeap * 1.5 &&
    memory.endHeap - memory.startHeap > 200e6
  )
    items.push(
      `MEMORY heap grew ${mb(memory.startHeap)} → ${mb(memory.endHeap)}; check for a leak`,
    );
  if (summary.longTasks.count)
    items.push(
      `BROWSER long tasks: ${summary.longTasks.count}, longest ${summary.longTasks.maxMs} ms`,
    );
  if (summary.slowInteractions.count)
    items.push(
      `BROWSER slow interactions: ${summary.slowInteractions.count}, slowest ${summary.slowInteractions.maxMs} ms`,
    );
  if (summary.dropped) items.push(`DROPPED ${summary.dropped} records (write queue was full)`);
  return items;
}

/** Duration like `30s`, `10m`, `2h`, `1d`, or an ISO timestamp, as epoch milliseconds. */
export function parseSince(value: string, now: number): number {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(value);
  if (match) {
    const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[
      match[2] as "ms" | "s" | "m" | "h" | "d"
    ];
    return now - Number(match[1]) * unit;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed))
    throw new Error(`Use --since 30s|10m|2h|1d or an ISO time, not ${value}.`);
  return parsed;
}
