import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DevTelemetryRecord } from "../contracts/index.js";
import {
  parseTelemetryArgs,
  runTelemetryCli,
  selectFiles,
  type TelemetryFile,
  telemetryDirectory,
} from "./telemetry.js";
import {
  filterRecords,
  groupErrors,
  parseSince,
  parseTelemetryLines,
  repoFrame,
  spanKey,
  spanStats,
  summarize,
} from "./telemetry-analysis.js";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
let sequence = 0;
const at = (seconds: number) => new Date(NOW - 600_000 + seconds * 1000).toISOString();
const record = (
  name: string,
  fields: Partial<DevTelemetryRecord> & { seconds?: number } = {},
): DevTelemetryRecord => {
  const { seconds = sequence++, ...rest } = fields;
  return {
    v: 1,
    ts: at(seconds),
    launch: "aaaaaaaaaaaa",
    pid: 1,
    proc: "gateway",
    kind: "event",
    name,
    ...rest,
  };
};
const failure = (message: string, frame = "src/core/run.ts:10:5") => ({
  name: "Error",
  message,
  stack: `Error: ${message}\n    at thing (node:internal/x:1:1)\n    at run (${frame})`,
});

const FIXTURE: DevTelemetryRecord[] = [
  record("telemetry.started", { seconds: 0 }),
  ...[5, 7, 9, 2000, 11].map((durMs, index) =>
    record("gateway.operation", {
      kind: "span",
      durMs,
      outcome: "ok",
      attrs: { operation: "usage-report" },
      seconds: 10 + index,
    }),
  ),
  record("gateway.operation", {
    kind: "span",
    durMs: 3,
    outcome: "failed",
    attrs: { operation: "project-open" },
    err: failure("Project 42 is gone"),
    seconds: 20,
  }),
  record("gateway.operation", {
    kind: "span",
    durMs: 4,
    outcome: "failed",
    attrs: { operation: "project-open" },
    err: failure("Project 43 is gone"),
    seconds: 21,
  }),
  record("git.command", { kind: "span", durMs: 9000, attrs: { args: ["fetch"] }, seconds: 22 }),
  record("process.uncaught_exception", {
    kind: "error",
    err: {
      ...failure("boom", "src/gateway/server.ts:1:1"),
      cause: { name: "Error", message: "root" },
    },
    seconds: 30,
  }),
  record("process.event_loop_delay", {
    kind: "metric",
    value: 180,
    attrs: { p50: 2, max: 900 },
    seconds: 40,
  }),
  record("process.memory", {
    kind: "metric",
    value: 100e6,
    attrs: { heapUsed: 50e6 },
    seconds: 41,
  }),
  record("process.memory", {
    kind: "metric",
    value: 900e6,
    attrs: { heapUsed: 600e6 },
    seconds: 400,
  }),
  record("process.cpu", { kind: "metric", value: 20, seconds: 42 }),
  record("process.gc_pause", { durMs: 150, seconds: 43 }),
  record("renderer.long_task", { proc: "renderer", durMs: 300, seconds: 44 }),
  record("renderer.slow_interaction", { proc: "renderer", durMs: 250, seconds: 45 }),
  record("telemetry.dropped", { kind: "metric", value: 3, seconds: 46 }),
  record("run.event", {
    attrs: {
      type: "prompt",
      turn: 1,
      text: "Fix the queue",
      runId: "r1",
      at: "x",
      agent: "claude",
    },
    ctx: { runId: "r1" },
    seconds: 50,
  }),
  record("run.tool_call", {
    kind: "span",
    durMs: 1200,
    outcome: "ok",
    attrs: { toolKind: "edit", title: "Edit queue.ts" },
    ctx: { runId: "r1" },
    seconds: 51,
  }),
  record("acp.request_failed", {
    kind: "error",
    err: failure("socket hang up", "src/agents/acp-client.ts:5:5"),
    ctx: { runId: "r1" },
    seconds: 52,
  }),
];

describe("telemetry analysis", () => {
  it("parses lines and counts the unreadable ones", () => {
    const text = `${JSON.stringify(FIXTURE[0])}\nnot json\n{"v":2}\n\n${JSON.stringify(FIXTURE[1])}`;
    const parsed = parseTelemetryLines(text);
    expect(parsed.records).toHaveLength(2);
    expect(parsed.malformed).toBe(2);
  });

  it("filters by time, name prefix, attributes and run", () => {
    expect(filterRecords(FIXTURE, { name: "gateway." })).toHaveLength(7);
    expect(
      filterRecords(FIXTURE, { name: "gateway.operation", where: [["operation", "project-open"]] }),
    ).toHaveLength(2);
    expect(filterRecords(FIXTURE, { runId: "r1" })).toHaveLength(3);
    expect(filterRecords(FIXTURE, { sinceMs: Date.parse(at(300)) })).toHaveLength(1);
  });

  it("groups errors by source frame and names their repository frame", () => {
    expect(repoFrame(failure("x").stack)).toBe("src/core/run.ts:10:5");
    expect(repoFrame("Error\n    at node_modules/src/x.ts:1:1")).toBeUndefined();
    const groups = groupErrors(FIXTURE);
    expect(groups[0]).toMatchObject({ name: "gateway.operation", count: 2 });
    expect(groups.map((group) => group.name)).toContain("acp.request_failed");
    expect(groups.find((group) => group.name === "acp.request_failed")?.runIds).toEqual(["r1"]);
  });

  it("keys spans by what distinguishes them and ranks them by p95", () => {
    expect(spanKey(record("http.request", { attrs: { method: "GET", path: "/" } }))).toBe(
      "http.request GET /",
    );
    expect(spanKey(record("process.spawn", { attrs: { argv: ["/usr/bin/node", "x"] } }))).toBe(
      "process.spawn node",
    );
    expect(spanKey(record("acp.request", { attrs: { method: "session/prompt" } }))).toBe(
      "acp.request session/prompt",
    );
    expect(spanKey(record("renderer.operation", { attrs: { operation: "x" } }))).toBe(
      "renderer.operation x",
    );
    const stats = spanStats(FIXTURE);
    expect(stats[0]?.key).toBe("git.command fetch");
    const usage = stats.find((row) => row.key === "gateway.operation usage-report");
    expect(usage).toMatchObject({ count: 5, failed: 0, p50: 9, max: 2000 });
  });

  it("summarizes runtime health and says what to look at first", () => {
    const summary = summarize(FIXTURE);
    expect(summary.processes).toMatchObject({ gateway: FIXTURE.length - 2, renderer: 2 });
    expect(summary.eventLoop).toEqual({ samples: 1, worstP99Ms: 180, worstMaxMs: 900 });
    expect(summary.memory).toMatchObject({ startRss: 100e6, peakRss: 900e6, endHeap: 600e6 });
    expect(summary.dropped).toBe(3);
    const attention = summary.attention.join("\n");
    expect(summary.attention[0]).toMatch(/^CRASH process.uncaught_exception/);
    expect(attention).toContain("SLOW git.command fetch");
    expect(attention).toContain("SLOW gateway.operation usage-report");
    expect(attention).toContain("EVENT LOOP");
    expect(attention).toContain("GC pauses");
    expect(attention).toContain("MEMORY");
    expect(attention).toContain("BROWSER long tasks");
    expect(attention).toContain("BROWSER slow interactions");
    expect(attention).toContain("DROPPED 3");
    expect(summarize([]).attention).toEqual([]);
  });

  it("reads durations and ISO times for --since", () => {
    expect(parseSince("10m", NOW)).toBe(NOW - 600_000);
    expect(parseSince("2h", NOW)).toBe(NOW - 7_200_000);
    expect(parseSince("2026-12-04T11:00:00Z", NOW)).toBe(NOW - 3_600_000);
    expect(() => parseSince("soon", NOW)).toThrow("--since");
  });
});

describe("code60 telemetry", () => {
  let root: string;
  let directory: string;
  let output: string;
  const run = (...args: string[]) =>
    runTelemetryCli(
      [...args, "--dir", directory],
      {},
      {
        write: (text) => {
          output += text;
        },
        cwd: root,
        now: () => NOW,
      },
    );

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "code60-telemetry-cli-"));
    directory = join(root, "telemetry");
    await mkdir(directory);
    output = "";
    const lines = FIXTURE.map((item) => JSON.stringify(item)).join("\n");
    await writeFile(join(directory, `${NOW - 600_000}-aaaaaaaaaaaa-0000.jsonl`), `${lines}\n`);
    const old = join(directory, `${NOW - 9_000_000}-bbbbbbbbbbbb-0000.jsonl`);
    await writeFile(
      old,
      `${JSON.stringify(record("old.launch", { launch: "bbbbbbbbbbbb", seconds: -8000 }))}\n`,
    );
    // Launch selection reads modification times; pin them so the real clock never matters.
    const stamp = new Date(NOW - 8_000_000);
    await utimes(old, stamp, stamp);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("parses commands and options", () => {
    expect(parseTelemetryArgs([])).toMatchObject({ command: "summary", launch: "latest" });
    expect(parseTelemetryArgs(["--help"])).toBe("help");
    expect(parseTelemetryArgs(["help"])).toBe("help");
    expect(
      parseTelemetryArgs(["run", "r1", "--where", "a=b=c", "--top", "3", "--full", "-f", "--json"]),
    ).toMatchObject({
      command: "run",
      runId: "r1",
      top: 3,
      full: true,
      follow: true,
      json: true,
      filter: { runId: "r1", where: [["a", "b=c"]] },
    });
    expect(() => parseTelemetryArgs(["bogus"])).toThrow("Unknown telemetry command");
    expect(() => parseTelemetryArgs(["run"])).toThrow("run <runId>");
    expect(() => parseTelemetryArgs(["--top", "0"])).toThrow("positive integer");
    expect(() => parseTelemetryArgs(["--where", "novalue"])).toThrow("key=value");
    expect(() => parseTelemetryArgs(["--since"])).toThrow("needs a value");
    expect(() => parseTelemetryArgs(["--nope"])).toThrow("Unknown option");
  });

  it("finds the directory from a flag, the environment, the dev data root, then XDG", async () => {
    expect(telemetryDirectory("rel", {}, root)).toBe(join(root, "rel"));
    expect(telemetryDirectory(undefined, { CODE60_DEV_TELEMETRY_DIR: "x" }, root)).toBe(
      join(root, "x"),
    );
    const dev = join(root, "test-results", "dev", "state", "code60", "dev-telemetry");
    expect(telemetryDirectory(undefined, { XDG_STATE_HOME: join(root, "xdg") }, root)).toBe(
      join(root, "xdg", "code60", "dev-telemetry"),
    );
    await mkdir(dev, { recursive: true });
    expect(telemetryDirectory(undefined, {}, root)).toBe(dev);
  });

  it("selects the newest launch and launches still writing during it", () => {
    const file = (launch: string, started: number, modified: number): TelemetryFile => ({
      path: `${started}-${launch}`,
      launch,
      started,
      modified,
    });
    const files = [file("old", 1, 2), file("shell", 5, 100), file("gateway", 50, 60)];
    expect(selectFiles(files, "latest").map((item) => item.launch)).toEqual(["shell", "gateway"]);
    expect(selectFiles(files, "all")).toHaveLength(3);
    expect(selectFiles(files, "ol").map((item) => item.launch)).toEqual(["old"]);
    expect(selectFiles([], "latest")).toEqual([]);
  });

  it("prints a summary an agent can act on", async () => {
    await run("summary");
    expect(output).toContain("## Look here first");
    expect(output).toContain("CRASH process.uncaught_exception");
    expect(output).toContain("caused by Error: root");
    expect(output).toContain("| git.command fetch | 1 |");
    expect(output).toContain("event loop: worst p99 180 ms");
    expect(output).not.toContain("old.launch");
    output = "";
    await run("summary", "--launch", "all", "--json");
    expect(JSON.parse(output).window.records).toBe(FIXTURE.length + 1);
  });

  it("lists errors, slow spans, spans, a run timeline and the tail", async () => {
    await run("errors", "--limit", "1");
    expect(output).toContain("x2 gateway.operation");
    expect(output).toContain("more groups");
    output = "";
    await run("errors", "--name", "nothing");
    expect(output).toBe("No errors.\n");
    output = "";
    await run("slow", "--top", "1");
    expect(output).toContain("git.command fetch");
    output = "";
    await run("spans", "--name", "gateway.operation", "--where", "operation=project-open");
    expect(output.trim().split("\n")).toHaveLength(2);
    output = "";
    await run("run", "r1");
    expect(output).toContain("event run.event");
    expect(output).toContain('prompt {"turn":1,"text":"Fix the queue"}');
    expect(output).toContain("span run.tool_call 1.20 s");
    expect(output).toContain("✖ Error: socket hang up");
    await expect(run("run", "missing")).rejects.toThrow("No telemetry for run missing");
    output = "";
    await run("tail", "--limit", "2", "--since", "10m");
    expect(output.trim().split("\n")).toHaveLength(2);
  });

  it("explains names, reports its path and clears only telemetry files", async () => {
    await run("names");
    expect(output).toContain("gateway.operation");
    output = "";
    await run("path", "--json");
    expect(JSON.parse(output)).toMatchObject({ directory, files: 2 });
    await writeFile(join(directory, "keep.txt"), "x");
    output = "";
    await run("clear", "--yes");
    expect(output).toBe("Deleted 2 files.\n");
    expect(await readdir(directory)).toEqual(["keep.txt"]);
    output = "";
    await run("clear", "--yes");
    expect(output).toContain("No dev telemetry files");
    await expect(
      runTelemetryCli(
        ["summary", "--dir", join(root, "missing")],
        {},
        {
          write: () => {},
          cwd: root,
          now: () => NOW,
        },
      ),
    ).rejects.toThrow("CODE60_DEV_TELEMETRY=1");
  });

  it("prints help", async () => {
    await run("--help");
    expect(output).toContain("Usage: code60 telemetry");
  });
});
