import { describe, expect, it } from "vitest";
import {
  CODE_MODE_EXECUTE_TOOL,
  CODE_MODE_SEARCH_TOOL,
  CODE_MODE_SERVER_NAME,
} from "../bridge/index.js";
import { createCodeSandbox } from "./code-mode-sandbox.js";
import { CodeModeService, codeModeEnabled, type ScriptTool } from "./code-mode-service.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";

type Exposed = Parameters<McpRuntimePorts["expose"]>[0];
interface Answer {
  content: { type: string; text: string }[];
  isError: boolean;
}

const CONTEXT = {
  runId: "run-1",
  provider: "fake",
  cwd: "/repo",
  controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
};
/** A turn deadline far enough away that only the behavior under test ends a script. */
const TURN_MS = 30_000;
const NOW = 1_000_000;

function scriptTools(seen: unknown[] = []): ScriptTool[] {
  return [
    {
      server: "docs",
      name: "search",
      description: "Search the documentation for a phrase.",
      inputSchema: {
        type: "object",
        properties: { q: { type: "string" } },
        required: ["q"],
        additionalProperties: false,
      },
      async call(args) {
        seen.push(args);
        return [{ id: 1, title: "kernel" }];
      },
    },
    {
      server: "docs",
      name: "read-page",
      description: "Read one page by id.",
      inputSchema: { type: "object", properties: { id: { type: "integer" } } },
      call: async (args) => ({ ...(args as object), body: "text" }),
    },
    {
      server: "tickets",
      name: "wait",
      description: "Never answers until aborted.",
      inputSchema: true,
      call: (_, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
        ),
    },
  ];
}

/** Opens one session against a fake `expose` and returns handles on both sides of it. */
async function open(options: { tools?: ScriptTool[]; now?: () => number } = {}) {
  const exposures: Exposed[] = [];
  let revoked = 0;
  const service = new CodeModeService({
    sandbox: createCodeSandbox(),
    now: options.now ?? (() => NOW),
  });
  const factory = service.sessionResources(
    () => options.tools ?? scriptTools(),
    async (input) => {
      exposures.push(input);
      return {
        descriptor: { name: input.id, command: "adapter", args: [], env: [] },
        revoke: async () => void revoked++,
      };
    },
  );
  if (!factory) throw new Error("expected a factory");
  const resources = await factory(CONTEXT);
  const exposed = exposures[0];
  if (!exposed) throw new Error("expected one exposure");
  const call = async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    const answer = (await exposed.call(
      name,
      args,
      signal ?? new AbortController().signal,
    )) as Answer;
    return { isError: answer.isError, body: JSON.parse(answer.content[0]?.text ?? "null") };
  };
  return { resources, exposed, call, revoked: () => revoked };
}

describe("code mode service", () => {
  it("is off unless the experiment switch is exactly 1", () => {
    expect(codeModeEnabled({})).toBe(false);
    expect(codeModeEnabled({ CODE60_CODE_MODE: "true" })).toBe(false);
    expect(codeModeEnabled({ CODE60_CODE_MODE: "1" })).toBe(true);
  });

  it("offers nothing without a broker", () => {
    expect(new CodeModeService().sessionResources(() => [], undefined)).toBeUndefined();
  });

  it("exposes one server with exactly the search and execute tools", async () => {
    const { resources, exposed } = await open();
    expect(resources.servers.map((server) => server.name)).toEqual([CODE_MODE_SERVER_NAME]);
    expect(exposed.id).toBe(CODE_MODE_SERVER_NAME);
    expect(exposed.tools.map((tool) => tool.name)).toEqual([
      CODE_MODE_SEARCH_TOOL,
      CODE_MODE_EXECUTE_TOOL,
    ]);
    expect(exposed.tools.map((tool) => tool.annotations)).toMatchObject([
      { readOnlyHint: true },
      { readOnlyHint: false },
    ]);
  });

  it("finds tools by name and description and shows the name a script calls", async () => {
    const { call } = await open();
    const all = await call(CODE_MODE_SEARCH_TOOL, {});
    expect(all).toMatchObject({ isError: false, body: { total: 3 } });

    const byName = await call(CODE_MODE_SEARCH_TOOL, { query: "read" });
    expect(byName.body.total).toBe(1);
    expect(byName.body.tools[0]).toContain("Read one page by id.");
    expect(byName.body.tools[0]).toContain("docs__read_page(");

    // "documentation" appears only in a description; "search" in a name, which ranks first.
    const ranked = await call(CODE_MODE_SEARCH_TOOL, { query: "page search" });
    expect(ranked.body.tools[0]).toContain("docs__search(");
    expect(ranked.body.total).toBe(2);

    expect(
      (await call(CODE_MODE_SEARCH_TOOL, { query: "docs", limit: 1 })).body.tools,
    ).toHaveLength(1);
    expect((await call(CODE_MODE_SEARCH_TOOL, { query: "nothing-matches" })).body.total).toBe(0);
  });

  it("rejects malformed requests with a fixed shape", async () => {
    const { call, resources } = await open();
    resources.beginTurn(NOW + TURN_MS);
    for (const [name, args] of [
      [CODE_MODE_SEARCH_TOOL, { limit: 0 }],
      [CODE_MODE_SEARCH_TOOL, { unknown: true }],
      [CODE_MODE_EXECUTE_TOOL, {}],
      [CODE_MODE_EXECUTE_TOOL, { code: "" }],
      ["code60_other", {}],
    ] as const) {
      const answer = await call(name, args);
      expect(answer).toMatchObject({
        isError: true,
        body: { ok: false, error: { kind: "request" } },
      });
    }
  });

  it("runs a script against the offered tools and reports value, logs and calls", async () => {
    const seen: unknown[] = [];
    const { call, resources } = await open({ tools: scriptTools(seen) });
    resources.beginTurn(NOW + TURN_MS);
    const answer = await call(CODE_MODE_EXECUTE_TOOL, {
      code: `const hits = await tools.docs__search({ q: "kernel" });
             console.log("hits", hits.length);
             return (await tools.docs__read_page({ id: hits[0].id })).body;`,
    });
    expect(answer.isError).toBe(false);
    expect(answer.body).toMatchObject({ ok: true, value: "text", logs: ["hits 1"] });
    expect(answer.body.calls.map((entry: { name: string; status: string }) => entry)).toMatchObject(
      [
        { name: "docs__search", status: "ok" },
        { name: "docs__read_page", status: "ok" },
      ],
    );
    expect(answer.body).not.toHaveProperty("refusedCalls");
    expect(seen).toEqual([{ q: "kernel" }]);
  });

  it("marks a failed script as an error and keeps its call log", async () => {
    const { call, resources } = await open();
    resources.beginTurn(NOW + TURN_MS);
    const answer = await call(CODE_MODE_EXECUTE_TOOL, {
      code: `await tools.docs__search({ q: "a" }); throw new Error("gave up");`,
    });
    expect(answer).toMatchObject({
      isError: true,
      body: { ok: false, error: { kind: "script", message: "Error: gave up" } },
    });
    expect(answer.body.calls).toHaveLength(1);
  });

  it("refuses a script outside a turn and after the deadline", async () => {
    let now = NOW;
    const { call, resources } = await open({ now: () => now });
    const idle = await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" });
    expect(idle.body.error.message).toBe("A script can run only during an active turn");

    resources.beginTurn(NOW + TURN_MS);
    expect((await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" })).body.value).toBe(1);
    now = NOW + TURN_MS;
    expect((await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" })).isError).toBe(true);

    now = NOW;
    resources.endTurn();
    expect((await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" })).isError).toBe(true);
  });

  it("ends a running script and its tool call when the turn ends", async () => {
    const tools = scriptTools();
    let started: (() => void) | undefined;
    const waiting = new Promise<void>((resolve) => (started = resolve));
    const wait = tools[2];
    if (!wait) throw new Error("missing fake tool");
    tools[2] = {
      ...wait,
      call(args, signal) {
        started?.();
        return wait.call(args, signal);
      },
    };
    const { call, resources } = await open({ tools });
    resources.beginTurn(NOW + TURN_MS);
    const pending = call(CODE_MODE_EXECUTE_TOOL, { code: "return await tools.tickets__wait();" });
    await waiting;
    resources.endTurn();
    const answer = await pending;
    expect(answer).toMatchObject({ isError: true, body: { error: { kind: "cancelled" } } });
    expect(answer.body.calls).toMatchObject([{ name: "tickets__wait", status: "cancelled" }]);
  });

  it("ends a running script when the provider cancels the request", async () => {
    const { call, resources } = await open();
    resources.beginTurn(NOW + TURN_MS);
    const answer = await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" }, AbortSignal.abort());
    expect(answer.body.error.kind).toBe("cancelled");
  });

  it("returns cut JSON text, flagged, when the value is too large to return whole", async () => {
    const exposures: Exposed[] = [];
    const service = new CodeModeService({
      sandbox: createCodeSandbox({ limits: { resultBytes: 16, calls: 1 } }),
      now: () => NOW,
    });
    const factory = service.sessionResources(scriptTools, async (input) => {
      exposures.push(input);
      return {
        descriptor: { name: input.id, command: "adapter", args: [], env: [] },
        revoke: async () => {},
      };
    });
    const resources = await factory?.(CONTEXT);
    resources?.beginTurn(NOW + TURN_MS);
    const answer = (await exposures[0]?.call(
      CODE_MODE_EXECUTE_TOOL,
      {
        code: `await tools.docs__search({ q: "a" });
               try { await tools.docs__search({ q: "b" }); } catch {}
               return "x".repeat(100);`,
      },
      new AbortController().signal,
    )) as Answer;
    const body = JSON.parse(answer.content[0]?.text ?? "null");
    expect(body).toMatchObject({ ok: true, resultTruncated: true, refusedCalls: 1 });
    expect(body.result).toBe(`"${"x".repeat(15)}`);
    expect(body).not.toHaveProperty("value");
  });

  it("revokes its capability and stops scripts on close", async () => {
    const { call, resources, revoked } = await open();
    resources.beginTurn(NOW + TURN_MS);
    await resources.close();
    expect(revoked()).toBe(1);
    expect((await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" })).isError).toBe(true);
  });
});
