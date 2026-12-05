import { DEV_TELEMETRY_LIMITS, type DevTelemetryIngestRecord } from "../bridge/index.js";

/**
 * Contributor dev telemetry in the browser (SEC-3.3). Nothing is captured until the backend's
 * connection status says telemetry is on; then errors, React failures, long tasks, slow
 * interactions, page load and operation round trips are batched to `dev-telemetry-ingest`.
 */
type Send = (records: DevTelemetryIngestRecord[]) => Promise<unknown>;
type RecordInput = Omit<DevTelemetryIngestRecord, "ts">;

const TEXT = DEV_TELEMETRY_LIMITS.ingestText - 32;
const QUEUE_LIMIT = 1000;
const BATCH_SIZE = 50;
const FLUSH_MS = 2000;

const clip = (text: string, limit = TEXT) =>
  text.length <= limit ? text : `${text.slice(0, limit)}…`;

/** Error fields the ingest schema accepts, from whatever was thrown. */
export function ingestError(value: unknown): NonNullable<DevTelemetryIngestRecord["err"]> {
  if (value instanceof Error)
    return {
      name: clip(value.name || "Error", 256),
      message: clip(value.message),
      ...(value.stack ? { stack: clip(value.stack) } : {}),
    };
  let message: string;
  try {
    message = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  } catch {
    message = String(value);
  }
  return { name: typeof value, message: clip(message) };
}

/** Keeps attributes under the ingest limit by clipping long strings. */
function boundAttributes(attrs: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs))
    if (value !== undefined) result[key] = typeof value === "string" ? clip(value, 16_384) : value;
  return JSON.stringify(result).length <= DEV_TELEMETRY_LIMITS.ingestAttributes
    ? result
    : { truncated: true };
}

export class RendererTelemetry {
  private queue: DevTelemetryIngestRecord[] = [];
  private send: Send | undefined;
  private flushing = false;
  enabled = false;

  constructor(private readonly now: () => Date = () => new Date()) {}

  record(input: RecordInput): void {
    if (!this.enabled) return;
    this.queue.push({
      ts: this.now().toISOString(),
      ...input,
      ...(input.attrs ? { attrs: boundAttributes(input.attrs) } : {}),
    });
    if (this.queue.length > QUEUE_LIMIT) this.queue.splice(0, this.queue.length - QUEUE_LIMIT);
    if (this.queue.length >= BATCH_SIZE) void this.flush();
  }

  /** The session's way to post a batch; records wait in the queue until there is one. */
  setTransport(send: Send | undefined): void {
    this.send = send;
    if (send) void this.flush();
  }

  async flush(): Promise<void> {
    if (!this.send || this.flushing || !this.queue.length) return;
    this.flushing = true;
    try {
      while (this.queue.length && this.send) {
        const batch = this.queue.splice(0, DEV_TELEMETRY_LIMITS.ingestRecords);
        await this.send(batch).catch(() => {
          /* Telemetry must never surface as an application error. */
        });
      }
    } finally {
      this.flushing = false;
    }
  }

  /** Times one operation's browser-side round trip; a pass-through while telemetry is off. */
  operation<T>(name: string, pending: Promise<T>): Promise<T> {
    if (!this.enabled || name === "dev-telemetry-ingest") return pending;
    const started = performance.now();
    return pending.then(
      (result) => {
        this.record({
          kind: "span",
          name: "renderer.operation",
          durMs: performance.now() - started,
          outcome: "ok",
          attrs: { operation: name },
        });
        return result;
      },
      (error: unknown) => {
        this.record({
          kind: "span",
          name: "renderer.operation",
          durMs: performance.now() - started,
          outcome: "failed",
          attrs: { operation: name },
          err: ingestError(error),
        });
        throw error;
      },
    );
  }

  /**
   * React root options that record errors and then do what React does without them
   * (`reportError` for uncaught and recoverable errors, `console.error` for caught ones).
   */
  reactRootOptions() {
    const report =
      (kind: "uncaught" | "caught" | "recoverable", fallback: (error: unknown) => void) =>
      (error: unknown, info: { componentStack?: string | undefined }) => {
        this.record({
          kind: "error",
          name: "renderer.react_error",
          attrs: { reactKind: kind, componentStack: info.componentStack ?? "" },
          err: ingestError(error),
        });
        fallback(error);
      };
    const reportGlobal = (error: unknown) => globalThis.reportError(error);
    return {
      onUncaughtError: report("uncaught", reportGlobal),
      onCaughtError: report("caught", (error) => console.error(error)),
      onRecoverableError: report("recoverable", reportGlobal),
    };
  }

  /** Starts capture once the backend reports telemetry on. Safe to call more than once. */
  enable(target: Window = window): void {
    if (this.enabled) return;
    this.enabled = true;
    target.addEventListener("error", (event) =>
      this.record({
        kind: "error",
        name: "renderer.error",
        attrs: { filename: event.filename, line: event.lineno, column: event.colno },
        err: ingestError(event.error ?? event.message),
      }),
    );
    target.addEventListener("unhandledrejection", (event) =>
      this.record({
        kind: "error",
        name: "renderer.unhandled_rejection",
        err: ingestError(event.reason),
      }),
    );
    this.observe("longtask", undefined, (entry) =>
      this.record({
        kind: "event",
        name: "renderer.long_task",
        durMs: entry.duration,
        attrs: { entry: entry.name, page: target.location.hash },
      }),
    );
    this.observe("event", 200, (entry) =>
      this.record({
        kind: "event",
        name: "renderer.slow_interaction",
        durMs: entry.duration,
        attrs: { event: entry.name, page: target.location.hash },
      }),
    );
    this.observe("navigation", undefined, (entry) => {
      const navigation = entry as PerformanceNavigationTiming;
      this.record({
        kind: "span",
        name: "renderer.navigation",
        durMs: navigation.duration,
        attrs: {
          domContentLoaded: navigation.domContentLoadedEventEnd,
          load: navigation.loadEventEnd,
          transferSize: navigation.transferSize,
        },
      });
    });
    setInterval(() => void this.flush(), FLUSH_MS);
  }

  private observe(
    type: string,
    durationThreshold: number | undefined,
    handle: (entry: PerformanceEntry) => void,
  ): void {
    if (
      typeof PerformanceObserver === "undefined" ||
      !PerformanceObserver.supportedEntryTypes?.includes(type)
    )
      return;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) handle(entry);
    });
    observer.observe({
      type,
      buffered: true,
      ...(durationThreshold === undefined ? {} : { durationThreshold }),
    } as PerformanceObserverInit);
  }
}

/** The page's recorder. */
export const rendererTelemetry = new RendererTelemetry();
