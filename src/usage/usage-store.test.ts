import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UsageTurnObservation } from "../contracts/index.js";
import { openUsageStoreReadOnly, UsageStore } from "./usage-store.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "code60-usage-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function sampleObs(overrides: Partial<UsageTurnObservation> = {}): UsageTurnObservation {
  return {
    at: "2026-11-26T10:00:00.000Z",
    provider: "claude",
    model: "claude-sonnet-4",
    sessionId: "sess-a",
    turn: 1,
    stopReason: "end_turn",
    durationMs: 2_000,
    attribution: { surface: "project-chat", conversationId: "chat-1", runId: "run-1" },
    context: {
      usedBefore: 10_000,
      usedAfter: 15_000,
      peakUsed: 15_000,
      windowSize: 200_000,
      snapshots: [{ used: 15_000, size: 200_000 }],
      updatesCount: 1,
      compacted: false,
    },
    observed: {
      promptChars: 200,
      promptBytes: 200,
      promptCodeRatio: 0.1,
      messageChars: 400,
      messageBytes: 400,
      messageCodeRatio: 0.2,
      thoughtChars: 0,
      thoughtBytes: 0,
      toolCallCount: 2,
      toolWaves: 2,
      toolPayloadChars: 100,
      toolPayloadBytes: 100,
      rawAcpBytes: 1_000,
    },
    ...overrides,
  };
}

describe("UsageStore", () => {
  it("sums and lists the turns of named workflows, a review's with its helper", () => {
    const dir = tempDir();
    const now = Date.parse("2026-11-26T12:00:00.000Z");
    const store = new UsageStore(dir, { now: () => now });
    const reported = (totalTokens: number) => ({
      reported: { inputTokens: totalTokens, outputTokens: 0, totalTokens },
      reportedScope: "turn" as const,
    });
    try {
      expect(store.workflowTokenTotals([]).size).toBe(0);
      expect(store.workflowTokenTurns([])).toEqual([]);
      store.record(
        sampleObs({
          at: "2026-11-26T10:00:05.000Z",
          durationMs: 5_000,
          attribution: { surface: "workflow", workflowId: "build-1" },
          ...reported(1_000),
        }),
      );
      store.record(
        sampleObs({
          at: "2026-11-26T11:00:00.000Z",
          turn: 2,
          durationMs: 0,
          attribution: { surface: "helper", helperKind: "factory-review", workflowId: "build-1" },
          ...reported(300),
        }),
      );
      store.record(
        sampleObs({
          sessionId: "sess-b",
          attribution: { surface: "workflow", workflowId: "other" },
          ...reported(9),
        }),
      );
      expect([...store.workflowTokenTotals(["build-1", "build-1", "missing"])]).toEqual([
        ["build-1", 1_300],
      ]);
      expect(store.workflowTokenTurns(["build-1"])).toEqual([
        // Each turn as it started: its end less its duration.
        { startedAt: "2026-11-26T10:00:00.000Z", tokens: 1_000, helperKind: null },
        { startedAt: "2026-11-26T11:00:00.000Z", tokens: 300, helperKind: "factory-review" },
      ]);
      // The latest turns are kept when there are more than the limit.
      expect(store.workflowTokenTurns(["build-1"], 1)).toEqual([
        { startedAt: "2026-11-26T11:00:00.000Z", tokens: 300, helperKind: "factory-review" },
      ]);
    } finally {
      store.close();
    }
    // A store that could not open reads as no usage.
    const missing = openUsageStoreReadOnly(join(tempDir(), "absent"));
    expect(missing.workflowTokenTotals(["build-1"]).size).toBe(0);
    expect(missing.workflowTokenTurns(["build-1"])).toEqual([]);
  });

  it("sums the time of named conversations since a moment, counting only what came after it", () => {
    const store = new UsageStore(tempDir(), { now: () => Date.parse("2026-11-26T12:00:00.000Z") });
    const turn = (at: string, conversationId: string, number: number) =>
      store.record(
        sampleObs({
          ...{ at, turn: number, durationMs: 600_000 },
          attribution: { surface: "project-chat", conversationId },
        }),
      );
    try {
      turn("2026-11-25T23:00:00.000Z", "one", 1);
      turn("2026-11-26T00:04:00.000Z", "one", 2);
      turn("2026-11-26T09:00:00.000Z", "one", 3);
      turn("2026-11-26T09:00:00.000Z", "two", 4);
      turn("2026-11-26T09:00:00.000Z", "other", 5);
      const midnight = Date.parse("2026-11-26T00:00:00.000Z");
      expect(store.turnTime(["one", "two"], midnight)).toBe(24 * 60_000);
      expect(store.turnTime([], midnight)).toBe(0);
    } finally {
      store.close();
    }
  });

  it("sums and lists a spec's turns over its workflows and its chat, each turn once", () => {
    const dir = tempDir();
    const now = Date.parse("2026-11-26T12:00:00.000Z");
    const store = new UsageStore(dir, { now: () => now });
    const reported = (totalTokens: number) => ({
      reported: { inputTokens: totalTokens, outputTokens: 0, totalTokens },
      reportedScope: "turn" as const,
    });
    try {
      expect(store.specTokenTotals([]).size).toBe(0);
      expect(store.specTokenTurns([], [])).toEqual([]);
      // A turn of the spec's chat only.
      store.record(
        sampleObs({
          at: "2026-11-26T09:00:00.000Z",
          durationMs: 0,
          attribution: { surface: "project-chat", conversationId: "chat-a" },
          ...reported(100),
        }),
      );
      // A worker the chat dispatched, matching by conversation only.
      store.record(
        sampleObs({
          at: "2026-11-26T09:30:00.000Z",
          durationMs: 0,
          sessionId: "sess-w",
          attribution: { surface: "worker", runId: "run-w", conversationId: "chat-a" },
          ...reported(20),
        }),
      );
      // A turn matching both its workflow and its chat counts once.
      store.record(
        sampleObs({
          at: "2026-11-26T10:00:00.000Z",
          durationMs: 0,
          turn: 2,
          attribution: {
            surface: "helper",
            helperKind: "factory-review",
            workflowId: "build-a",
            conversationId: "chat-a",
          },
          ...reported(1_000),
        }),
      );
      // Another spec's chat-only turn, and an unlinked turn.
      store.record(
        sampleObs({
          sessionId: "sess-b",
          attribution: { surface: "project-chat", conversationId: "chat-b" },
          ...reported(7),
        }),
      );
      store.record(
        sampleObs({
          sessionId: "sess-x",
          attribution: { surface: "workflow", workflowId: "other" },
          ...reported(9),
        }),
      );
      // Ids beyond one batch: the matching ids sit past the first 500.
      const filler = Array.from({ length: 600 }, (_, index) => `unused-${index}`);
      const totals = store.specTokenTotals([
        {
          key: "spec-a",
          workflowIds: [...filler, "build-a"],
          conversationIds: [...filler, "chat-a"],
        },
        { key: "spec-b", workflowIds: [], conversationIds: ["chat-b"] },
        { key: "spec-c", workflowIds: ["missing"], conversationIds: ["missing-chat"] },
      ]);
      expect([...totals].sort()).toEqual([
        ["spec-a", 1_120],
        ["spec-b", 7],
      ]);
      expect(store.specTokenTurns([...filler, "build-a"], [...filler, "chat-a"])).toEqual([
        {
          startedAt: "2026-11-26T09:00:00.000Z",
          tokens: 100,
          helperKind: null,
          conversation: true,
        },
        { startedAt: "2026-11-26T09:30:00.000Z", tokens: 20, helperKind: null, conversation: true },
        {
          startedAt: "2026-11-26T10:00:00.000Z",
          tokens: 1_000,
          helperKind: "factory-review",
          conversation: false,
        },
      ]);
      // The latest turns are kept when there are more than the limit.
      expect(store.specTokenTurns(["build-a"], ["chat-a"], 2).map((turn) => turn.tokens)).toEqual([
        20, 1_000,
      ]);
      // Existing workflow reads still see only workflow matches.
      expect([...store.workflowTokenTotals(["build-a"])]).toEqual([["build-a", 1_000]]);
      expect(store.workflowTokenTurns(["build-a"])).toEqual([
        { startedAt: "2026-11-26T10:00:00.000Z", tokens: 1_000, helperKind: "factory-review" },
      ]);
    } finally {
      store.close();
    }
    // A store that could not open reads as no usage.
    const missing = openUsageStoreReadOnly(join(tempDir(), "absent"));
    expect(
      missing.specTokenTotals([
        { key: "spec-a", workflowIds: ["build-a"], conversationIds: ["chat-a"] },
      ]).size,
    ).toBe(0);
    expect(missing.specTokenTurns(["build-a"], ["chat-a"])).toEqual([]);
  });

  it("records, aggregates by provider/surface/hotspots, exports, reads offline, and clears", () => {
    const dir = tempDir();
    const now = Date.parse("2026-11-26T12:00:00.000Z");
    const store = new UsageStore(dir, { now: () => now });
    try {
      store.record(
        sampleObs({
          provider: "claude",
          model: "claude-sonnet-4",
          reported: {
            inputTokens: 20_000,
            outputTokens: 1_000,
            cachedReadTokens: 15_000,
            totalTokens: 21_000,
          },
          reportedScope: "turn",
          cost: { delta: 0.04, cumulative: 0.04, currency: "USD" },
        }),
      );
      store.record(
        sampleObs({
          at: "2026-11-26T11:00:00.000Z",
          provider: "codex",
          model: "gpt-5-codex",
          sessionId: "sess-wf",
          attribution: { surface: "workflow", workflowId: "wf-1", workflowStep: 0 },
          cost: { delta: 0.02, cumulative: 0.02, currency: "USD" },
        }),
      );
      store.record(
        sampleObs({
          at: "2026-11-26T11:30:00.000Z",
          provider: "opencode",
          model: null,
          sessionId: "sess-helper",
          attribution: { surface: "helper", helperKind: "chat-title" },
          context: {
            usedBefore: null,
            usedAfter: null,
            peakUsed: null,
            windowSize: null,
            snapshots: [],
            updatesCount: 0,
            compacted: false,
          },
        }),
      );

      const report = store.report({ range: "24h" });
      expect(report.totals.turns).toBe(3);
      expect(report.totals.exactTurns).toBe(1);
      expect(report.totals.derivedTurns).toBe(1);
      expect(report.totals.lowerBoundTurns).toBe(1);
      expect(report.totals.costs).toEqual([{ currency: "USD", amount: 0.06 }]);
      expect(report.providers).toHaveLength(3);
      expect(report.surfaces.map((s) => s.surface)).toContain("workflow");
      expect(report.surfaces.map((s) => s.helperKind)).toContain("chat-title");
      expect(report.hotspots.length).toBe(3);

      // Paged turn inspector
      const page = store.turns({ range: "24h", limit: 2, offset: 0 });
      expect(page.total).toBe(3);
      expect(page.turns).toHaveLength(2);
      expect(page.hasMore).toBe(true);

      // Exports
      const md = store.exportReport({ range: "24h", format: "markdown", includeTurns: true });
      expect(md.content).toContain("# Code60 Token Usage Report");
      expect(md.content).toContain("claude");
      expect(md.content).toContain("Turn Audit Log");

      const csv = store.exportReport({ range: "24h", format: "csv", includeTurns: true });
      expect(csv.content).toContain("est_total_tokens");
      expect(csv.content.trim().split("\n")).toHaveLength(4);

      const jsonExport = store.exportReport({ range: "24h", format: "json", includeTurns: true });
      const parsed = JSON.parse(jsonExport.content);
      expect(parsed.report.totals.turns).toBe(3);
      expect(parsed.turns).toHaveLength(3);

      // Read-only offline access
      const ro = openUsageStoreReadOnly(dir, () => now);
      try {
        expect(ro.report({ range: "24h" }).totals.turns).toBe(3);
      } finally {
        ro.close();
      }

      // Clear
      const cleared = store.clear();
      expect(cleared.deleted).toBe(3);
      expect(store.report({ range: "all" }).totals.turns).toBe(0);
    } finally {
      store.close();
    }
  });

  it("filters unknown-model turns and keeps hotspot keys unique per helper kind", () => {
    const dir = tempDir();
    const now = Date.parse("2026-11-26T12:00:00.000Z");
    const store = new UsageStore(dir, { now: () => now });
    try {
      // Two helpers in one session differ only by helper kind.
      for (const helperKind of ["chat-title", "search-summary"] as const)
        store.record(
          sampleObs({
            provider: "opencode",
            model: null,
            sessionId: "sess-helper",
            attribution: { surface: "helper", helperKind, runId: "run-h" },
          }),
        );
      store.record(sampleObs({ provider: "claude", model: "claude-sonnet-4" }));
      const report = store.report({ range: "24h" });
      // The report labels missing models "unknown"; filtering by that label must find them.
      expect(report.providers.flatMap((row) => row.models.map((model) => model.model))).toContain(
        "unknown",
      );
      expect(store.report({ range: "24h", model: "unknown" }).totals.turns).toBe(2);
      expect(store.report({ range: "24h", model: "claude-sonnet-4" }).totals.turns).toBe(1);
      for (const rows of [report.hotspots, report.sessions ?? []]) {
        const keys = rows.map((row) => row.key);
        expect(new Set(keys).size).toBe(keys.length);
      }
      expect(report.sessions?.filter((row) => row.sessionId === "sess-helper")).toHaveLength(2);
    } finally {
      store.close();
    }
  });
  it("handles missing database gracefully in read-only mode without creating files", () => {
    const dir = join(tempDir(), "nonexistent");
    const ro = openUsageStoreReadOnly(dir);
    try {
      const report = ro.report({ range: "7d" });
      expect(report.totals.turns).toBe(0);
      expect(report.status.unavailable).toBe(false);
    } finally {
      ro.close();
    }
  });

  it("enforces retention pruning by age and row cap", () => {
    const dir = tempDir();
    const now = Date.parse("2026-11-26T12:00:00.000Z");
    const store = new UsageStore(dir, { now: () => now, retentionDays: 30, maxRows: 2 });
    try {
      store.record(sampleObs({ at: "2026-09-01T10:00:00.000Z", sessionId: "old" }));
      store.record(sampleObs({ at: "2026-11-25T10:00:00.000Z", sessionId: "s1" }));
      store.record(sampleObs({ at: "2026-11-26T10:00:00.000Z", sessionId: "s2" }));
      store.record(sampleObs({ at: "2026-11-26T11:00:00.000Z", sessionId: "s3" }));
      store.prune();
      const page = store.turns({ range: "all", limit: 10 });
      expect(page.total).toBe(2);
      expect(page.turns.map((t) => t.sessionId)).toEqual(["s3", "s2"]);
    } finally {
      store.close();
    }
  });
});
