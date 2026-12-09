import { z } from "zod";

z.config({ jitless: true });

/**
 * Budgets for one Code Mode script (`KB-ARCH-018`). `timeMs` is a ceiling: a caller passes the
 * time its turn has left, and the smaller of the two applies.
 */
export const CODE_MODE_LIMITS = {
  /** UTF-8 bytes of script source. */
  scriptBytes: 64 * 1024,
  /** Wall time, including time spent waiting for tools. */
  timeMs: 300_000,
  /** Memory the script's VM may allocate. */
  memoryBytes: 64 * 1024 * 1024,
  /** Tool calls one script may make. Further calls are refused inside the script. */
  calls: 100,
  /** UTF-8 bytes of the returned value, as JSON text. */
  resultBytes: 64 * 1024,
  /** UTF-8 bytes of captured console output. */
  logBytes: 16 * 1024,
  /** Characters of an error message. */
  errorChars: 2_000,
} as const;

export type CodeModeLimits = { readonly [K in keyof typeof CODE_MODE_LIMITS]: number };

/**
 * The name a script uses for a connector tool: `tools.<server>__<tool>(args)`. Characters that
 * cannot appear in a JavaScript identifier become `_`, and a leading digit gets a `_` prefix.
 */
export function codeModeToolName(server: string, tool: string): string {
  const name = `${server}__${tool}`.replace(/[^A-Za-z0-9_$]/g, "_");
  return /^[0-9]/.test(name) ? `_${name}` : name;
}

/**
 * How one tool call ended. `refused` never appears in a call log: calls beyond the budget are
 * rejected before they start and counted in `refusedCalls`.
 */
const codeModeCallSchema = z.strictObject({
  name: z.string(),
  status: z.enum(["ok", "error", "cancelled"]),
  durationMs: z.number().nonnegative(),
});

export type CodeModeCall = z.output<typeof codeModeCallSchema>;

const codeModeErrorSchema = z.strictObject({
  /**
   * `script`: the script threw or did not parse. `timeout`: the time budget ran out. `cancelled`:
   * the caller's signal fired. `limit`: the script was refused before it ran. `sandbox`: the VM
   * failed outside the script's control.
   */
  kind: z.enum(["script", "timeout", "cancelled", "limit", "sandbox"]),
  message: z.string().max(CODE_MODE_LIMITS.errorChars),
});

export type CodeModeError = z.output<typeof codeModeErrorSchema>;

const outcomeFields = {
  /** Tool calls in the order the script made them, present after a failure too. */
  calls: z.array(codeModeCallSchema).max(CODE_MODE_LIMITS.calls),
  /** Calls rejected because the script had used its call budget. */
  refusedCalls: z.number().int().nonnegative(),
  /** Console output, one entry per call to `console.*`. */
  logs: z.array(z.string()),
  logsTruncated: z.boolean(),
};

/** What one script run returns. Browser-safe, so it can travel in run events. */
export const codeModeResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    /** The script's return value as JSON text, cut at `resultBytes` when `resultTruncated`. */
    result: z.string(),
    resultTruncated: z.boolean(),
    ...outcomeFields,
  }),
  z.strictObject({ ok: z.literal(false), error: codeModeErrorSchema, ...outcomeFields }),
]);

export type CodeModeResult = z.output<typeof codeModeResultSchema>;
