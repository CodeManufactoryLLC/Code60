import { randomUUID } from "node:crypto";
import {
  CODE_MODE_EXECUTE_TOOL,
  CODE_MODE_SEARCH_TOOL,
  CODE_MODE_SERVER_NAME,
  CODE_MODE_TOOL_DEFINITIONS,
  type CodeModeResult,
  codeModeToolName,
  parseCodeModeExecuteArgs,
  parseCodeModeSearchArgs,
} from "../bridge/index.js";
import type { SessionResourceFactory } from "../core/index.js";
import { diagnosticText } from "../platform/index.js";
import { type CodeSandbox, createCodeSandbox, describeScriptTool } from "./code-mode-sandbox.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";

/**
 * A tool offered to scripts. Only tools the session would also receive directly belong here
 * (`KB-ARCH-018` section 2.9); a tool that changes Code60 state is never offered.
 */
export interface ScriptTool {
  readonly server: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  /** Resolves with a JSON-serializable value. A rejection reaches the script as a thrown error. */
  call(args: unknown, signal: AbortSignal): Promise<unknown>;
}

interface CodeModeServiceOptions {
  readonly sandbox?: CodeSandbox;
  /** Wall-clock milliseconds, compared with a turn's deadline. */
  readonly now?: () => number;
}

/**
 * The experiment switch while Code Mode is being built (plan phases 2 and 3): off unless the
 * backend starts with `CODE60_CODE_MODE=1`. Phase 4 replaces it with on-by-default.
 */
export const codeModeEnabled = (env: Readonly<Record<string, string | undefined>>) =>
  env.CODE60_CODE_MODE === "1";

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

/**
 * Code Mode for one backend (`KB-ARCH-018`): gives a session one MCP server with a tool that
 * finds script tools and a tool that runs a script against them. A script runs only inside the
 * session's active turn and ends with it.
 */
export class CodeModeService {
  private readonly sandbox: CodeSandbox;
  private readonly now: () => number;

  constructor(options: CodeModeServiceOptions = {}) {
    this.sandbox = options.sandbox ?? createCodeSandbox();
    this.now = options.now ?? Date.now;
  }

  /** `tools` is read once per session, when the session opens. */
  sessionResources(
    tools: () => readonly ScriptTool[],
    expose: McpRuntimePorts["expose"] | undefined,
  ): SessionResourceFactory | undefined {
    if (!expose) return undefined;
    const definitions = CODE_MODE_TOOL_DEFINITIONS.map((tool) => ({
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
    return async () => {
      const offered = tools().map((tool) => ({
        ...tool,
        name: codeModeToolName(tool.server, tool.name),
      }));
      const running = new Set<AbortController>();
      let deadline = 0;
      let active = false;
      const endTurn = () => {
        active = false;
        for (const script of running) script.abort();
        running.clear();
      };

      const search = (args: unknown) => {
        const { query, limit } = parseCodeModeSearchArgs(args);
        const matches = rank(offered, query);
        return {
          total: matches.length,
          tools: matches.slice(0, limit).map((tool) => describeScriptTool(tool)),
        };
      };

      const execute = async (args: unknown, signal: AbortSignal) => {
        const { code } = parseCodeModeExecuteArgs(args);
        const timeMs = deadline - this.now();
        if (!active || timeMs <= 0) throw new Error("A script can run only during an active turn");
        const script = new AbortController();
        running.add(script);
        try {
          return await this.sandbox.run({
            code,
            tools: offered.map((tool) => ({ name: tool.name, call: tool.call })),
            timeMs,
            signal: AbortSignal.any([signal, script.signal]),
          });
        } finally {
          running.delete(script);
        }
      };

      const exposed = await expose({
        id: CODE_MODE_SERVER_NAME,
        owner: randomUUID(),
        tools: definitions,
        call: async (name, args, signal) => {
          try {
            if (name === CODE_MODE_SEARCH_TOOL) return text(search(args), false);
            if (name === CODE_MODE_EXECUTE_TOOL) {
              const result = await execute(args, signal);
              return text(report(result), !result.ok);
            }
            throw new Error("Unknown Code Mode tool");
          } catch (error) {
            const reason =
              error instanceof Error ? diagnosticText(error.message) : "Code Mode request failed";
            return text({ ok: false, error: { kind: "request", message: reason } }, true);
          }
        },
      });
      return {
        servers: [exposed.descriptor],
        beginTurn(turnDeadline: number) {
          deadline = turnDeadline;
          active = true;
        },
        endTurn,
        async close() {
          endTurn();
          await exposed.revoke();
        },
      };
    };
  }
}
