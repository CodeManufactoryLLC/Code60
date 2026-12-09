import { describe, expect, it, vi } from "vitest";
import {
  CODE_MODE_EXECUTE_TOOL,
  CODE_MODE_SEARCH_TOOL,
  CODE_MODE_SERVER_NAME,
  CODE_MODE_SUPPORT,
  codeModeApplies,
  codeModeScriptKey,
} from "../bridge/index.js";
import type { ScriptCallReport, SessionResourceFactory } from "../core/index.js";
import { createCodeSandbox } from "./code-mode-sandbox.js";
import { CodeModeService, createCodeMode } from "./code-mode-service.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";

type Expose = McpRuntimePorts["expose"];
type Exposed = Parameters<Expose>[0];
type Context = Parameters<SessionResourceFactory>[0];
interface Answer {
  content: { type: string; text: string }[];
  isError: boolean;
}
/** A server as a resource factory would offer it: MCP tool records and one `call`. */
interface FakeServer {
  id: string;
  tools: Record<string, unknown>[];
  call: Exposed["call"];
}

/** A turn deadline far enough away that only the behavior under test ends a script. */
const TURN_MS = 30_000;
const NOW = 1_000_000;
const context = (provider = "fake", scriptCall?: (report: ScriptCallReport) => void): Context => ({
  runId: "run-1",
  provider,
  cwd: "/repo",
  controls: {
    idle: () => true,
    canRestore: () => false,
    reconnect: async () => {},
    ...(scriptCall ? { scriptCall } : {}),
  },
});
/** Stands in for the compatibility matrix: the provider these tests use has passed its smoke run. */
const tested = (provider: string) => provider === "fake";
const textResult = (value: unknown) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
});

function docs(seen: unknown[] = []): FakeServer {
  return {
    id: "docs",
    tools: [
      {
        name: "search",
        description: "Search the documentation for a phrase.",
        inputSchema: {
          type: "object",
          properties: { q: { type: "string" } },
          required: ["q"],
          additionalProperties: false,
        },
      },
      {
        name: "read-page",
        description: "Read one page by id.",
        inputSchema: { type: "object", properties: { id: { type: "integer" } } },
      },
      { name: "plain", description: "Answers with text that is not JSON." },
      { name: "structured", description: "Answers with structured content." },
      { name: "fail", description: "Always reports an error." },
      { name: "wait", description: "Never answers until aborted." },
    ],
    async call(name, args, signal) {
      seen.push([name, args]);
      if (name === "search") return textResult([{ id: 1, title: "kernel" }]);
      if (name === "read-page") return textResult({ ...args, body: "text" });
      if (name === "plain") return textResult("just words");
      if (name === "structured")
        return { content: [{ type: "text", text: "ignored" }], structuredContent: { n: 2 } };
      if (name === "fail")
        return { content: [{ type: "text", text: "no such page" }], isError: true };
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
    },
  };
}

/** The capability broker stand-in: records what a provider would be given. */
function broker() {
  const declared: Exposed[] = [];
  let revoked = 0;
  const expose: Expose = async (input) => {
    declared.push(input);
    return {
      descriptor: { name: input.id, command: "adapter", args: [], env: [] },
      revoke: async () => void revoked++,
    };
  };
  return { declared, expose, revoked: () => revoked };
}

/** A resource factory that offers `servers` the way the connector runtime does. */
function offering(service: CodeModeService, direct: Expose, servers: FakeServer[]) {
  const revokes: (() => Promise<void>)[] = [];
  const turns: string[] = [];
  let closed = 0;
  const factory: SessionResourceFactory = async (session) => {
    const descriptors = [];
    for (const server of servers) {
      const exposure = await service.exposeFor(session, direct)({ ...server, owner: "owner" });
      revokes.push(exposure.revoke);
      descriptors.push(exposure.descriptor);
    }
    return {
      servers: descriptors,
      beginTurn: () => void turns.push("begin"),
      endTurn: () => void turns.push("end"),
      close: async () => void closed++,
    };
  };
  return { factory, revokes, turns, closed: () => closed };
}

async function open(
  options: {
    servers?: FakeServer[];
    now?: () => number;
    provider?: string;
    applies?: (provider: string) => boolean;
    report?: (report: ScriptCallReport) => void;
  } = {},
) {
  const service = new CodeModeService({
    sandbox: createCodeSandbox(),
    now: options.now ?? (() => NOW),
    applies: options.applies ?? tested,
  });
  const wire = broker();
  const inner = offering(service, wire.expose, options.servers ?? [docs()]);
  const factory = service.wrap(inner.factory, wire.expose);
  if (!factory) throw new Error("expected a factory");
  const resources = await factory(context(options.provider, options.report));
  const call = async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    const script = wire.declared.find((entry) => entry.id === CODE_MODE_SERVER_NAME);
    if (!script) throw new Error("no script server was declared");
    const answer = (await script.call(
      name,
      args,
      signal ?? new AbortController().signal,
    )) as Answer;
    return { isError: answer.isError, body: JSON.parse(answer.content[0]?.text ?? "null") };
  };
  const run = (code: string) => call(CODE_MODE_EXECUTE_TOOL, { code });
  return { service, wire, inner, resources, call, run };
}

describe("code mode service", () => {
  it("applies where the matrix has it on, unless the person turned that provider off", async () => {
    const on = Object.keys(CODE_MODE_SUPPORT).filter((provider) => codeModeApplies(provider));
    expect(on.length).toBeGreaterThan(0);
    const off = new Set<string>();
    const asked: string[] = [];
    const service = createCodeMode((provider) => {
      asked.push(provider);
      return !off.has(provider);
    });
    const servers = async (provider: string) => {
      const wire = broker();
      const inner = offering(service, wire.expose, [docs()]);
      const resources = await service.wrap(inner.factory, wire.expose)?.(context(provider));
      return resources?.servers.map((server) => server.name);
    };
    for (const provider of on) expect(await servers(provider)).toEqual([CODE_MODE_SERVER_NAME]);
    // The choice is read when a session starts, so a change reaches the next session.
    const [first] = on;
    if (!first) throw new Error("expected a provider with Code Mode on");
    off.add(first);
    expect(await servers(first)).toEqual(["docs"]);
    off.delete(first);
    expect(await servers(first)).toEqual([CODE_MODE_SERVER_NAME]);
    expect(asked).toContain(first);
    // The setting cannot turn Code Mode on where the matrix has it off.
    expect(await servers("opencode")).toEqual(["docs"]);
    expect(await servers("my-own-agent")).toEqual(["docs"]);
  });

  it("follows the compatibility matrix by default", async () => {
    const applies = codeModeApplies;
    // A harness with a Code Mode of its own, and one outside the catalog, keep direct servers.
    for (const provider of ["opencode", "my-own-agent"]) {
      expect(codeModeApplies(provider)).toBe(false);
      const { resources } = await open({ provider, applies });
      expect(resources.servers.map((server) => server.name)).toEqual(["docs"]);
    }
    for (const [provider, support] of Object.entries(CODE_MODE_SUPPORT)) {
      const { resources } = await open({ provider, applies });
      expect(resources.servers.map((server) => server.name)).toEqual([
        support === "on" ? CODE_MODE_SERVER_NAME : "docs",
      ]);
    }
  });

  it("leaves a factory alone without a broker, and passes a missing factory through", () => {
    const service = new CodeModeService({ applies: tested });
    const factory: SessionResourceFactory = async () => {
      throw new Error("unused");
    };
    expect(service.wrap(factory, undefined)).toBe(factory);
    expect(service.wrap(undefined, broker().expose)).toBeUndefined();
  });

  it("declares one script server and withholds the session's own servers", async () => {
    const { resources, wire } = await open();
    expect(resources.servers.map((server) => server.name)).toEqual([CODE_MODE_SERVER_NAME]);
    // SEC-4.6.2: the provider is given the script server only, never the server behind it.
    expect(wire.declared.map((entry) => entry.id)).toEqual([CODE_MODE_SERVER_NAME]);
    expect(wire.declared[0]?.tools.map((tool) => tool.name)).toEqual([
      CODE_MODE_SEARCH_TOOL,
      CODE_MODE_EXECUTE_TOOL,
    ]);
    expect(wire.declared[0]?.tools.map((tool) => tool.annotations)).toMatchObject([
      { readOnlyHint: true },
      { readOnlyHint: false },
    ]);
  });

  it("declares nothing when the session has no tools to offer", async () => {
    const { resources, wire } = await open({ servers: [] });
    expect(resources.servers).toEqual([]);
    expect(wire.declared).toEqual([]);
  });

  it("keeps direct servers for a provider the rule leaves out", async () => {
    const { resources, wire } = await open({ provider: "opencode" });
    expect(resources.servers.map((server) => server.name)).toEqual(["docs"]);
    expect(wire.declared.map((entry) => entry.id)).toEqual(["docs"]);
  });

  it("finds tools by name and description and shows the name a script calls", async () => {
    const { call } = await open();
    expect(await call(CODE_MODE_SEARCH_TOOL, { limit: 20 })).toMatchObject({
      isError: false,
      body: { total: 6 },
    });
    const byName = await call(CODE_MODE_SEARCH_TOOL, { query: "read" });
    expect(byName.body.total).toBe(1);
    expect(byName.body.tools[0]).toContain("Read one page by id.");
    expect(byName.body.tools[0]).toContain("docs__read_page(");

    // "page" matches one tool's name; "search" another's. Both are found, name hits first.
    const ranked = await call(CODE_MODE_SEARCH_TOOL, { query: "phrase search" });
    expect(ranked.body.tools[0]).toContain("docs__search(");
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
    ] as const)
      expect(await call(name, args)).toMatchObject({
        isError: true,
        body: { ok: false, error: { kind: "request" } },
      });
  });

  it("runs a script against the session's tools and reports value, logs and calls", async () => {
    const seen: unknown[] = [];
    const { run, resources } = await open({ servers: [docs(seen)] });
    resources.beginTurn(NOW + TURN_MS);
    const answer = await run(
      `const hits = await tools.docs__search({ q: "kernel" });
       console.log("hits", hits.length);
       return (await tools.docs__read_page({ id: hits[0].id })).body;`,
    );
    expect(answer.isError).toBe(false);
    expect(answer.body).toMatchObject({
      ok: true,
      value: "text",
      logs: ["hits 1"],
      calls: [
        { name: "docs__search", status: "ok" },
        { name: "docs__read_page", status: "ok" },
      ],
    });
    expect(answer.body).not.toHaveProperty("refusedCalls");
    // The upstream receives its own tool name and the script's arguments.
    expect(seen).toEqual([
      ["search", { q: "kernel" }],
      ["read-page", { id: 1 }],
    ]);
  });

  it("records each tool call with the run when it starts and when it ends, by server and tool only", async () => {
    const reports: ScriptCallReport[] = [];
    let now = NOW;
    const { run, resources } = await open({
      now: () => now,
      report: (report) => {
        reports.push(report);
        // The clock moves between a call's two records, so its duration is known.
        now += 5;
      },
    });
    resources.beginTurn(NOW + TURN_MS);
    const code = `const hits = await tools.docs__search({ q: "secret phrase" });
       try { await tools.docs__fail({}); } catch {}
       return (await tools.docs__read_page({ id: hits[0].id })).body;`;
    expect((await run(code)).isError).toBe(false);
    expect(reports.map(({ index, server, tool, status }) => [index, server, tool, status])).toEqual(
      [
        [0, "docs", "search", "in_progress"],
        [0, "docs", "search", "ok"],
        [1, "docs", "fail", "in_progress"],
        [1, "docs", "fail", "error"],
        // The upstream's own tool name, not the name the script used for it.
        [2, "docs", "read-page", "in_progress"],
        [2, "docs", "read-page", "ok"],
      ],
    );
    // One script run, named the same on every record and keyed by its text.
    expect(new Set(reports.map((report) => report.script)).size).toBe(1);
    expect(new Set(reports.map((report) => report.key))).toEqual(
      new Set([codeModeScriptKey(code)]),
    );
    expect(reports.filter((report) => report.status !== "in_progress")).toSatisfy(
      (ended: ScriptCallReport[]) => ended.every((report) => report.durationMs === 5),
    );
    // SEC-4.6.7: no argument and no result reaches the record.
    expect(JSON.stringify(reports)).not.toContain("secret phrase");
    expect(JSON.stringify(reports)).not.toContain("kernel");
    // A second run of the same script is a different run with the same key.
    const before = reports.length;
    await run(code);
    expect(reports[before]?.script).not.toBe(reports[0]?.script);
    expect(reports[before]?.key).toBe(reports[0]?.key);
  });

  it("records a call the turn's end cancelled, and a failing record never fails the call", async () => {
    const reports: ScriptCallReport[] = [];
    const server = docs();
    let started: (() => void) | undefined;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const call = server.call.bind(server);
    server.call = (name, args, signal) => {
      if (name === "wait") started?.();
      return call(name, args, signal);
    };
    const { run, resources } = await open({
      servers: [server],
      report: (report) => {
        reports.push(report);
        throw new Error("the run is gone");
      },
    });
    resources.beginTurn(NOW + TURN_MS);
    expect((await run("return (await tools.docs__search({ q: 'a' })).length;")).body).toMatchObject(
      {
        ok: true,
        value: 1,
      },
    );
    const pending = run("return await tools.docs__wait();");
    await waiting;
    resources.endTurn();
    await pending;
    expect(reports.map(({ tool, status }) => [tool, status])).toEqual([
      ["search", "in_progress"],
      ["search", "ok"],
      ["wait", "in_progress"],
      ["wait", "cancelled"],
    ]);
  });

  it("gives a script structured content, parsed JSON text or plain text", async () => {
    const seen: unknown[] = [];
    const { run, resources } = await open({ servers: [docs(seen)] });
    resources.beginTurn(NOW + TURN_MS);
    const answer = await run(
      `return [await tools.docs__structured(), await tools.docs__plain(), await tools.docs__search({ q: "a" })];`,
    );
    expect(answer.body.value).toEqual([{ n: 2 }, "just words", [{ id: 1, title: "kernel" }]]);
    // A call without arguments reaches the upstream as an empty object.
    expect(seen[0]).toEqual(["structured", {}]);
    const bad = await run(`return await tools.docs__search("kernel");`);
    expect(bad.body.error.message).toContain("Tool arguments must be an object.");
  });

  it("stops at a failed call, keeps the earlier effect and never repeats a call", async () => {
    const seen: unknown[] = [];
    const { run, resources } = await open({ servers: [docs(seen)] });
    resources.beginTurn(NOW + TURN_MS);
    const answer = await run(
      `await tools.docs__read_page({ id: 4 });
       await tools.docs__fail({});
       await tools.docs__read_page({ id: 5 });`,
    );
    // SEC-4.6.4: the ordered call log comes back after a failure, and nothing ran twice.
    expect(answer).toMatchObject({
      isError: true,
      body: {
        ok: false,
        error: { kind: "script", message: "Error: no such page" },
        calls: [
          { name: "docs__read_page", status: "ok" },
          { name: "docs__fail", status: "error" },
        ],
      },
    });
    expect(seen).toEqual([
      ["read-page", { id: 4 }],
      ["fail", {}],
    ]);
  });

  it("lets a script handle a failed call and continue", async () => {
    const { run, resources } = await open();
    resources.beginTurn(NOW + TURN_MS);
    const answer = await run(
      `try { await tools.docs__fail({}); } catch (error) { return "handled: " + error.message; }`,
    );
    expect(answer.body).toMatchObject({ ok: true, value: "handled: no such page" });
  });

  it("refuses a script outside a turn and after the deadline", async () => {
    let now = NOW;
    const { run, resources, inner } = await open({ now: () => now });
    expect((await run("return 1;")).body.error.message).toBe(
      "A script can run only during an active turn",
    );
    resources.beginTurn(NOW + TURN_MS);
    expect((await run("return 1;")).body.value).toBe(1);
    now = NOW + TURN_MS;
    expect((await run("return 1;")).isError).toBe(true);
    now = NOW;
    resources.endTurn();
    expect((await run("return 1;")).isError).toBe(true);
    // The wrapped factory's own turn boundaries still run.
    expect(inner.turns).toEqual(["begin", "end"]);
  });

  it("ends a running script and its tool call when the turn ends", async () => {
    const server = docs();
    let started: (() => void) | undefined;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const call = server.call;
    server.call = (name, args, signal) => {
      if (name === "wait") started?.();
      return call(name, args, signal);
    };
    const { run, resources } = await open({ servers: [server] });
    resources.beginTurn(NOW + TURN_MS);
    const pending = run("return await tools.docs__wait();");
    await waiting;
    resources.endTurn();
    const answer = await pending;
    // SEC-4.6.3: the script and its in-flight call end with the turn.
    expect(answer).toMatchObject({ isError: true, body: { error: { kind: "cancelled" } } });
    expect(answer.body.calls).toMatchObject([{ name: "docs__wait", status: "cancelled" }]);
  });

  it("ends a script when the provider cancels the request", async () => {
    const { call, resources } = await open();
    resources.beginTurn(NOW + TURN_MS);
    const answer = await call(CODE_MODE_EXECUTE_TOOL, { code: "return 1;" }, AbortSignal.abort());
    expect(answer.body.error.kind).toBe("cancelled");
  });

  it("withdraws a revoked server's tools at once", async () => {
    const { call, run, resources, inner } = await open();
    resources.beginTurn(NOW + TURN_MS);
    expect((await run(`return (await tools.docs__plain());`)).body.value).toBe("just words");
    await inner.revokes[0]?.();
    expect((await call(CODE_MODE_SEARCH_TOOL, {})).body.total).toBe(0);
    const answer = await run(`return await tools.docs__plain();`);
    expect(answer).toMatchObject({ isError: true, body: { ok: false, calls: [] } });
  });

  it("shares one script server between the factories of a session", async () => {
    const service = new CodeModeService({ now: () => NOW, applies: tested });
    const wire = broker();
    const first = offering(service, wire.expose, []);
    const second = offering(service, wire.expose, [docs()]);
    const third = offering(service, wire.expose, [
      { id: "notes", tools: [{ name: "list" }], call: async () => textResult(["a"]) },
    ]);
    const session = context();
    const opened = [];
    for (const inner of [first, second, third]) {
      const factory = service.wrap(inner.factory, wire.expose);
      if (!factory) throw new Error("expected a factory");
      opened.push(await factory(session));
    }
    // The first factory with tools declares the server; the others add to it.
    expect(opened.map((resources) => resources.servers.length)).toEqual([0, 1, 0]);
    expect(wire.declared.map((entry) => entry.id)).toEqual([CODE_MODE_SERVER_NAME]);
    for (const resources of opened) resources.beginTurn(NOW + TURN_MS);
    const answer = (await wire.declared[0]?.call(
      CODE_MODE_EXECUTE_TOOL,
      { code: "return [await tools.notes__list(), await tools.docs__plain()];" },
      new AbortController().signal,
    )) as Answer;
    expect(JSON.parse(answer.content[0]?.text ?? "null").value).toEqual([["a"], "just words"]);

    // The script server goes with the last factory, and closing twice changes nothing.
    await opened[1]?.close();
    await opened[1]?.close();
    await opened[0]?.close();
    expect(wire.revoked()).toBe(0);
    await opened[2]?.close();
    expect(wire.revoked()).toBe(1);
    expect([first.closed(), second.closed(), third.closed()]).toEqual([1, 2, 1]);

    // Another session of the same service starts with nothing.
    const other = await service.wrap(first.factory, wire.expose)?.(context());
    expect(other?.servers).toEqual([]);
  });

  it("keeps the first owner of a name when two tools sanitize to the same one", async () => {
    const { call, run, resources } = await open({
      servers: [
        {
          id: "a",
          tools: [{ name: "do-it" }, { name: "do.it" }, { description: "no name" }],
          call: async (name) => textResult(name),
        },
      ],
    });
    resources.beginTurn(NOW + TURN_MS);
    expect((await call(CODE_MODE_SEARCH_TOOL, {})).body.total).toBe(1);
    expect((await run("return await tools.a__do_it();")).body.value).toBe("do-it");
  });

  it("returns cut JSON text, flagged, when the value is too large to return whole", async () => {
    const service = new CodeModeService({
      sandbox: createCodeSandbox({ limits: { resultBytes: 16, calls: 1 } }),
      now: () => NOW,
      applies: tested,
    });
    const wire = broker();
    const resources = await service.wrap(
      offering(service, wire.expose, [docs()]).factory,
      wire.expose,
    )?.(context());
    resources?.beginTurn(NOW + TURN_MS);
    const answer = (await wire.declared[0]?.call(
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

  it("writes nothing about a script to the console", async () => {
    // SEC-4.6.7: the service has no logging port; this guards against one being added.
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    try {
      const { run, resources } = await open();
      resources.beginTurn(NOW + TURN_MS);
      await run(`console.log("marker-1"); await tools.docs__fail({ secret: "marker-2" });`);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("stops scripts, revokes its capability and closes the wrapped factory on close", async () => {
    const { run, resources, wire, inner } = await open();
    resources.beginTurn(NOW + TURN_MS);
    await resources.close();
    expect(wire.revoked()).toBe(1);
    expect(inner.closed()).toBe(1);
    expect((await run("return 1;")).isError).toBe(true);
  });

  it("closes the wrapped factory when the script server cannot be declared", async () => {
    const service = new CodeModeService({ applies: tested });
    const refuse: McpRuntimePorts["expose"] = async () => {
      throw new Error("broker unavailable");
    };
    const inner = offering(service, refuse, [docs()]);
    await expect(service.wrap(inner.factory, refuse)?.(context())).rejects.toThrow(
      "broker unavailable",
    );
    expect(inner.closed()).toBe(1);
  });
});
