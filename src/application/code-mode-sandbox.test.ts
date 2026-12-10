import { describe, expect, it } from "vitest";
import {
  CODE_MODE_LIMITS,
  type CodeModeResult,
  codeModeResultSchema,
  codeModeToolName,
} from "../bridge/index.js";
import { type CodeSandboxTool, createCodeSandbox } from "./code-mode-sandbox.js";

/** Long enough that only the limit under test can end a script; the turn would supply this. */
const TURN_MS = 30_000;
/** A deliberately small time budget for scripts that must be stopped. */
const SHORT_MS = 250;

const SEARCH = codeModeToolName("docs", "search");
const READ = codeModeToolName("docs", "read");
const FAIL = codeModeToolName("docs", "fail");
const NEVER = codeModeToolName("docs", "never");

/** Fake connector tools. `never` settles only when the sandbox aborts it. */
function fakeTools(seen: unknown[] = []): CodeSandboxTool[] {
  return [
    {
      name: SEARCH,
      async call(args) {
        seen.push(args);
        return [
          { id: 1, title: "kernel" },
          { id: 2, title: "ledger" },
        ];
      },
    },
    { name: READ, call: async (args) => ({ ...(args as object), body: "text" }) },
    {
      name: FAIL,
      async call() {
        throw new Error("upstream refused");
      },
    },
    {
      name: NEVER,
      call: (_, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
        ),
    },
  ];
}

function run(code: string, options: Parameters<typeof createCodeSandbox>[0] = {}, extra = {}) {
  return createCodeSandbox(options).run({ code, tools: fakeTools(), timeMs: TURN_MS, ...extra });
}

function failed(result: CodeModeResult) {
  if (result.ok) throw new Error(`expected a failure, got ${result.result}`);
  return result;
}

function value(result: CodeModeResult): unknown {
  if (!result.ok) throw new Error(`expected success, got ${result.error.message}`);
  return JSON.parse(result.result);
}

describe("code mode sandbox", () => {
  it("composes tool calls and returns the value, logs and ordered call log", async () => {
    const seen: unknown[] = [];
    let tick = 0;
    const result = await createCodeSandbox({ now: () => (tick += 5) }).run({
      code: `
        const hits = await tools.${SEARCH}({ q: "kernel" });
        const pages = await Promise.all(hits.map((hit) => tools.${READ}({ id: hit.id })));
        console.log("pages", pages.length);
        return pages.map((page) => page.id);`,
      tools: fakeTools(seen),
      timeMs: TURN_MS,
    });

    expect(value(result)).toEqual([1, 2]);
    expect(seen).toEqual([{ q: "kernel" }]);
    expect(result.calls.map((call) => [call.name, call.status])).toEqual([
      [SEARCH, "ok"],
      [READ, "ok"],
      [READ, "ok"],
    ]);
    expect(result.calls.every((call) => call.durationMs > 0)).toBe(true);
    expect(result.logs).toEqual(["pages 2"]);
    expect(result).toMatchObject({ refusedCalls: 0, logsTruncated: false, resultTruncated: false });
    expect(codeModeResultSchema.parse(result)).toEqual(result);
  });

  it("returns null for a script that returns nothing", async () => {
    expect(value(await run("const x = 1;"))).toBeNull();
  });

  it("lets a script catch a tool error and records it", async () => {
    const result = await run(
      `try { await tools.${FAIL}(); } catch (error) { return error.message; }`,
    );
    expect(value(result)).toBe("upstream refused");
    expect(result.calls).toMatchObject([{ name: FAIL, status: "error" }]);
  });

  it("reports an uncaught tool error and keeps the calls made before it", async () => {
    const result = failed(await run(`await tools.${SEARCH}({}); await tools.${FAIL}();`));
    expect(result.error).toEqual({ kind: "script", message: "Error: upstream refused" });
    expect(result.calls.map((call) => call.status)).toEqual(["ok", "error"]);
    expect(codeModeResultSchema.parse(result)).toEqual(result);
  });

  it("reports thrown errors and syntax errors as script failures", async () => {
    expect(failed(await run(`throw new TypeError("bad input");`)).error).toEqual({
      kind: "script",
      message: "TypeError: bad input",
    });
    expect(failed(await run("return (;")).error.kind).toBe("script");
  });

  it("stops a script that spins", async () => {
    const result = failed(await run("while (true) {}", {}, { timeMs: SHORT_MS }));
    expect(result.error.kind).toBe("timeout");
    expect(result.calls).toEqual([]);
  });

  it("stops a script whose tool never answers and aborts that tool", async () => {
    const result = failed(await run(`return await tools.${NEVER}();`, {}, { timeMs: SHORT_MS }));
    expect(result.error.kind).toBe("timeout");
    expect(result.calls).toMatchObject([{ name: NEVER, status: "cancelled" }]);
  });

  it("caps the time budget at the configured limit", async () => {
    const result = failed(await run("while (true) {}", { limits: { timeMs: SHORT_MS } }));
    expect(result.error.kind).toBe("timeout");
  });

  it("enforces the memory limit", async () => {
    const result = failed(
      await run(`const held = []; while (true) held.push("x".repeat(1048576) + held.length);`, {
        limits: { memoryBytes: 16 * 1024 * 1024 },
      }),
    );
    expect(result.error).toMatchObject({ kind: "script" });
    expect(result.error.message).toContain("out of memory");
  });

  it("survives unbounded recursion", async () => {
    const result = failed(await run("const f = (n) => f(n + 1) + 1; return f(0);"));
    expect(result.error.kind).toBe("script");
  });

  it("refuses calls beyond the call budget", async () => {
    const result = await run(
      `let made = 0;
       try { for (;;) { await tools.${SEARCH}({}); made++; } } catch (error) { return [made, error.message]; }`,
      { limits: { calls: 3 } },
    );
    expect(value(result)).toEqual([3, "Call limit of 3 reached."]);
    expect(result.calls).toHaveLength(3);
    expect(result.refusedCalls).toBe(1);
  });

  it("cancels a running script and reports the call it interrupted", async () => {
    const controller = new AbortController();
    const tools = fakeTools();
    const never = tools.find((tool) => tool.name === NEVER);
    if (!never) throw new Error("missing fake tool");
    const pending = createCodeSandbox().run({
      code: `return await tools.${NEVER}();`,
      tools: [
        {
          name: NEVER,
          call(args, signal) {
            // Cancel only once the script is known to be waiting on the tool.
            queueMicrotask(() => controller.abort());
            return never.call(args, signal);
          },
        },
      ],
      timeMs: TURN_MS,
      signal: controller.signal,
    });
    const result = failed(await pending);
    expect(result.error.kind).toBe("cancelled");
    expect(result.calls).toMatchObject([{ name: NEVER, status: "cancelled" }]);
  });

  it("does not start when the caller has already cancelled", async () => {
    const result = failed(await run("return 1;", {}, { signal: AbortSignal.abort() }));
    expect(result.error.kind).toBe("cancelled");
  });

  it("refuses a script larger than the size limit without running it", async () => {
    const result = failed(
      await run(`return "${"é".repeat(40)}";`, { limits: { scriptBytes: 64 } }),
    );
    expect(result.error).toEqual({
      kind: "limit",
      message: "The script is larger than 64 bytes.",
    });
    expect(result.calls).toEqual([]);
  });

  it("truncates an oversized result on a character boundary and says so", async () => {
    const result = await run(`return "é".repeat(100);`, { limits: { resultBytes: 12 } });
    expect(result).toMatchObject({ ok: true, resultTruncated: true });
    // The opening quote is one byte, so eleven bytes remain: five two-byte characters fit.
    expect(result.ok && result.result).toBe(`"${"é".repeat(5)}`);
  });

  it("truncates console output at the log budget and says so", async () => {
    const result = await run(
      `console.log("first"); console.log("second line"); console.log("x");`,
      {
        limits: { logBytes: 9 },
      },
    );
    expect(result.logs).toEqual(["first", "seco"]);
    expect(result.logsTruncated).toBe(true);
  });

  it("bounds error messages", async () => {
    const result = failed(
      await run(`throw new Error("x".repeat(500));`, { limits: { errorChars: 20 } }),
    );
    expect(result.error.message).toHaveLength(20);
  });

  // SEC-4.6.1
  it("gives a script no ambient authority", async () => {
    const names = [
      "process",
      "require",
      "fetch",
      "setTimeout",
      "setInterval",
      "WebSocket",
      "Worker",
    ];
    const result = await run(
      `return ${JSON.stringify(names)}.filter((name) => typeof globalThis[name] !== "undefined");`,
    );
    expect(value(result)).toEqual([]);
    const imported = await run(
      `try { await import("node:fs"); return "imported"; } catch { return "blocked"; }`,
    );
    expect(value(imported)).toBe("blocked");
  });

  it("shares no state between two runs", async () => {
    const sandbox = createCodeSandbox();
    const request = { tools: fakeTools(), timeMs: TURN_MS };
    await sandbox.run({
      ...request,
      code: `globalThis.kept = 1; Object.prototype.polluted = 1; store("key", 5); return 1;`,
    });
    const second = await sandbox.run({
      ...request,
      code: `return [typeof kept, ({}).polluted ?? null, load("key") ?? null];`,
    });
    expect(value(second)).toEqual(["undefined", null, null]);
  });

  it("reports a sandbox failure when two tools share a name", async () => {
    const [first] = fakeTools();
    if (!first) throw new Error("missing fake tool");
    const result = failed(
      await createCodeSandbox().run({ code: "return 1;", tools: [first, first], timeMs: TURN_MS }),
    );
    expect(result.error.kind).toBe("sandbox");
  });
});

describe("code mode contracts", () => {
  it("builds identifier-safe tool names", () => {
    expect(codeModeToolName("docs", "search")).toBe("docs__search");
    expect(codeModeToolName("my-server", "read.file")).toBe("my_server__read_file");
    expect(codeModeToolName("9lives", "get")).toBe("_9lives__get");
  });

  it("keeps the default budgets within the schema's bounds", () => {
    expect(CODE_MODE_LIMITS.calls).toBeGreaterThan(0);
    expect(CODE_MODE_LIMITS.resultBytes).toBeLessThan(8 * 1024 * 1024);
  });
});
