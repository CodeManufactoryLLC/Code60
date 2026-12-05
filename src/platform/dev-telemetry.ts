import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { appendFile, readdir, rm, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { monitorEventLoopDelay, PerformanceObserver } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { diagnosticText } from "./diagnostics.js";
import { PRIVATE_FILE_MODE } from "./modes.js";
import { privateDirectory, privateDirectorySync } from "./storage.js";

/**
 * Contributor dev telemetry (SEC-3.3). Off unless `CODE60_DEV_TELEMETRY=1`; while off every call
 * goes to a frozen no-op, so instrumented code costs one property read. While on, records go to
 * one JSONL file per process launch with full content: prompts, payloads, error text and stacks.
 * Credential patterns are the only thing removed (`diagnosticText`).
 *
 * The record shape matches `devTelemetryRecordSchema` in `contracts/dev-telemetry.ts`; this
 * module cannot import contracts, so `test/dev-telemetry-contract.test.ts` keeps the two in step.
 */
export const DEV_TELEMETRY_ENV = "CODE60_DEV_TELEMETRY";

type DevTelemetryKind = "span" | "event" | "error" | "metric";
type DevTelemetryOutcome = "ok" | "failed" | "cancelled";
export type DevTelemetryAttributes = Record<string, unknown>;

export interface DevTelemetryErrorInfo {
  name: string;
  message: string;
  code?: string | number;
  stack?: string;
  cause?: DevTelemetryErrorInfo;
}

export interface DevTelemetryContext {
  runId?: string;
  operationId?: string;
  sessionId?: string;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
}

export interface DevTelemetryRecordInput {
  kind: DevTelemetryKind;
  name: string;
  ts?: string | undefined;
  proc?: string | undefined;
  durMs?: number | undefined;
  value?: number | undefined;
  outcome?: DevTelemetryOutcome | undefined;
  attrs?: DevTelemetryAttributes | undefined;
  err?: { name: string; message: string; stack?: string | undefined } | undefined;
  ctx?: DevTelemetryContext | undefined;
}

export interface DevTelemetrySpan {
  /** Adds attributes that are written when the span ends. */
  set(attrs: DevTelemetryAttributes): void;
  end(attrs?: DevTelemetryAttributes, outcome?: DevTelemetryOutcome): void;
  fail(error: unknown, attrs?: DevTelemetryAttributes): void;
}

export interface DevTelemetry {
  readonly enabled: boolean;
  /** The directory records are written to, while enabled. */
  readonly directory: string | undefined;
  span(name: string, attrs?: DevTelemetryAttributes, ctx?: DevTelemetryContext): DevTelemetrySpan;
  /** Runs `fn` inside a span; spans started within it record it as their parent. */
  time<T>(
    name: string,
    fn: (span: DevTelemetrySpan) => Promise<T> | T,
    attrs?: DevTelemetryAttributes,
    ctx?: DevTelemetryContext,
  ): Promise<T>;
  event(name: string, attrs?: DevTelemetryAttributes, ctx?: DevTelemetryContext): void;
  error(
    name: string,
    error: unknown,
    attrs?: DevTelemetryAttributes,
    ctx?: DevTelemetryContext,
  ): void;
  metric(name: string, value: number, attrs?: DevTelemetryAttributes): void;
  /** A `.catch` handler that keeps a deliberately ignored failure visible. */
  swallowed(task: string): (error: unknown) => void;
  /** Writes a record built elsewhere, such as one the browser sent. */
  record(input: DevTelemetryRecordInput): void;
  flush(): Promise<void>;
}

const NOOP_SPAN: DevTelemetrySpan = Object.freeze({
  set() {},
  end() {},
  fail() {},
});
const ignore = () => {};
const NOOP: DevTelemetry = Object.freeze({
  enabled: false,
  directory: undefined,
  span: () => NOOP_SPAN,
  time: async <T>(_name: string, fn: (span: DevTelemetrySpan) => Promise<T> | T) => fn(NOOP_SPAN),
  event() {},
  error() {},
  metric() {},
  swallowed: () => ignore,
  record() {},
  flush: () => Promise.resolve(),
});

export const DEV_TELEMETRY_DEFAULTS = {
  /** A launch's file rolls over to a new segment past this size. */
  segmentBytes: 64 * 1024 * 1024,
  /** All files together; oldest segments are removed first. */
  totalBytes: 256 * 1024 * 1024,
  retentionMs: 3 * 24 * 60 * 60 * 1000,
  /** Queued but unwritten bytes; past this, records are dropped and counted. */
  queueBytes: 16 * 1024 * 1024,
  /** One string attribute, error message or stack. */
  textChars: 256 * 1024,
  /** One serialized record; larger attributes are replaced by a size note. */
  recordChars: 1024 * 1024,
  flushMs: 250,
  probeMs: 10_000,
  gcPauseMs: 20,
} as const;
type DevTelemetryLimits = { -readonly [K in keyof typeof DEV_TELEMETRY_DEFAULTS]: number };

/** `<13-digit start ms>-<launch id>-<4-digit segment>.jsonl` */
export const DEV_TELEMETRY_FILE = /^(\d{13})-([a-f0-9]{12})-(\d{4})\.jsonl$/;
export const DEV_TELEMETRY_CURRENT = "current.json";

/** The repository root, so stack frames can be written repo-relative and clickable. */
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

interface Trace {
  traceId: string;
  spanId: string;
}

const id = (bytes: number) => randomBytes(bytes).toString("hex");

class FileDevTelemetry implements DevTelemetry {
  readonly enabled = true;
  readonly launch = id(6);
  private readonly started: number;
  private readonly trace = new AsyncLocalStorage<Trace>();
  private queue: string[] = [];
  private queuedBytes = 0;
  private dropped = 0;
  private segment = 0;
  private segmentBytes = 0;
  private writing: Promise<void> = Promise.resolve();
  private ready: Promise<void>;
  private timer: NodeJS.Timeout | undefined;
  private closed = false;
  private failed = false;

  constructor(
    readonly directory: string,
    private readonly proc: string,
    private readonly limits: DevTelemetryLimits,
    private readonly now: () => number,
  ) {
    this.started = now();
    this.ready = this.prepare();
    this.timer = setInterval(() => void this.flush(), limits.flushMs);
    this.timer.unref();
  }

  get file(): string {
    return join(
      this.directory,
      `${this.started}-${this.launch}-${String(this.segment).padStart(4, "0")}.jsonl`,
    );
  }

  private async prepare(): Promise<void> {
    await privateDirectory(this.directory);
    await this.prune();
    writeFileSync(
      join(this.directory, DEV_TELEMETRY_CURRENT),
      `${JSON.stringify({
        launch: this.launch,
        pid: process.pid,
        proc: this.proc,
        startedAt: new Date(this.started).toISOString(),
        file: this.file,
      })}\n`,
      { mode: PRIVATE_FILE_MODE },
    );
  }

  /** Removes expired segments, then the oldest ones until the total fits. Never this launch's. */
  private async prune(): Promise<void> {
    const files: { path: string; started: number; bytes: number }[] = [];
    for (const entry of await readdir(this.directory)) {
      const match = DEV_TELEMETRY_FILE.exec(entry);
      if (!match || match[2] === this.launch) continue;
      const path = join(this.directory, entry);
      const info = await stat(path).catch(() => undefined);
      if (info?.isFile()) files.push({ path, started: Number(match[1]), bytes: info.size });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    let total = files.reduce((sum, file) => sum + file.bytes, 0) + this.segmentBytes;
    const cutoff = this.now() - this.limits.retentionMs;
    for (const file of files) {
      if (file.started >= cutoff && total <= this.limits.totalBytes) continue;
      await rm(file.path, { force: true });
      total -= file.bytes;
    }
  }

  private context(ctx: DevTelemetryContext | undefined): DevTelemetryContext | undefined {
    const active = this.trace.getStore();
    if (!active) return ctx;
    return { traceId: active.traceId, parentSpanId: active.spanId, ...ctx };
  }

  record(input: DevTelemetryRecordInput): void {
    if (this.closed) return;
    let line = this.serialize(input);
    if (line.length > this.limits.recordChars) {
      line = this.serialize({
        ...input,
        attrs: { truncated: true, serializedChars: line.length },
      });
    }
    const bytes = Buffer.byteLength(line) + 1;
    if (this.queuedBytes + bytes > this.limits.queueBytes) {
      this.dropped++;
      return;
    }
    this.queue.push(line);
    this.queuedBytes += bytes;
  }

  private serialize(input: DevTelemetryRecordInput): string {
    const record: Record<string, unknown> = {
      v: 1,
      ts: input.ts ?? new Date(this.now()).toISOString(),
      launch: this.launch,
      pid: process.pid,
      proc: input.proc ?? this.proc,
      kind: input.kind,
      name: input.name,
    };
    if (input.durMs !== undefined) record.durMs = Math.round(input.durMs * 1000) / 1000;
    if (input.value !== undefined && Number.isFinite(input.value)) record.value = input.value;
    if (input.outcome) record.outcome = input.outcome;
    if (input.attrs && Object.keys(input.attrs).length)
      record.attrs = sanitize(input.attrs, this.limits.textChars, 0);
    if (input.err) record.err = input.err;
    if (input.ctx && Object.keys(input.ctx).length) record.ctx = input.ctx;
    try {
      return JSON.stringify(record);
    } catch {
      return JSON.stringify({ ...record, attrs: { unserializable: true } });
    }
  }

  span(name: string, attrs?: DevTelemetryAttributes, ctx?: DevTelemetryContext): DevTelemetrySpan {
    const start = performance.now();
    const context = this.context(ctx);
    let extra: DevTelemetryAttributes = { ...attrs };
    let ended = false;
    const finish = (
      outcome: DevTelemetryOutcome,
      more?: DevTelemetryAttributes,
      error?: unknown,
    ) => {
      if (ended) return;
      ended = true;
      extra = { ...extra, ...more };
      this.record({
        kind: "span",
        name,
        durMs: performance.now() - start,
        outcome,
        attrs: extra,
        ...(error === undefined ? {} : { err: describeError(error, this.limits.textChars) }),
        ...(context ? { ctx: context } : {}),
      });
    };
    return {
      set: (more) => {
        extra = { ...extra, ...more };
      },
      end: (more, outcome = "ok") => finish(outcome, more),
      fail: (error, more) => finish("failed", more, error),
    };
  }

  async time<T>(
    name: string,
    fn: (span: DevTelemetrySpan) => Promise<T> | T,
    attrs?: DevTelemetryAttributes,
    ctx?: DevTelemetryContext,
  ): Promise<T> {
    const parent = this.trace.getStore();
    const trace = { traceId: parent?.traceId ?? id(8), spanId: id(8) };
    const span = this.span(name, attrs, { ...ctx, traceId: trace.traceId, spanId: trace.spanId });
    try {
      const result = await this.trace.run(trace, () => fn(span));
      span.end();
      return result;
    } catch (error) {
      span.fail(error);
      throw error;
    }
  }

  event(name: string, attrs?: DevTelemetryAttributes, ctx?: DevTelemetryContext): void {
    const context = this.context(ctx);
    this.record({
      kind: "event",
      name,
      ...(attrs ? { attrs } : {}),
      ...(context ? { ctx: context } : {}),
    });
  }

  error(
    name: string,
    error: unknown,
    attrs?: DevTelemetryAttributes,
    ctx?: DevTelemetryContext,
  ): void {
    const context = this.context(ctx);
    this.record({
      kind: "error",
      name,
      err: describeError(error, this.limits.textChars),
      ...(attrs ? { attrs } : {}),
      ...(context ? { ctx: context } : {}),
    });
  }

  metric(name: string, value: number, attrs?: DevTelemetryAttributes): void {
    this.record({ kind: "metric", name, value, ...(attrs ? { attrs } : {}) });
  }

  swallowed(task: string): (error: unknown) => void {
    return (error) => this.error("gateway.swallowed", error, { task });
  }

  private take(): string {
    if (this.dropped) {
      const count = this.dropped;
      this.dropped = 0;
      this.queue.push(this.serialize({ kind: "metric", name: "telemetry.dropped", value: count }));
    }
    const text = this.queue.length ? `${this.queue.join("\n")}\n` : "";
    this.queue = [];
    this.queuedBytes = 0;
    return text;
  }

  flush(): Promise<void> {
    this.writing = this.writing.then(async () => {
      if (this.failed) return;
      await this.ready.catch(() => {
        this.failed = true;
      });
      if (this.failed) return;
      const text = this.take();
      if (!text) return;
      if (this.segmentBytes > 0 && this.segmentBytes + text.length > this.limits.segmentBytes) {
        this.segment++;
        this.segmentBytes = 0;
        await this.prune().catch(ignore);
      }
      await appendFile(this.file, text, { mode: PRIVATE_FILE_MODE }).catch(() => {
        this.dropped += text.split("\n").length - 1;
      });
      this.segmentBytes += Buffer.byteLength(text);
    });
    return this.writing;
  }

  /** Writes what is queued before the process exits; `exit` listeners cannot wait. */
  flushSync(): void {
    if (this.failed) return;
    const text = this.take();
    if (!text) return;
    try {
      // A crash can arrive before `prepare` has created the directory (Windows applies its
      // ACLs asynchronously), so create it here rather than lose the records that explain it.
      privateDirectorySync(this.directory);
      appendFileSync(this.file, text, { mode: PRIVATE_FILE_MODE });
    } catch {
      // Nothing more can be done while exiting; count what was lost.
      this.dropped += text.split("\n").length - 1;
    }
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.flush();
    this.closed = true;
  }
}

/** Plain JSON for a record: bounded strings, credentials removed, cycles and depth cut. */
function sanitize(value: unknown, limit: number, depth: number, seen = new WeakSet()): unknown {
  if (typeof value === "string") return diagnosticText(value, limit);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value === undefined || typeof value === "function" || typeof value === "symbol")
    return undefined;
  if (value instanceof Error) return describeError(value, limit);
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `[${value.length} bytes]`;
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[circular]";
  if (depth >= 8) return "[depth limit]";
  seen.add(value);
  if (Array.isArray(value)) {
    const items = value.slice(0, 500).map((item) => sanitize(item, limit, depth + 1, seen));
    if (value.length > 500) items.push(`[${value.length - 500} more]`);
    return items;
  }
  if (value instanceof Map) return sanitize(Object.fromEntries(value), limit, depth, seen);
  if (value instanceof Set) return sanitize([...value], limit, depth, seen);
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const clean = sanitize(item, limit, depth + 1, seen);
    if (clean !== undefined) result[key] = clean;
  }
  return result;
}

/** Repo-relative stack frames, so an agent can open them directly. */
function relativize(text: string): string {
  const root = REPO_ROOT.endsWith(sep) ? REPO_ROOT : `${REPO_ROOT}${sep}`;
  const url = pathToFileURL(root).href;
  return text.split(url).join("").split(root).join("");
}

export function describeError(error: unknown, limit = 64 * 1024, depth = 0): DevTelemetryErrorInfo {
  if (error instanceof Error) {
    const info: DevTelemetryErrorInfo = {
      name: error.name,
      message: relativize(diagnosticText(error.message, limit)),
    };
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" || typeof code === "number") info.code = code;
    if (error.stack) info.stack = relativize(diagnosticText(error.stack, limit));
    if (error.cause !== undefined && depth < 3)
      info.cause = describeError(error.cause, limit, depth + 1);
    return info;
  }
  let message: string;
  try {
    message = typeof error === "string" ? error : JSON.stringify(error);
  } catch {
    message = String(error);
  }
  return { name: typeof error, message: diagnosticText(message ?? String(error), limit) };
}

/**
 * A value as written to a record: unchanged when its JSON fits in `maxChars`, otherwise the start
 * of that JSON and its full length. For values that repeat often, such as polled snapshots.
 */
export function telemetryPreview(value: unknown, maxChars = 16 * 1024): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return "[unserializable]";
  }
  if (text === undefined || text.length <= maxChars) return value;
  return { preview: text.slice(0, maxChars), chars: text.length };
}

let active: DevTelemetry = NOOP;
let owner: { recorder: FileDevTelemetry; references: number; stop: () => void } | undefined;

/** The process's recorder: a no-op unless {@link startDevTelemetry} enabled it. */
export function devTelemetry(): DevTelemetry {
  return active;
}

export function devTelemetryRequested(env: Readonly<NodeJS.ProcessEnv>): boolean {
  const value = env[DEV_TELEMETRY_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true";
}

export interface DevTelemetryOptions {
  env: Readonly<NodeJS.ProcessEnv>;
  directory: string;
  proc: string;
  /** Event loop, memory, CPU, GC and crash hooks. Only one owner per process should ask. */
  probes?: boolean;
  /** Prints the output directory to stderr, so telemetry is never on silently. */
  notice?: boolean;
  now?: () => number;
  limits?: Partial<DevTelemetryLimits>;
}

export interface DevTelemetryHandle {
  readonly telemetry: DevTelemetry;
  stop(): Promise<void>;
}

/**
 * Enables the process recorder when the environment asks for it. Several owners in one process
 * (tests start many gateways) share the first recorder; it closes when the last one stops.
 */
export function startDevTelemetry(options: DevTelemetryOptions): DevTelemetryHandle {
  if (!devTelemetryRequested(options.env))
    return { telemetry: NOOP, stop: () => Promise.resolve() };
  if (owner) {
    const shared = owner;
    shared.references++;
    return { telemetry: shared.recorder, stop: () => release(shared) };
  }
  const recorder = new FileDevTelemetry(
    options.directory,
    options.proc,
    { ...DEV_TELEMETRY_DEFAULTS, ...options.limits },
    options.now ?? Date.now,
  );
  const stopProbes = options.probes ? startProbes(recorder) : ignore;
  const created = { recorder, references: 1, stop: stopProbes };
  owner = created;
  active = recorder;
  recorder.event("telemetry.started", {
    directory: options.directory,
    file: recorder.file,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    argv: process.argv,
    cwd: process.cwd(),
  });
  if (options.notice) process.stderr.write(`Code60 dev telemetry is on: ${options.directory}\n`);
  return { telemetry: recorder, stop: () => release(created) };
}

async function release(shared: NonNullable<typeof owner>): Promise<void> {
  if (owner !== shared || --shared.references > 0) return;
  owner = undefined;
  active = NOOP;
  shared.stop();
  await shared.recorder.close();
}

function startProbes(recorder: FileDevTelemetry): () => void {
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  let cpu = process.cpuUsage();
  let cpuAt = performance.now();
  const ms = (nanoseconds: number) => Math.round(nanoseconds / 10_000) / 100;
  const sample = () => {
    if (delay.count > 0) {
      recorder.metric("process.event_loop_delay", ms(delay.percentile(99)), {
        p50: ms(delay.percentile(50)),
        mean: ms(delay.mean),
        max: ms(delay.max),
      });
    }
    delay.reset();
    const memory = process.memoryUsage();
    recorder.metric("process.memory", memory.rss, {
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      external: memory.external,
      arrayBuffers: memory.arrayBuffers,
      activeResources: process.getActiveResourcesInfo().length,
    });
    const now = performance.now();
    const used = process.cpuUsage(cpu);
    cpu = process.cpuUsage();
    const elapsed = (now - cpuAt) * 1000;
    cpuAt = now;
    if (elapsed > 0)
      recorder.metric("process.cpu", Math.round(((used.user + used.system) / elapsed) * 1000) / 10);
  };
  const timer = setInterval(sample, DEV_TELEMETRY_DEFAULTS.probeMs);
  timer.unref();
  const gc = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.duration < DEV_TELEMETRY_DEFAULTS.gcPauseMs) continue;
      const detail = (entry as { detail?: { kind?: number } }).detail;
      recorder.record({
        kind: "event",
        name: "process.gc_pause",
        durMs: entry.duration,
        attrs: { gcKind: detail?.kind },
      });
    }
  });
  gc.observe({ entryTypes: ["gc"] });
  let rethrowing: unknown;
  const uncaught = (error: unknown, origin: string) => {
    if (error === rethrowing) return;
    recorder.error("process.uncaught_exception", error, { origin });
    recorder.flushSync();
  };
  // Any listener for `unhandledRejection` turns off Node's default crash. When this is the
  // only one, rethrow so an unhandled rejection still ends the process as it would without it.
  const rejected = (reason: unknown) => {
    recorder.error("process.unhandled_rejection", reason);
    recorder.flushSync();
    if (process.listenerCount("unhandledRejection") > 1) return;
    rethrowing = reason;
    throw reason;
  };
  const exit = (code: number) => {
    recorder.event("process.exit", { code });
    recorder.flushSync();
  };
  process.on("uncaughtExceptionMonitor", uncaught);
  process.on("unhandledRejection", rejected);
  process.on("exit", exit);
  return () => {
    clearInterval(timer);
    delay.disable();
    gc.disconnect();
    process.off("uncaughtExceptionMonitor", uncaught);
    process.off("unhandledRejection", rejected);
    process.off("exit", exit);
  };
}
