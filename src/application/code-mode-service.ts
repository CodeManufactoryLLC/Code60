import { randomUUID } from "node:crypto";
import {
  CODE_MODE_EXECUTE_TOOL,
  CODE_MODE_SEARCH_TOOL,
  CODE_MODE_SERVER_NAME,
  CODE_MODE_TOOL_DEFINITIONS,
  type CodeModeResult,
  codeModeApplies,
  codeModeScriptKey,
  codeModeToolName,
  parseCodeModeExecuteArgs,
  parseCodeModeSearchArgs,
} from "../bridge/index.js";
import type { ScriptCallReport, SessionResourceFactory } from "../core/index.js";
import { diagnosticText } from "../platform/index.js";
import { type CodeSandbox, createCodeSandbox, describeScriptTool } from "./code-mode-sandbox.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";

type Expose = McpRuntimePorts["expose"];
type Exposure = Awaited<ReturnType<Expose>>;
type SessionContext = Parameters<SessionResourceFactory>[0];

/** One server's tools as the session would have received them directly. */
interface OfferedServer {
  readonly id: string;
  readonly tools: readonly Record<string, unknown>[];
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
}

/** Code Mode state shared by every resource factory of one session. */
interface ScriptSession {
  readonly servers: Set<OfferedServer>;
  readonly running: Set<AbortController>;
  deadline: number;
  active: boolean;
  /** Factories of this session that are still open. The script server goes with the last one. */
  holders: number;
  exposed: boolean;
  /** Records one script tool call with the run that owns the session. */
  report: ((report: ScriptCallReport) => void) | undefined;
  exposure?: Exposure;
}

interface CodeModeServiceOptions {
  readonly sandbox?: CodeSandbox;
  /** Wall-clock milliseconds, compared with a turn's deadline. */
  readonly now?: () => number;
  /**
   * Whether a provider's sessions get Code Mode. Defaults to the compatibility matrix: on for a
   * provider with a recorded passing smoke run, direct servers for every other one, including a
   * harness that has a Code Mode of its own (`KB-ARCH-018`).
   */
  readonly applies?: (provider: string) => boolean;
}

/**
 * The service for one backend: Code Mode for a provider the compatibility matrix has on, unless
 * the person turned it off for that provider. `allowed` is asked each time a session starts.
 */
export const createCodeMode = (allowed: (provider: string) => boolean) =>
  new CodeModeService({ applies: (provider) => codeModeApplies(provider) && allowed(provider) });

const text = (value: unknown, isError: boolean) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  isError,
});

/** What the model reads back: the parsed value when it is whole, the cut JSON text when it is not. */
function report(result: CodeModeResult) {
  const body = result.ok
    ? result.resultTruncated
      ? { ok: true, result: result.result, resultTruncated: true }
      : { ok: true, value: JSON.parse(result.result) as unknown }
    : { ok: false, error: result.error };
  return {
    ...body,
    ...(result.logs.length ? { logs: result.logs } : {}),
    ...(result.logsTruncated ? { logsTruncated: true } : {}),
    calls: result.calls,
    ...(result.refusedCalls ? { refusedCalls: result.refusedCalls } : {}),
  };
}

/** Ranks tools by how many query words appear in the name or description; name hits count double. */
function rank<T extends { name: string; description: string }>(tools: readonly T[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...tools];
  return tools
    .map((tool, index) => {
      const name = tool.name.toLowerCase();
      const description = tool.description.toLowerCase();
      let score = 0;
      for (const word of words) {
        if (name.includes(word)) score += 2;
        else if (description.includes(word)) score += 1;
      }
      return { tool, score, index };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.tool);
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Turns one MCP tool result into the value a script receives: structured content when present,
 * else the text content parsed as JSON when it parses. A result marked as an error is thrown.
 */
function scriptValue(result: unknown): unknown {
  if (!object(result) || !Array.isArray(result.content)) return result;
  const parts: unknown[] = result.content;
  const texts = parts.flatMap((part) =>
    object(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
  );
  const joined = texts.join("\n");
  if (result.isError === true) throw new Error(joined || "The tool reported an error.");
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (texts.length !== parts.length) return parts;
  try {
    return JSON.parse(joined) as unknown;
  } catch {
    return joined;
  }
}

/** The script-callable tools of a session right now, under the names scripts use. */
function offeredTools(session: ScriptSession) {
  const tools = new Map<
    string,
    {
      name: string;
      description: string;
      inputSchema: unknown;
      /** The server and tool as Code60 knows them, for the record of a script's calls. */
      server: string;
      tool: string;
      call(args: unknown, signal: AbortSignal): Promise<unknown>;
    }
  >();
  for (const server of session.servers)
    for (const tool of server.tools) {
      if (typeof tool.name !== "string") continue;
      const original = tool.name;
      const name = codeModeToolName(server.id, original);
      // Two tools that sanitize to one name: the first keeps it, so a name never changes owner.
      if (tools.has(name)) continue;
      tools.set(name, {
        name,
        description: typeof tool.description === "string" ? tool.description : "",
        inputSchema: tool.inputSchema,
        server: server.id,
        tool: original,
        call: async (args, signal) => {
          if (args !== undefined && !object(args))
            throw new Error("Tool arguments must be an object.");
          return scriptValue(await server.call(original, args ?? {}, signal));
        },
      });
    }
  return [...tools.values()];
}

const DEFINITIONS = CODE_MODE_TOOL_DEFINITIONS.map((tool) => ({
  name: tool.name,
  title: tool.title,
  description: tool.description,
  inputSchema: tool.inputSchema,
  annotations: {
    readOnlyHint: tool.readOnly,
    destructiveHint: !tool.readOnly,
    idempotentHint: tool.readOnly,
    openWorldHint: !tool.readOnly,
  },
}));

/**
 * Code Mode for one backend (`KB-ARCH-018`, `SEC-4.6.1` to `SEC-4.6.7`). A session's resource
 * factories hand their servers to `exposeFor` in place of the capability broker, and `wrap`
 * gives the session one server with a tool that finds those servers' tools and a tool that runs
 * a script against them. The servers keep their own turn, revocation and health checks, because
 * a script reaches a tool through the same `call` the broker would have used.
 */
export class CodeModeService {
  private readonly sandbox: CodeSandbox;
  private readonly now: () => number;
  private readonly appliesTo: (provider: string) => boolean;
  private readonly sessions = new WeakMap<SessionContext, ScriptSession>();

  constructor(options: CodeModeServiceOptions = {}) {
    this.sandbox = options.sandbox ?? createCodeSandbox();
    this.now = options.now ?? Date.now;
    this.appliesTo = options.applies ?? codeModeApplies;
  }

  private applies(context: SessionContext) {
    return this.appliesTo(context.provider);
  }

  private session(context: SessionContext) {
    let session = this.sessions.get(context);
    if (!session) {
      session = {
        servers: new Set(),
        running: new Set(),
        deadline: 0,
        active: false,
        holders: 0,
        exposed: false,
        report: context.controls.scriptCall,
      };
      this.sessions.set(context, session);
    }
    return session;
  }

  /**
   * The port a factory uses to offer a server in this session. With Code Mode the server is kept
   * for scripts and never declared to the provider; revoking it withdraws its tools at once.
   */
  exposeFor(context: SessionContext, direct: Expose): Expose {
    if (!this.applies(context)) return direct;
    const session = this.session(context);
    return async (input) => {
      const server: OfferedServer = { id: input.id, tools: input.tools, call: input.call };
      session.servers.add(server);
      return {
        // Never sent to a provider: `wrap` drops the wrapped factory's descriptors.
        descriptor: { name: input.id, command: "", args: [], env: [] },
        revoke: async () => void session.servers.delete(server),
      };
    };
  }

  private search(session: ScriptSession, args: unknown) {
    const { query, limit } = parseCodeModeSearchArgs(args);
    const matches = rank(offeredTools(session), query);
    return {
      total: matches.length,
      tools: matches.slice(0, limit).map((tool) => describeScriptTool(tool)),
    };
  }

  /** Runs once. Nothing here or below repeats a script or one of its calls (`SEC-4.6.4`). */
  private async execute(session: ScriptSession, args: unknown, signal: AbortSignal) {
    const { code } = parseCodeModeExecuteArgs(args);
    const timeMs = session.deadline - this.now();
    if (!session.active || timeMs <= 0)
      throw new Error("A script can run only during an active turn");
    const script = new AbortController();
    session.running.add(script);
    // Each call is recorded with the run when it starts and when it ends, by server and tool
    // only (`SEC-4.6.7`). Recording never changes what the script sees.
    const run = { script: randomUUID(), key: codeModeScriptKey(code) };
    let made = 0;
    const record = (report: Omit<ScriptCallReport, "script" | "key">) => {
      try {
        session.report?.({ ...run, ...report });
      } catch {
        /* A record that cannot be written must not fail the call it describes. */
      }
    };
    try {
      return await this.sandbox.run({
        code,
        tools: offeredTools(session).map((tool) => ({
          name: tool.name,
          call: async (args: unknown, callSignal: AbortSignal) => {
            const call = { index: made++, server: tool.server, tool: tool.tool };
            const started = this.now();
            record({ ...call, status: "in_progress" });
            let status: ScriptCallReport["status"] = "error";
            try {
              const value = await tool.call(args, callSignal);
              status = "ok";
              return value;
            } catch (error) {
              if (callSignal.aborted) status = "cancelled";
              throw error;
            } finally {
              record({ ...call, status, durationMs: Math.max(0, this.now() - started) });
            }
          },
        })),
        timeMs,
        signal: AbortSignal.any([signal, script.signal]),
      });
    } finally {
      session.running.delete(script);
    }
  }

  private end(session: ScriptSession) {
    session.active = false;
    for (const script of session.running) script.abort();
    session.running.clear();
  }

  /**
   * Wraps a factory whose servers go through `exposeFor`. Several wrapped factories of one
   * session share one script server, declared by the first that has tools to offer.
   */
  wrap(
    inner: SessionResourceFactory | undefined,
    direct: Expose | undefined,
  ): SessionResourceFactory | undefined {
    if (!inner || !direct) return inner;
    return async (context, signal) => {
      if (!this.applies(context)) return inner(context, signal);
      const session = this.session(context);
      const resources = await inner(context, signal);
      session.holders++;
      let declared: Exposure | undefined;
      if (!session.exposed && session.servers.size > 0) {
        session.exposed = true;
        try {
          declared = await direct({
            id: CODE_MODE_SERVER_NAME,
            owner: randomUUID(),
            tools: DEFINITIONS,
            call: async (name, args, callSignal) => {
              try {
                if (name === CODE_MODE_SEARCH_TOOL) return text(this.search(session, args), false);
                if (name === CODE_MODE_EXECUTE_TOOL) {
                  const result = await this.execute(session, args, callSignal);
                  return text(report(result), !result.ok);
                }
                throw new Error("Unknown Code Mode tool");
              } catch (error) {
                const reason =
                  error instanceof Error
                    ? diagnosticText(error.message)
                    : "Code Mode request failed";
                return text({ ok: false, error: { kind: "request", message: reason } }, true);
              }
            },
          });
          session.exposure = declared;
        } catch (error) {
          session.exposed = false;
          session.holders--;
          await resources.close().catch(() => {});
          throw error;
        }
      }
      let closed = false;
      return {
        servers: declared ? [declared.descriptor] : [],
        beginTurn: (deadline) => {
          resources.beginTurn(deadline);
          session.deadline = deadline;
          session.active = true;
        },
        endTurn: () => {
          this.end(session);
          resources.endTurn();
        },
        close: async () => {
          const last = !closed && --session.holders === 0;
          closed = true;
          // Stop scripts and withdraw the script server before waiting on upstream cleanup.
          if (last) this.end(session);
          try {
            if (last) await session.exposure?.revoke();
          } finally {
            await resources.close();
          }
        },
      };
    };
  }
}
