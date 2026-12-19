import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CpuTickTotals } from "../platform/index.js";
import { UsageStore } from "../usage/index.js";
import { MissionControlService } from "./mission-control.js";

type UsageTurnObservation = Parameters<UsageStore["record"]>[0];

const tempDirs: string[] = [];

function createTempUsageStore(now: () => number): UsageStore {
  const dir = mkdtempSync(join(tmpdir(), "code60-mission-control-"));
  tempDirs.push(dir);
  return new UsageStore(dir, { now });
}

function makeTurn(atMs: number, totalTokens: number, turn = 1): UsageTurnObservation {
  const inputTokens = Math.floor(totalTokens * 0.7);
  const outputTokens = totalTokens - inputTokens;
  return {
    at: new Date(atMs).toISOString(),
    provider: "codex",
    model: "gpt-5",
    sessionId: "sess-1",
    turn,
    stopReason: "end_turn",
    durationMs: 1_200,
    attribution: { surface: "relay" },
    reported: { totalTokens, inputTokens, outputTokens },
    reportedScope: "turn",
    context: {
      usedBefore: 0,
      usedAfter: totalTokens,
      peakUsed: totalTokens,
      windowSize: 128_000,
      snapshots: [],
      updatesCount: 1,
      compacted: false,
    },
    observed: {
      promptChars: 100,
      promptBytes: 100,
      promptCodeRatio: 0,
      messageChars: 200,
      messageBytes: 200,
      messageCodeRatio: 0,
      thoughtChars: 0,
      thoughtBytes: 0,
      toolCallCount: 0,
      toolWaves: 0,
      toolPayloadChars: 0,
      toolPayloadBytes: 0,
      rawAcpBytes: 300,
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("MissionControlService", () => {
  it("hydrates cumulative token history from UsageStore while preserving honest pre-startup gaps for CPU and running agents", () => {
    const baseMs = Date.parse("2026-11-28T12:00:00.000Z");
    let nowMs = baseMs;
    const usage = createTempUsageStore(() => nowMs);
    try {
      // Historical turns recorded 40m and 20m BEFORE Mission Control starts.
      usage.record(makeTurn(baseMs - 40 * 60_000, 1_500, 1));
      usage.record(makeTurn(baseMs - 20 * 60_000, 2_500, 2));

      let cpuTicks: CpuTickTotals = { idle: 10_000, total: 20_000 };
      let diskUsed = 62.4;
      let diskReads = 0;
      let activeAgents = 2;
      let workingAgents = 1;
      let openCases = 4;

      const service = new MissionControlService({
        now: () => nowMs,
        readCpuTicks: () => cpuTicks,
        readDiskUsedPercent: () => {
          diskReads++;
          return diskUsed;
        },
        runningAgents: () => activeAgents,
        workingAgents: () => workingAgents,
        openDebugCases: () => openCases,
        usageTokens: (start, end, bucketMs, count) =>
          usage.cumulativeTokenSeries(start, end, bucketMs, count),
      });

      service.start();
      // Advance 5s and emit live ACP/turn events before sampling.
      nowMs += 5_000;
      service.eventSink("turn_started");
      service.eventSink("acp_payload");
      service.eventSink("acp_payload");
      service.eventSink("thought");
      service.eventSink("tool_call");
      cpuTicks = { idle: 10_600, total: 21_000 }; // busy = 400 / 1000 = 40%
      diskUsed = 70.0; // Should remain cached within the 30s disk probe interval.
      activeAgents = 3;
      workingAgents = 2;
      openCases = 5;
      service.sample();
      expect(service.headerMetrics()).toEqual({
        workingAgents: 2,
        runningAgents: 3,
        diskUsedPercent: 62.4,
      });

      // Advance another 5s with a new turn completing and more events.
      nowMs += 5_000;
      service.eventSink("acp_payload");
      service.eventSink("tool_call");
      service.eventSink("tool_call");
      service.eventSink("turn_ended");
      usage.record(makeTurn(nowMs - 500, 1_000, 3));
      cpuTicks = { idle: 10_800, total: 22_000 }; // busy = 800 / 1000 = 80%
      activeAgents = 1;
      workingAgents = 1;
      openCases = 2;
      service.sample();

      // Emit one more unsampled event right before snapshot() to verify immediate visibility.
      service.eventSink("thought");

      const snap = service.snapshot({ window: "1h" });
      service.stop();

      expect(snap.window).toBe("1h");
      expect(snap.timestamps).toHaveLength(240);
      expect(snap.bucketMs).toBe(15_000);
      expect(snap.usageUnavailable).toBe(false);
      expect(diskReads).toBe(1);

      const tokens = snap.series.find((s) => s.id === "estimated-token-spend");
      const cpu = snap.series.find((s) => s.id === "cpu-utilization");
      const disk = snap.series.find((s) => s.id === "disk-space");
      const agents = snap.series.find((s) => s.id === "running-agents");
      const working = snap.series.find((s) => s.id === "working-agents");
      const openDebug = snap.series.find((s) => s.id === "open-debug-cases");
      const toolCalls = snap.series.find((s) => s.id === "event-tool-calls");
      const thoughts = snap.series.find((s) => s.id === "event-thoughts");
      const acpPayloads = snap.series.find((s) => s.id === "event-acp-payloads");
      const turnsStarted = snap.series.find((s) => s.id === "event-turns-started");
      const turnsEnded = snap.series.find((s) => s.id === "event-turns-ended");

      expect(tokens?.values[0]).toBe(0);
      expect(tokens?.latest).toBe(5_000);
      expect(tokens?.peak).toBe(5_000);
      // Cumulative token series must be monotonically non-decreasing.
      for (let i = 1; i < (tokens?.values.length ?? 0); i++) {
        expect(tokens?.values[i] ?? 0).toBeGreaterThanOrEqual(tokens?.values[i - 1] ?? 0);
      }

      // Pre-startup buckets must remain null (never fabricated as 0).
      expect(cpu?.values[0]).toBeNull();
      expect(disk?.values[0]).toBeNull();
      expect(agents?.values[0]).toBeNull();
      expect(working?.values[0]).toBeNull();
      expect(openDebug?.values[0]).toBeNull();
      expect(toolCalls?.values[0]).toBeNull();
      // Final bucket aggregates sampled ticks (mean CPU = 60%, cached disk = 62.4%, peak running = 3, peak working = 2).
      expect(cpu?.latest).toBe(60);
      expect(cpu?.peak).toBe(60);
      expect(disk?.latest).toBe(62.4);
      expect(disk?.peak).toBe(62.4);
      expect(agents?.latest).toBe(3);
      expect(agents?.peak).toBe(3);
      expect(working?.latest).toBe(2);
      expect(working?.peak).toBe(2);
      // Open Debugger cases are a peak count like agents.
      expect(openDebug?.latest).toBe(5);
      expect(openDebug?.peak).toBe(5);
      // Event metrics sum across sampled ticks plus pending in-flight delta.
      expect(toolCalls?.total).toBe(3);
      expect(thoughts?.total).toBe(2);
      expect(acpPayloads?.total).toBe(3);
      expect(turnsStarted?.total).toBe(1);
      expect(turnsEnded?.total).toBe(1);
    } finally {
      usage.close();
    }
  });

  it("smooths single-bucket timer jitter while keeping genuine multi-bucket sleep gaps unplotted", () => {
    const baseMs = Date.parse("2026-11-28T13:00:00.000Z");
    let nowMs = baseMs;
    let cpuTicks: CpuTickTotals = { idle: 0, total: 1_000 };
    let agents = 1;

    const service = new MissionControlService({
      now: () => nowMs,
      sampleIntervalMs: 5_000,
      readCpuTicks: () => cpuTicks,
      runningAgents: () => agents,
      usageTokens: (_s, _e, _b, count) => ({
        values: new Array<number>(count).fill(0),
        unavailable: false,
      }),
    });

    service.start();
    // Simulate a 20-second sleep gap first (should stay null!).
    nowMs += 20_000;
    cpuTicks = { idle: 500, total: 2_000 }; // 50%
    agents = 2;
    service.sample();

    // Now simulate slight timer drift: 5_200ms then 4_900ms (continuous <= 10_000ms).
    nowMs += 5_200;
    cpuTicks = { idle: 800, total: 3_000 }; // 70%
    agents = 4;
    service.sample();

    nowMs += 5_000;
    cpuTicks = { idle: 1_100, total: 4_000 }; // 70%
    agents = 4;
    service.sample();

    const snap = service.snapshot({ window: "5m" });
    service.stop();

    const cpu = snap.series.find((s) => s.id === "cpu-utilization");
    const agentsSeries = snap.series.find((s) => s.id === "running-agents");
    expect(snap.timestamps).toHaveLength(60);
    // Bucket 54 (initial sample), buckets 55-57 (20s sleep gap) remain null.
    expect(agentsSeries?.values[55]).toBeNull();
    expect(agentsSeries?.values[56]).toBeNull();
    // Recent continuous samples are populated.
    expect(cpu?.latest).toBe(70);
    expect(agentsSeries?.latest).toBe(4);
  });

  it("enforces bounded retention across 24h windows and handles unavailable usage stores gracefully", () => {
    const baseMs = Date.parse("2026-11-28T14:00:00.000Z");
    let nowMs = baseMs;
    let totalTicks = 1_000;
    let idleTicks = 500;

    const service = new MissionControlService({
      now: () => nowMs,
      sampleIntervalMs: 5_000,
      retentionMs: 60_000, // 1 minute custom retention for fast pruning test
      readCpuTicks: () => ({ idle: idleTicks, total: totalTicks }),
      runningAgents: () => 1,
      usageTokens: (_s, _e, _b, count) => ({
        values: new Array<number>(count).fill(0),
        unavailable: true,
      }),
    });

    service.start();
    for (let i = 0; i < 20; i++) {
      nowMs += 5_000;
      totalTicks += 1_000;
      idleTicks += 800; // 20% CPU
      service.sample();
    }

    const snap = service.snapshot({ window: "24h" });
    service.stop();

    expect(snap.window).toBe("24h");
    expect(snap.timestamps).toHaveLength(240);
    expect(snap.bucketMs).toBe(360_000);
    expect(snap.usageUnavailable).toBe(true);
    const cpu = snap.series.find((s) => s.id === "cpu-utilization");
    expect(cpu?.latest).toBe(20);
  });

  it("retains a bounded newest-first live event stream and respects recordInStream deduplication", () => {
    const baseMs = Date.parse("2026-11-28T15:00:00.000Z");
    let nowMs = baseMs;
    const service = new MissionControlService({
      now: () => nowMs,
      maxEvents: 3,
      readCpuTicks: () => ({ idle: 500, total: 1_000 }),
      runningAgents: () => 1,
      usageTokens: (_s, _e, _b, count) => ({
        values: new Array<number>(count).fill(0),
        unavailable: false,
      }),
    });

    service.start();
    nowMs += 1_000;
    service.recordEvent("turn_started", {
      agent: "claude",
      surface: "relay",
      summary: "Prompt dispatched (12 chars)",
    });
    nowMs += 500;
    service.recordEvent("acp_payload", {
      agent: "claude",
      surface: "relay",
      updateType: "tool_call",
      recordInStream: false,
    });
    service.recordEvent("tool_call", {
      agent: "claude",
      surface: "relay",
      toolName: "Read file",
      status: "running",
    });
    nowMs += 500;
    service.recordEvent("thought", {
      agent: "claude",
      surface: "relay",
      summary: `Line one\n\n  ${"x".repeat(300)}`,
    });
    nowMs += 500;
    service.recordEvent("turn_ended", {
      agent: "claude",
      surface: "relay",
      status: "end_turn",
    });

    const snap = service.snapshot({ window: "30s" });
    service.stop();

    expect(snap.events).toHaveLength(3);
    expect(snap.events.map((e) => e.kind)).toEqual(["turn_ended", "thought", "tool_call"]);
    expect(snap.events[0]?.summary).toBe("Turn end_turn");
    expect(snap.events[0]?.agent).toBe("claude");
    expect(snap.events[0]?.surface).toBe("relay");
    expect(snap.events[1]?.summary.length).toBeLessThanOrEqual(240);
    expect(snap.events[1]?.summary).not.toContain("\n");
    expect(snap.events[2]?.summary).toBe("Read file, running");

    const acpSeries = snap.series.find((s) => s.id === "event-acp-payloads");
    expect(acpSeries?.total).toBe(1);
  });
});
