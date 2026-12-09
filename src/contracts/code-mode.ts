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
 * A short key for a script's text. The ACP client and the script server each derive it from the
 * same script, which is how a run ties a script's tool calls to the `code60_execute` call that
 * ran them without the script itself leaving memory. It tells scripts apart; it is not a secret
 * and not a checksum to trust.
 */
export function codeModeScriptKey(code: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < code.length; index++)
    hash = Math.imul(hash ^ code.charCodeAt(index), 0x01000193);
  return `${code.length.toString(36)}-${(hash >>> 0).toString(36)}`;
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

/** The provider-facing MCP server. Codebase search already owns the name `code60-code`. */
export const CODE_MODE_SERVER_NAME = "code60-script";

export const CODE_MODE_SEARCH_TOOL = "code60_search_tools";
export const CODE_MODE_EXECUTE_TOOL = "code60_execute";

export const CODE_MODE_SEARCH_LIMITS = { query: 256, limitDefault: 8, limitMax: 20 } as const;

function parseCodeModeValue<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value, { jitless: true });
  if (!result.success) throw new Error(result.error.issues[0]?.message ?? "Invalid value");
  return result.data;
}

const searchArgsSchema = z.strictObject({
  query: z
    .string({ error: "query must be a string" })
    .max(CODE_MODE_SEARCH_LIMITS.query, "query is too long")
    .default(""),
  limit: z
    .int({ error: "limit must be an integer" })
    .min(1, "limit must be at least 1")
    .max(CODE_MODE_SEARCH_LIMITS.limitMax, "limit is too large")
    .default(CODE_MODE_SEARCH_LIMITS.limitDefault),
});

const executeArgsSchema = z.strictObject({
  code: z.string({ error: "code must be a string" }).min(1, "code must not be empty"),
});

export const parseCodeModeSearchArgs = (value: unknown) =>
  parseCodeModeValue(searchArgsSchema, value ?? {});
export const parseCodeModeExecuteArgs = (value: unknown) =>
  parseCodeModeValue(executeArgsSchema, value);

interface CodeModeToolDefinition {
  name: typeof CODE_MODE_SEARCH_TOOL | typeof CODE_MODE_EXECUTE_TOOL;
  title: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
    additionalProperties: false;
  };
  readOnly: boolean;
}

/** The two tools a session with Code Mode sees. Their descriptions are read by the model. */
export const CODE_MODE_TOOL_DEFINITIONS: readonly CodeModeToolDefinition[] = [
  {
    name: CODE_MODE_SEARCH_TOOL,
    title: "Search script tools",
    description: `Find the tools a ${CODE_MODE_EXECUTE_TOOL} script can call. Returns each matching tool's description and its TypeScript signature, where the name after "tools." is the exact name to call. Search before writing a script; never guess a tool name or its arguments. An empty query lists tools.`,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          maxLength: CODE_MODE_SEARCH_LIMITS.query,
          description: "Words to match against tool names and descriptions. Empty lists tools.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: CODE_MODE_SEARCH_LIMITS.limitMax,
          description: `Maximum number of tools to return. Defaults to ${CODE_MODE_SEARCH_LIMITS.limitDefault}.`,
        },
      },
      additionalProperties: false,
    },
    readOnly: true,
  },
  {
    name: CODE_MODE_EXECUTE_TOOL,
    title: "Run a script",
    description: `Run JavaScript that calls tools and returns a result. "code" is the body of an async function: call a tool with "await tools.<name>(args)" using a name from ${CODE_MODE_SEARCH_TOOL}, and "return" the value you need. Do the whole task in one script, not one script per tool call: when one call's result decides the next call, make both in the same script and pick from the first result in code. Loop over or filter results in the script so only the final value comes back; run independent calls together with Promise.all. The script has no filesystem, network, timers, imports or Node.js APIs, and nothing is kept between runs. A failed tool call throws; do not retry a call that may already have had an effect. The answer is JSON with "ok", then "value" or "error", plus console output in "logs" and the tool calls made in "calls". A script may make at most ${CODE_MODE_LIMITS.calls} tool calls.`,
    inputSchema: {
      type: "object",
      properties: {
        code: {
          type: "string",
          minLength: 1,
          description: "JavaScript source: the body of an async function.",
        },
      },
      required: ["code"],
      additionalProperties: false,
    },
    readOnly: false,
  },
];

/**
 * The Code Mode tool descriptions as a provider's model reads them, one tool per line. This is
 * the prompt catalog's text for them, so a changed description marks its eval record stale.
 */
export function renderCodeModeToolText(): string {
  return CODE_MODE_TOOL_DEFINITIONS.map((tool) => `${tool.name}: ${tool.description}`).join("\n");
}
