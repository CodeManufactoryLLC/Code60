import { existsSync, rmSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEV_TELEMETRY_CURRENT,
  DEV_TELEMETRY_FILE,
  type DevTelemetryHandle,
  describeError,
  devTelemetry,
  devTelemetryRequested,
  startDevTelemetry,
  telemetryPreview,
} from "./dev-telemetry.js";

const ON = { CODE60_DEV_TELEMETRY: "1" };
let directory: string;
let handles: DevTelemetryHandle[];

beforeEach(async () => {
  directory = join(await mkdtemp(join(tmpdir(), "code60-dev-telemetry-")), "telemetry");
  handles = [];
});
afterEach(async () => {
  for (const handle of handles) await handle.stop();
  await rm(join(directory, ".."), { recursive: true, force: true });
});

const start = (options: Partial<Parameters<typeof startDevTelemetry>[0]> = {}) => {
  const handle = startDevTelemetry({ env: ON, directory, proc: "test", ...options });
  handles.push(handle);
  return handle;
};

async function records(): Promise<Record<string, unknown>[]> {
  await devTelemetry().flush();
  const lines: Record<string, unknown>[] = [];
  for (const entry of (await readdir(directory)).sort()) {
    if (!DEV_TELEMETRY_FILE.test(entry)) continue;
    for (const line of (await readFile(join(directory, entry), "utf8")).split("\n"))
      if (line) lines.push(JSON.parse(line) as Record<string, unknown>);
  }
  return lines;
}

describe("dev telemetry", () => {
  it("stays a no-op and touches nothing unless the environment asks for it", async () => {
    expect(devTelemetryRequested({})).toBe(false);
    expect(devTelemetryRequested({ CODE60_DEV_TELEMETRY: "0" })).toBe(false);
    expect(devTelemetryRequested({ CODE60_DEV_TELEMETRY: "true" })).toBe(true);
    const listeners = process.listenerCount("unhandledRejection");
    const handle = startDevTelemetry({ env: {}, directory, proc: "test", probes: true });
    expect(handle.telemetry.enabled).toBe(false);
    expect(devTelemetry().enabled).toBe(false);
    devTelemetry().event("ignored");
    devTelemetry().span("ignored").end();
    devTelemetry().swallowed("task")(new Error("ignored"));
    await expect(devTelemetry().time("ignored", async () => 7)).resolves.toBe(7);
    await devTelemetry().flush();
    expect(process.listenerCount("unhandledRejection")).toBe(listeners);
    expect(existsSync(directory)).toBe(false);
    await handle.stop();
  });

  it("writes spans, events, errors and metrics with a pointer to the current file", async () => {
    const { telemetry } = start();
    expect(devTelemetry()).toBe(telemetry);
    telemetry.event("thing.happened", { count: 2 }, { runId: "run-1" });
    telemetry.metric("thing.size", 42, { unit: "bytes" });
    const span = telemetry.span("thing.work", { step: 1 });
    span.set({ more: true });
    span.end({ done: true });
    telemetry.span("thing.broken").fail(new Error("broke"), { why: "test" });
    telemetry.swallowed("background")(new TypeError("ignored on purpose"));
    const written = await records();
    const byName = (name: string) => written.find((record) => record.name === name);
    expect(byName("telemetry.started")).toMatchObject({ kind: "event", proc: "test", v: 1 });
    expect(byName("thing.happened")).toMatchObject({
      kind: "event",
      attrs: { count: 2 },
      ctx: { runId: "run-1" },
    });
    expect(byName("thing.size")).toMatchObject({ kind: "metric", value: 42 });
    expect(byName("thing.work")).toMatchObject({
      kind: "span",
      outcome: "ok",
      attrs: { step: 1, more: true, done: true },
    });
    expect(typeof byName("thing.work")?.durMs).toBe("number");
    expect(byName("thing.broken")).toMatchObject({
      outcome: "failed",
      err: { name: "Error", message: "broke" },
    });
    expect(byName("gateway.swallowed")).toMatchObject({
      kind: "error",
      attrs: { task: "background" },
      err: { name: "TypeError" },
    });
    const current = JSON.parse(await readFile(join(directory, DEV_TELEMETRY_CURRENT), "utf8"));
    expect(current).toMatchObject({ proc: "test", pid: process.pid });
  });

  it("links spans started inside a timed function to their parent", async () => {
    const { telemetry } = start();
    const result = await telemetry.time("outer", async (span) => {
      span.set({ phase: "outer" });
      await telemetry.time("inner", async () => undefined);
      telemetry.event("inside");
      return "done";
    });
    expect(result).toBe("done");
    await expect(
      telemetry.time("rejects", async () => {
        throw new Error("nope");
      }),
    ).rejects.toThrow("nope");
    const written = await records();
    const outer = written.find((record) => record.name === "outer") as {
      ctx: { traceId: string; spanId: string };
      attrs: unknown;
    };
    const inner = written.find((record) => record.name === "inner") as { ctx: unknown };
    expect(outer.attrs).toEqual({ phase: "outer" });
    expect(inner.ctx).toMatchObject({
      traceId: outer.ctx.traceId,
      parentSpanId: outer.ctx.spanId,
    });
    expect(written.find((record) => record.name === "inside")?.ctx).toMatchObject({
      parentSpanId: outer.ctx.spanId,
    });
    expect(written.find((record) => record.name === "rejects")).toMatchObject({
      outcome: "failed",
      err: { message: "nope" },
    });
  });

  it("keeps prompts and payloads but removes credentials", async () => {
    const { telemetry } = start();
    // Assembled at runtime, as in diagnostics.test.ts, so secret scanning never sees a literal.
    const secret = ["sk", "proj", "Ab9x".repeat(8)].join("-");
    const circular: Record<string, unknown> = { prompt: "Refactor the queue please" };
    circular.self = circular;
    telemetry.event("payload", {
      circular,
      header: `Authorization: Bearer ${secret}`,
      big: 10n,
      when: new Date(0),
      bytes: Buffer.from("abc"),
      list: new Set([1, 2]),
      skip: undefined,
    });
    const record = (await records()).find((item) => item.name === "payload") as {
      attrs: Record<string, unknown>;
    };
    expect(JSON.stringify(record)).not.toContain(secret);
    expect(record.attrs).toMatchObject({
      circular: { prompt: "Refactor the queue please", self: "[circular]" },
      big: "10",
      when: "1970-01-01T00:00:00.000Z",
      bytes: "[3 bytes]",
      list: [1, 2],
    });
    expect("skip" in record.attrs).toBe(false);
  });

  it("describes errors with causes and repository-relative stacks", () => {
    const error = new Error("outer", { cause: Object.assign(new Error("inner"), { code: "EIO" }) });
    const described = describeError(error);
    expect(described.cause).toMatchObject({ message: "inner", code: "EIO" });
    expect(described.stack).toContain("src/platform/dev-telemetry.test.ts");
    expect(described.stack).not.toContain(process.cwd());
    expect(describeError("plain")).toEqual({ name: "string", message: "plain" });
    expect(describeError({ a: 1 })).toEqual({ name: "object", message: '{"a":1}' });
  });

  it("previews large values and leaves small ones alone", () => {
    expect(telemetryPreview({ a: 1 })).toEqual({ a: 1 });
    const large = telemetryPreview({ text: "x".repeat(100) }, 20) as {
      preview: string;
      chars: number;
    };
    expect(large.preview).toHaveLength(20);
    expect(large.chars).toBeGreaterThan(100);
  });

  it("bounds records, counts what it drops and rolls over full segments", async () => {
    const { telemetry } = start({
      limits: { queueBytes: 4096, recordChars: 2048, segmentBytes: 1024 },
    });
    telemetry.event("huge", { text: "y".repeat(10_000) });
    for (let index = 0; index < 100; index++) telemetry.event("flood", { index });
    await telemetry.flush();
    for (let index = 0; index < 20; index++) telemetry.event("after", { index });
    const written = await records();
    expect(written.find((record) => record.name === "huge")?.attrs).toMatchObject({
      truncated: true,
    });
    const dropped = written.find((record) => record.name === "telemetry.dropped");
    expect(dropped?.value).toBeGreaterThan(0);
    const segments = (await readdir(directory)).filter((entry) => DEV_TELEMETRY_FILE.test(entry));
    expect(segments.length).toBeGreaterThan(1);
  });

  it("removes expired and excess files from earlier launches at start", async () => {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(directory, { recursive: true });
    const old = `${String(Date.now() - 10 * 86_400_000).padStart(13, "0")}-aaaaaaaaaaaa-0000.jsonl`;
    const recent = `${Date.now() - 1000}-bbbbbbbbbbbb-0000.jsonl`;
    await writeFile(join(directory, old), "{}\n");
    await writeFile(join(directory, recent), `${"z".repeat(4000)}\n`);
    await writeFile(join(directory, "unrelated.txt"), "keep");
    start({ limits: { totalBytes: 1000 } });
    await devTelemetry().flush();
    const entries = await readdir(directory);
    expect(entries).not.toContain(old);
    expect(entries).not.toContain(recent);
    expect(entries).toContain("unrelated.txt");
  });

  it("shares one recorder between owners and stops with the last one", async () => {
    const first = start();
    const second = start();
    expect(second.telemetry).toBe(first.telemetry);
    await first.stop();
    expect(devTelemetry().enabled).toBe(true);
    await second.stop();
    expect(devTelemetry().enabled).toBe(false);
    await first.stop();
  });

  it("records unhandled rejections and still lets Node crash when nothing else listens", async () => {
    const others = process.listeners("unhandledRejection");
    start({ probes: true });
    // A crash can come before the directory exists (Windows creates it asynchronously);
    // remove it so the crash hooks must create it again rather than lose their records.
    await devTelemetry().flush();
    rmSync(directory, { recursive: true, force: true });
    const ours = process.listeners("unhandledRejection").at(-1) as (reason: unknown) => void;
    const reason = new Error("nobody caught me");
    // Vitest listens too, so the recorder only records here.
    expect(() => ours(reason)).not.toThrow();
    for (const listener of others) process.off("unhandledRejection", listener);
    try {
      expect(() => ours(reason)).toThrow("nobody caught me");
    } finally {
      for (const listener of others) process.on("unhandledRejection", listener);
    }
    const monitor = process.listeners("uncaughtExceptionMonitor").at(-1) as (
      error: unknown,
      origin: string,
    ) => void;
    monitor(reason, "uncaughtException");
    monitor(new Error("thrown"), "uncaughtException");
    const written = await records();
    expect(written.filter((record) => record.name === "process.unhandled_rejection")).toHaveLength(
      2,
    );
    // The rethrown rejection is not recorded twice.
    expect(written.filter((record) => record.name === "process.uncaught_exception")).toHaveLength(
      1,
    );
  });
});
