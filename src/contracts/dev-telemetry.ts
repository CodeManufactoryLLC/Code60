import { z } from "zod";

/**
 * Contributor dev telemetry (SEC-3.3): an opt-in, full-fidelity local record of what Code60 did,
 * written as JSONL for the contributor's own coding agent to inspect with `code60 telemetry`.
 * Unlike the diagnostic log (SEC-3.2), records may carry prompts, transcripts, tool payloads,
 * error text and paths. Only credential patterns are removed.
 */
export const DEV_TELEMETRY_VERSION = 1;
export const DEV_TELEMETRY_KINDS = ["span", "event", "error", "metric"] as const;
export const DEV_TELEMETRY_OUTCOMES = ["ok", "failed", "cancelled"] as const;
export const DEV_TELEMETRY_PROCESSES = ["gateway", "renderer", "shell", "management"] as const;

export const DEV_TELEMETRY_LIMITS = {
  /** Records one renderer batch may carry. */
  ingestRecords: 200,
  /** Characters for one renderer error message or stack. */
  ingestText: 64 * 1024,
  /** Serialized characters for one renderer record's attributes. */
  ingestAttributes: 64 * 1024,
} as const;

/**
 * The record names Code60 writes, with what each one means. Discoverability for agents reading
 * the files (`code60 telemetry names`), not an allowlist: a record may use any dotted name.
 */
export const DEV_TELEMETRY_NAMES: Readonly<Record<string, string>> = {
  "telemetry.started":
    "Recorder started for this process; attrs carry versions and the output directory.",
  "telemetry.dropped": "Records dropped because the write queue was full since the last report.",
  "process.uncaught_exception": "An exception reached the Node event loop.",
  "process.unhandled_rejection":
    "A promise rejection had no handler; Node's default crash still follows.",
  "process.event_loop_delay":
    "Event-loop delay over the last interval (ms): value is p99, attrs add p50, mean, max.",
  "process.memory": "Process memory (bytes): value is RSS, attrs add heap and external sizes.",
  "process.cpu": "Process CPU over the last interval (percent of one core).",
  "process.gc_pause": "A garbage-collection pause longer than 20 ms.",
  "process.spawn": "A child process owned by Code60, from start to exit, with argv and exit code.",
  "backend.stderr": "One line the backend wrote to stderr, captured by the desktop shell.",
  "http.request": "One gateway HTTP request: method, path, status.",
  "sse.connect": "A browser event stream opened; attrs.open is the number of open streams.",
  "sse.disconnect": "A browser event stream closed.",
  "gateway.operation":
    "One browser operation (`/api/operation`), with its value and result (JSON past 16 KiB is cut to a preview).",
  "gateway.start_failed": "The backend failed to start.",
  "http.request_failed":
    "The original error behind a failed request that the browser sees as a public message.",
  "process.exit": "The process is exiting; attrs.code is the exit code.",
  "gateway.swallowed":
    "A background failure the gateway deliberately ignores; attrs.task names it.",
  "log.*": "A copy of a diagnostic log record (System → Data Viewer → Logs).",
  "run.event": "A run event as persisted to events.jsonl: prompts, messages, thoughts, tool calls.",
  "run.turn": "One agent turn, from prompt to turn end.",
  "run.tool_call": "One tool call, from first report to a terminal status.",
  "run.permission_wait": "Time from a tool call's first report to its permission decision.",
  "acp.request":
    "One ACP request to an agent process (initialize, session/new, session/prompt, …).",
  "acp.request_failed":
    "The original error behind an ACP failure that the UI reports with a fixed message.",
  "git.command": "One git invocation with argv, cwd, exit code and stderr.",
  "kernel.subscriber_failed": "A run-event subscriber threw or rejected; the kernel kept going.",
  "store.append": "Appending events to a run's events.jsonl.",
  "renderer.error": "window.onerror in the browser.",
  "renderer.unhandled_rejection": "An unhandled promise rejection in the browser.",
  "renderer.react_error": "React reported an uncaught, caught or recoverable error.",
  "renderer.long_task": "Main-thread work in the browser longer than 50 ms.",
  "renderer.slow_interaction": "A browser input event whose handling took longer than 200 ms.",
  "renderer.navigation": "Page load timing for the browser app.",
  "renderer.operation": "Browser-side round trip of one operation, including network and queueing.",
};

const name = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9_]+(?:\.[a-z0-9_*]+)*$/);

export interface DevTelemetryErrorRecord {
  name: string;
  message: string;
  code?: string | number | undefined;
  stack?: string | undefined;
  cause?: DevTelemetryErrorRecord | undefined;
}
export const devTelemetryErrorSchema: z.ZodType<DevTelemetryErrorRecord> = z.lazy(() =>
  z.object({
    name: z.string(),
    message: z.string(),
    code: z.union([z.string(), z.number()]).optional(),
    stack: z.string().optional(),
    cause: devTelemetryErrorSchema.optional(),
  }),
);

export const devTelemetryContextSchema = z.object({
  runId: z.string().optional(),
  operationId: z.string().optional(),
  sessionId: z.string().optional(),
  traceId: z.string().optional(),
  spanId: z.string().optional(),
  parentSpanId: z.string().optional(),
});

/** One line of a dev telemetry file. Readers accept unknown extra fields from newer writers. */
export const devTelemetryRecordSchema = z.object({
  v: z.literal(DEV_TELEMETRY_VERSION),
  ts: z.string(),
  launch: z.string(),
  pid: z.number().int(),
  proc: z.string(),
  kind: z.enum(DEV_TELEMETRY_KINDS),
  name: z.string(),
  durMs: z.number().finite().optional(),
  value: z.number().finite().optional(),
  outcome: z.enum(DEV_TELEMETRY_OUTCOMES).optional(),
  attrs: z.record(z.string(), z.unknown()).optional(),
  err: devTelemetryErrorSchema.optional(),
  ctx: devTelemetryContextSchema.optional(),
});
export type DevTelemetryRecord = z.infer<typeof devTelemetryRecordSchema>;

const text = z.string().max(DEV_TELEMETRY_LIMITS.ingestText);
const ingestError = z.strictObject({
  name: z.string().max(256),
  message: text,
  stack: text.optional(),
});

/** What the browser may send: the gateway stamps process, launch and pid itself. */
export const devTelemetryIngestRecordSchema = z.strictObject({
  ts: z.iso.datetime(),
  kind: z.enum(DEV_TELEMETRY_KINDS),
  name: name.refine((value) => value.startsWith("renderer."), {
    message: "Browser telemetry names start with renderer.",
  }),
  durMs: z.number().finite().min(0).max(86_400_000).optional(),
  value: z.number().finite().optional(),
  outcome: z.enum(DEV_TELEMETRY_OUTCOMES).optional(),
  attrs: z
    .record(z.string().max(128), z.unknown())
    .refine((value) => JSON.stringify(value).length <= DEV_TELEMETRY_LIMITS.ingestAttributes, {
      message: "Browser telemetry attributes are too large.",
    })
    .optional(),
  err: ingestError.optional(),
});
export type DevTelemetryIngestRecord = z.infer<typeof devTelemetryIngestRecordSchema>;

export const devTelemetryIngestSchema = z.strictObject({
  records: z.array(devTelemetryIngestRecordSchema).min(1).max(DEV_TELEMETRY_LIMITS.ingestRecords),
});
export type DevTelemetryIngest = z.infer<typeof devTelemetryIngestSchema>;
