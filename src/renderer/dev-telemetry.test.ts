import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DevTelemetryIngestRecord } from "../bridge/index.js";
import { ingestError, RendererTelemetry } from "./dev-telemetry.js";

type Listener = (event: Record<string, unknown>) => void;

function fakeWindow() {
  const listeners = new Map<string, Listener>();
  const target = {
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    location: { hash: "#/home" },
  } as unknown as Window;
  return {
    target,
    fire: (type: string, event: Record<string, unknown>) => listeners.get(type)?.(event),
  };
}

const NOW = new Date("2026-12-04T12:00:00.000Z");

describe("renderer dev telemetry", () => {
  let sent: DevTelemetryIngestRecord[][];
  let telemetry: RendererTelemetry;

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    telemetry = new RendererTelemetry(() => NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("captures nothing and passes operations straight through until enabled", async () => {
    telemetry.setTransport(async (records) => sent.push(records));
    telemetry.record({ kind: "event", name: "renderer.long_task" });
    const pending = Promise.resolve(5);
    expect(telemetry.operation("usage-report", pending)).toBe(pending);
    await telemetry.flush();
    expect(sent).toEqual([]);
  });

  it("records browser errors, rejections and operation round trips, then sends them", async () => {
    const { target, fire } = fakeWindow();
    telemetry.enable(target);
    telemetry.enable(target);
    fire("error", {
      error: new TypeError("x is undefined"),
      filename: "app.js",
      lineno: 3,
      colno: 7,
    });
    fire("error", { message: "Script error." });
    fire("unhandledrejection", { reason: { code: 7 } });
    await expect(telemetry.operation("usage-report", Promise.resolve(1))).resolves.toBe(1);
    await expect(
      telemetry.operation("project-open", Promise.reject(new Error("gone"))),
    ).rejects.toThrow("gone");
    const ingest = Promise.resolve();
    expect(telemetry.operation("dev-telemetry-ingest", ingest)).toBe(ingest);
    telemetry.setTransport(async (records) => sent.push(records));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const [batch = []] = sent;
    expect(batch.map((record) => record.name)).toEqual([
      "renderer.error",
      "renderer.error",
      "renderer.unhandled_rejection",
      "renderer.operation",
      "renderer.operation",
    ]);
    expect(batch[0]).toMatchObject({
      ts: NOW.toISOString(),
      attrs: { filename: "app.js", line: 3, column: 7 },
      err: { name: "TypeError", message: "x is undefined" },
    });
    expect(batch[1]?.err).toEqual({ name: "string", message: "Script error." });
    expect(batch[2]?.err).toEqual({ name: "object", message: '{"code":7}' });
    expect(batch[4]).toMatchObject({ outcome: "failed", attrs: { operation: "project-open" } });
  });

  it("sends a full batch at once, keeps the queue bounded and survives a failed send", async () => {
    telemetry.enable(fakeWindow().target);
    for (let index = 0; index < 1200; index++)
      telemetry.record({ kind: "event", name: "renderer.long_task", attrs: { index } });
    let failures = 0;
    telemetry.setTransport(async (records) => {
      if (!failures++) throw new Error("offline");
      sent.push(records);
    });
    await vi.waitFor(() => expect(sent.flat().length).toBeGreaterThan(0));
    // The first batch was lost to the failed send; the rest of the newest 1000 arrive.
    expect(sent.flat().length).toBe(800);
    expect(sent.flat().at(-1)?.attrs).toEqual({ index: 1199 });
    telemetry.record({
      kind: "event",
      name: "renderer.long_task",
      attrs: { text: "q".repeat(70_000) },
    });
    telemetry.record({
      kind: "event",
      name: "renderer.long_task",
      attrs: Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [`k${index}`, "w".repeat(16_000)]),
      ),
    });
    await vi.advanceTimersByTimeAsync(2000);
    const [clipped, oversized] = sent.flat().slice(-2);
    expect(String(clipped?.attrs?.text)).toHaveLength(16_385);
    expect(oversized?.attrs).toEqual({ truncated: true });
  });

  it("records React errors and keeps React's default reporting", () => {
    const { target } = fakeWindow();
    telemetry.enable(target);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const options = telemetry.reactRootOptions();
    const failure = new Error("render failed");
    options.onUncaughtError(failure, { componentStack: "\n    at Page" });
    options.onCaughtError(failure, {});
    options.onRecoverableError(failure, { componentStack: undefined });
    expect(reportError).toHaveBeenCalledTimes(2);
    expect(consoleError).toHaveBeenCalledWith(failure);
    vi.unstubAllGlobals();
  });

  it("describes anything thrown within the ingest limits", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(ingestError(circular)).toEqual({ name: "object", message: "[object Object]" });
    expect(ingestError(undefined)).toEqual({ name: "undefined", message: "undefined" });
    const long = ingestError(new Error("m".repeat(100_000)));
    expect(long.message.length).toBeLessThan(65_536);
    expect(ingestError(Object.assign(new Error("x"), { name: "" })).name).toBe("Error");
  });
});
