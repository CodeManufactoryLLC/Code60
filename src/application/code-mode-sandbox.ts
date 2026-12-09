import { CodemodeSandbox, type CodemodeTool, renderToolSample } from "@earendil-works/pi-codemode";
import {
  CODE_MODE_LIMITS,
  type CodeModeCall,
  type CodeModeError,
  type CodeModeLimits,
  type CodeModeResult,
} from "../bridge/index.js";

/** A tool a script may call. `name` is what the script writes after `tools.`. */
export interface CodeSandboxTool {
  readonly name: string;
  /** `signal` fires when the script ends, times out or is cancelled. */
  call(args: unknown, signal: AbortSignal): Promise<unknown>;
}

interface CodeSandboxRequest {
  /** An async function body: `return` and top-level `await` work. */
  readonly code: string;
  readonly tools: readonly CodeSandboxTool[];
  /** Time the owning turn has left. `CODE_MODE_LIMITS.timeMs` caps it. */
  readonly timeMs: number;
  readonly signal?: AbortSignal;
}

/**
 * Runs one model-written script (`KB-ARCH-018`). Every run gets a new VM with no filesystem,
 * network, process, module or timer access; the offered tools are its only capability, and
 * nothing a script stores survives the run. `run` never rejects for anything a script does.
 */
export interface CodeSandbox {
  run(request: CodeSandboxRequest): Promise<CodeModeResult>;
}

interface CodeSandboxOptions {
  readonly limits?: Partial<CodeModeLimits>;
  /** Milliseconds from a monotonic clock, for call durations. */
  readonly now?: () => number;
}

interface PendingCall {
  readonly name: string;
  readonly started: number;
  status: CodeModeCall["status"] | null;
  durationMs: number;
}

/**
 * What a model reads to call one tool from a script: the description, then the TypeScript
 * signature under the name the script uses. A schema that is not an object renders as `unknown`.
 */
export function describeScriptTool(tool: {
  name: string;
  description: string;
  inputSchema: unknown;
}): string {
  const schema = tool.inputSchema;
  return renderToolSample({
    name: tool.name,
    description: tool.description,
    ...(typeof schema === "object" && schema !== null
      ? { inputSchema: schema as Record<string, unknown> }
      : {}),
  });
}

const utf8 = new TextEncoder();

/** Cuts `text` to at most `bytes` UTF-8 bytes without splitting a character. */
function clip(text: string, bytes: number): { text: string; truncated: boolean } {
  const encoded = utf8.encode(text);
  if (encoded.length <= bytes) return { text, truncated: false };
  let end = Math.max(0, bytes);
  // Continuation bytes are 10xxxxxx: step back to the start of the character that straddles the cut.
  while (end > 0 && ((encoded[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(encoded.subarray(0, end)), truncated: true };
}

/** The sandbox over `@earendil-works/pi-codemode`: QuickJS in WebAssembly, one worker per run. */
export function createCodeSandbox(options: CodeSandboxOptions = {}): CodeSandbox {
  const limits: CodeModeLimits = { ...CODE_MODE_LIMITS, ...options.limits };
  const now = options.now ?? (() => performance.now());
  const failure = (kind: CodeModeError["kind"], text: string): CodeModeError => ({
    kind,
    message: text.slice(0, limits.errorChars),
  });

  return {
    async run(request) {
      const pending: PendingCall[] = [];
      let refusedCalls = 0;
      let finished = false;
      /** Copies, so a tool that settles after the run cannot change what the caller holds. */
      const outcome = (logs: readonly string[] = []) => {
        const kept: string[] = [];
        let room = limits.logBytes;
        let logsTruncated = false;
        for (const line of logs) {
          const cut = clip(line, room);
          if (cut.text) kept.push(cut.text);
          room -= utf8.encode(cut.text).length;
          if (cut.truncated) {
            logsTruncated = true;
            break;
          }
        }
        const calls = pending.map(
          (call): CodeModeCall => ({
            name: call.name,
            status: call.status ?? "cancelled",
            durationMs: call.status ? call.durationMs : Math.max(0, now() - call.started),
          }),
        );
        return { calls, refusedCalls, logs: kept, logsTruncated };
      };

      if (utf8.encode(request.code).length > limits.scriptBytes)
        return {
          ok: false,
          error: failure("limit", `The script is larger than ${limits.scriptBytes} bytes.`),
          ...outcome(),
        };

      const tools = request.tools.map(
        (tool): CodemodeTool => ({
          name: tool.name,
          async execute(args, context) {
            if (finished) throw new Error("The script has ended.");
            if (pending.length >= limits.calls) {
              refusedCalls++;
              throw new Error(`Call limit of ${limits.calls} reached.`);
            }
            const call: PendingCall = {
              name: tool.name,
              started: now(),
              status: null,
              durationMs: 0,
            };
            pending.push(call);
            try {
              const value = await tool.call(args, context.signal);
              call.status = context.signal.aborted ? "cancelled" : "ok";
              return value;
            } catch (error) {
              call.status = context.signal.aborted ? "cancelled" : "error";
              throw error;
            } finally {
              call.durationMs = Math.max(0, now() - call.started);
            }
          },
        }),
      );

      let sandbox: CodemodeSandbox | undefined;
      try {
        sandbox = new CodemodeSandbox({
          tools,
          timeoutMs: Math.max(1, Math.min(request.timeMs, limits.timeMs)),
          memoryLimitBytes: limits.memoryBytes,
        });
        const run = await sandbox.execute(
          request.code,
          request.signal ? { signal: request.signal } : {},
        );
        finished = true;
        const logs = run.output.flatMap((item) => (item.type === "text" ? [item.text] : []));
        if (run.ok) {
          const cut = clip(JSON.stringify(run.value ?? null) ?? "null", limits.resultBytes);
          return { ok: true, result: cut.text, resultTruncated: cut.truncated, ...outcome(logs) };
        }
        const kind = run.error.kind === "aborted" ? "cancelled" : run.error.kind;
        const text =
          kind === "script" && run.error.name
            ? `${run.error.name}: ${run.error.message}`
            : run.error.message;
        return { ok: false, error: failure(kind, text), ...outcome(logs) };
      } catch (error) {
        finished = true;
        const text = error instanceof Error ? error.message : String(error);
        return { ok: false, error: failure("sandbox", text), ...outcome() };
      } finally {
        await sandbox?.close().catch(() => {});
      }
    },
  };
}
