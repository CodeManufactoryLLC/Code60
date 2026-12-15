import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  DEV_TELEMETRY_FILE,
  type DevTelemetryHandle,
  startDevTelemetry,
} from "../platform/index.js";
import type { RunEvent } from "./record-schemas.js";
import { RunTelemetry } from "./run-telemetry.js";

let directory: string;
let handle: DevTelemetryHandle;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "code60-run-telemetry-"));
});
afterEach(async () => {
  await handle?.stop();
  await rm(directory, { recursive: true, force: true });
});

const event = (body: Record<string, unknown>) =>
  ({ runId: "run-1", at: "2026-12-04T00:00:00.000Z", ...body }) as RunEvent;

async function written() {
  await handle.telemetry.flush();
  const lines: {
    name: string;
    outcome?: string;
    durMs?: number;
    attrs?: Record<string, unknown>;
    ctx?: unknown;
  }[] = [];
  for (const entry of await readdir(join(directory, "t")))
    if (DEV_TELEMETRY_FILE.test(entry))
      for (const line of (await readFile(join(directory, "t", entry), "utf8")).split("\n"))
        if (line) lines.push(JSON.parse(line));
  return lines;
}

it("does nothing while telemetry is off", async () => {
  handle = startDevTelemetry({ env: {}, directory: join(directory, "t"), proc: "test" });
  new RunTelemetry("run-1", "claude").observe(event({ type: "message", text: "hi" }));
  await expect(readdir(join(directory, "t"))).rejects.toThrow();
});

it("records every run event and derives turn, tool and permission spans", async () => {
  handle = startDevTelemetry({
    env: { CODE60_DEV_TELEMETRY: "1" },
    directory: join(directory, "t"),
    proc: "test",
  });
  const run = new RunTelemetry("run-1", "claude");
  const tool = (toolCallId: string, status: string) =>
    event({
      type: "toolCall",
      toolCallId,
      title: `Edit ${toolCallId}`,
      kind: "edit",
      status,
      mcp: { server: "fs" },
    });
  for (const item of [
    event({ type: "prompt", turn: 1, text: "Fix the queue", origin: "automatic" }),
    event({ type: "prompt", turn: 2, text: "Actually, fix the cache" }),
    tool("a", "pending"),
    event({
      type: "permission",
      toolCallId: "a",
      title: "Edit a",
      kind: "edit",
      decision: "allowed",
      by: "user",
    }),
    event({
      type: "permission",
      toolCallId: "unknown",
      title: "x",
      kind: "edit",
      decision: "denied",
      by: "policy",
    }),
    tool("a", "in_progress"),
    tool("a", "completed"),
    tool("b", "failed"),
    tool("c", "cancelled"),
    tool("d", "pending"),
    event({ type: "message", text: "Done" }),
    event({ type: "turnEnd", turn: 2, stopReason: "end_turn", outcome: "finished" }),
    event({ type: "prompt", turn: 3, text: "Again" }),
    event({ type: "turnEnd", turn: 3, stopReason: "refusal" }),
    event({ type: "prompt", turn: 4, text: "Stop" }),
    event({ type: "turnEnd", turn: 4, stopReason: "cancelled", outcome: "cancelled" }),
  ])
    run.observe(item);
  const records = await written();
  expect(records.filter((record) => record.name === "run.event")).toHaveLength(16);
  expect(records.find((record) => record.name === "run.event")).toMatchObject({
    attrs: { type: "prompt", text: "Fix the queue", agent: "claude" },
    ctx: { runId: "run-1" },
  });
  const turns = records.filter((record) => record.name === "run.turn");
  expect(turns.map((turn) => [turn.attrs?.turn, turn.outcome])).toEqual([
    [1, "cancelled"],
    [2, "ok"],
    [3, "failed"],
    [4, "cancelled"],
  ]);
  const tools = records.filter((record) => record.name === "run.tool_call");
  expect(tools.map((item) => [item.attrs?.toolCallId, item.outcome, item.attrs?.status])).toEqual([
    ["a", "ok", "completed"],
    ["b", "failed", "failed"],
    ["c", "cancelled", "cancelled"],
    ["d", "cancelled", "unfinished"],
  ]);
  expect(tools[0]?.attrs).toMatchObject({ mcpServer: "fs", toolKind: "edit" });
  const waits = records.filter((record) => record.name === "run.permission_wait");
  expect(waits.map((wait) => [wait.outcome, typeof wait.durMs])).toEqual([
    ["ok", "number"],
    ["cancelled", "undefined"],
  ]);
});

it("records limited turns as ok and keeps refusals and legacy failures as failed", async () => {
  handle = startDevTelemetry({
    env: { CODE60_DEV_TELEMETRY: "1" },
    directory: join(directory, "t"),
    proc: "test",
  });
  const run = new RunTelemetry("run-1", "claude");
  const turn = (n: number, stopReason: string, outcome: string) => {
    run.observe(event({ type: "prompt", turn: n, text: `Turn ${n}` }));
    run.observe(event({ type: "turnEnd", turn: n, stopReason, outcome }));
  };
  turn(1, "max_tokens", "limited");
  turn(2, "max_turn_requests", "limited");
  turn(3, "refusal", "failed");
  turn(4, "max_tokens", "failed");
  const turns = (await written()).filter((record) => record.name === "run.turn");
  expect(
    turns.map((item) => [
      item.attrs?.turn,
      item.outcome,
      item.attrs?.runOutcome,
      item.attrs?.stopReason,
    ]),
  ).toEqual([
    [1, "ok", "limited", "max_tokens"],
    [2, "ok", "limited", "max_turn_requests"],
    [3, "failed", "failed", "refusal"],
    [4, "failed", "failed", "max_tokens"],
  ]);
});
