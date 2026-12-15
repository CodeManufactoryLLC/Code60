import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  ApplicationClient,
  HeartbeatSnapshot,
  MissionControlMetricId,
  MissionControlSnapshot,
  OrchestrationChat,
  WorkflowRecord,
} from "../bridge/index.js";
import { ChatPage } from "./chat-page.js";
import {
  computePlotGeometry,
  DEFAULT_CHART_DIMENSIONS,
  formatMetricValue,
  nearestBucketIndex,
  niceDomainMax,
  smoothSeriesValues,
} from "./mission-control-chart.js";
import {
  type MissionControlChatContext,
  MissionControlChatDrawer,
} from "./mission-control-chat-drawer.js";
import { MissionControlEventStream } from "./mission-control-events.js";
import {
  collectHeartbeatStreamRuns,
  MissionControlHeartbeatSidebar,
} from "./mission-control-heartbeat.js";
import { MissionControlPage } from "./mission-control-page.js";
import {
  MissionControlWorkflows,
  partitionMissionControlWorkflows,
} from "./mission-control-workflows.js";
import type { NavigationActions } from "./navigation-actions.js";

function sampleSnapshot(): MissionControlSnapshot {
  const start = Date.parse("2026-11-28T12:00:00.000Z");
  const timestamps = Array.from({ length: 6 }, (_, i) => start + (i + 1) * 5_000);
  return {
    generatedAt: new Date(start + 30_000).toISOString(),
    startedAt: new Date(start + 10_000).toISOString(),
    window: "5m",
    windowStartMs: start,
    windowEndMs: start + 30_000,
    sampleIntervalMs: 5_000,
    bucketMs: 5_000,
    timestamps,
    usageUnavailable: false,
    events: [],
    series: [
      {
        id: "estimated-token-spend",
        label: "Estimated token spend (total)",
        shortLabel: "Token spend",
        group: "overview",
        unit: "tokens",
        scaleMode: "auto",
        values: [0, 500, 1_500, 1_500, 4_200, 5_000],
        latest: 5_000,
        peak: 5_000,
      },
      {
        id: "cpu-utilization",
        label: "CPU utilization",
        shortLabel: "CPU",
        group: "overview",
        unit: "percent",
        scaleMode: "percent",
        values: [null, null, 24.5, 42.0, 38.5, 51.2],
        latest: 51.2,
        peak: 51.2,
      },
      {
        id: "disk-space",
        label: "Disk space used",
        shortLabel: "Disk used",
        group: "overview",
        unit: "percent",
        scaleMode: "percent",
        values: [null, null, 61.0, 61.0, 61.2, 61.2],
        latest: 61.2,
        peak: 61.2,
      },
      {
        id: "running-agents",
        label: "Running agents",
        shortLabel: "Running agents",
        group: "overview",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 1, 3, 2, 2],
        latest: 2,
        peak: 3,
      },
      {
        id: "working-agents",
        label: "Working agents",
        shortLabel: "Working agents",
        group: "overview",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 1, 2, 1, 1],
        latest: 1,
        peak: 2,
      },
      {
        id: "event-tool-calls",
        label: "Tool calls",
        shortLabel: "Tool calls",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 2, 5, 0, 1],
        latest: 1,
        peak: 5,
        total: 8,
      },
      {
        id: "event-thoughts",
        label: "Thoughts",
        shortLabel: "Thoughts",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 1, 3, 1, 0],
        latest: 0,
        peak: 3,
        total: 5,
      },
      {
        id: "event-acp-payloads",
        label: "ACP payloads",
        shortLabel: "ACP payloads",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 6, 14, 2, 3],
        latest: 3,
        peak: 14,
        total: 25,
      },
      {
        id: "event-turns-started",
        label: "Turns started",
        shortLabel: "Turns started",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 1, 1, 0, 0],
        latest: 0,
        peak: 1,
        total: 2,
      },
      {
        id: "event-turns-ended",
        label: "Turns ended",
        shortLabel: "Turns ended",
        group: "events",
        unit: "count",
        scaleMode: "auto",
        values: [null, null, 0, 1, 1, 0],
        latest: 0,
        peak: 1,
        total: 2,
      },
    ],
  };
}

describe("mission-control-chart geometry and formatting", () => {
  it("normalizes multi-metric series onto 0–100% scale and switches to native Y-axis when one metric is isolated", () => {
    const snap = sampleSnapshot();

    const multi = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>([
        "estimated-token-spend",
        "cpu-utilization",
        "disk-space",
        "running-agents",
        "working-agents",
      ]),
    );
    expect(multi.mode).toBe("normalized");
    expect(multi.yAxisTitle).toBe("");
    expect(multi.yGridlines).toHaveLength(5);
    expect(multi.yGridlines[0]).toBe(multi.plotBottom);
    expect(multi.yGridlines.at(-1)).toBe(multi.plotTop);
    expect(multi.xTicks.every((t) => /\b(AM|PM)\b/i.test(t.label))).toBe(true);
    expect(multi.series).toHaveLength(5);
    // Narrow workbench panels get fewer time labels so they never overlap.
    const narrow = computePlotGeometry(snap, new Set<MissionControlMetricId>(["cpu-utilization"]), {
      width: 280,
      height: 200,
    });
    expect(narrow.xTicks.length).toBeLessThanOrEqual(3);

    // Pre-startup null buckets must not be plotted into pointsByIndex.
    const cpu = multi.series.find((s) => s.series.id === "cpu-utilization");
    expect(cpu?.pointsByIndex[0]).toBeNull();
    expect(cpu?.pointsByIndex[1]).toBeNull();
    expect(cpu?.pointsByIndex[2]?.value).toBe(24.5);
    expect(cpu?.segments).toHaveLength(1);

    // Isolating token spend switches Y-axis directly to native token units.
    const soloTokens = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>(["estimated-token-spend"]),
    );
    expect(soloTokens.mode).toBe("native");
    expect(soloTokens.yAxisTitle).toBe("Estimated token spend (total)");
    expect(soloTokens.series[0]?.domainMax).toBe(10_000);

    // Isolating running agents uses clean integer count scaling.
    const soloAgents = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>(["running-agents"]),
    );
    expect(soloAgents.mode).toBe("native");
    expect(soloAgents.series[0]?.domainMax).toBe(4);
  });

  it("renders isolated single-sample points without dropping them and splits disconnected runs across null gaps", () => {
    const snap = sampleSnapshot();
    const cpuSeries = snap.series.find((s) => s.id === "cpu-utilization");
    if (cpuSeries) cpuSeries.values = [null, 20, null, 40, 60, null];

    const geo = computePlotGeometry(snap, new Set<MissionControlMetricId>(["cpu-utilization"]));
    const plotted = geo.series[0];
    expect(plotted?.isolatedPoints).toHaveLength(1);
    expect(plotted?.isolatedPoints[0]?.index).toBe(1);
    expect(plotted?.segments).toHaveLength(1);
  });

  it("formats metric values cleanly and finds nearest pointer buckets", () => {
    expect(formatMetricValue(null, "tokens", "exact")).toBe("—");
    expect(formatMetricValue(12_345, "tokens", "exact")).toBe("12,345 tok");
    expect(formatMetricValue(12_345, "tokens", "compact")).toBe("12.3K");
    expect(formatMetricValue(2_400_000, "tokens", "compact")).toBe("2.4M");
    expect(formatMetricValue(42.34, "percent", "exact")).toBe("42.3%");
    expect(formatMetricValue(1, "count", "exact")).toBe("1 agent");
    expect(formatMetricValue(3, "count", "exact")).toBe("3 agents");
    expect(formatMetricValue(1, "count", "exact", "event-tool-calls")).toBe("1 tool call");
    expect(formatMetricValue(4, "count", "exact", "event-tool-calls")).toBe("4 tool calls");
    expect(formatMetricValue(2, "count", "exact", "event-thoughts")).toBe("2 thoughts");
    expect(formatMetricValue(7, "count", "exact", "event-acp-payloads")).toBe("7 payloads");
    expect(formatMetricValue(1, "count", "exact", "event-turns-started")).toBe("1 turn started");
    expect(formatMetricValue(2, "count", "exact", "event-turns-ended")).toBe("2 turns ended");
    expect(niceDomainMax(0, "count")).toBe(4);
    expect(niceDomainMax(0, "tokens")).toBe(100);

    const geo = computePlotGeometry(
      sampleSnapshot(),
      new Set<MissionControlMetricId>(["estimated-token-spend"]),
    );
    expect(nearestBucketIndex(geo.plotLeft - 50, geo)).toBe(0);
    expect(nearestBucketIndex(geo.plotRight + 50, geo)).toBe(5);
  });

  it("supports monotone cubic splines without overshooting zero baselines or peaks", () => {
    const snap = sampleSnapshot();
    const spikeSeries = snap.series.find((s) => s.id === "event-tool-calls");
    if (spikeSeries) {
      spikeSeries.values = [0, 0, 5, 0, 0, 4];
      spikeSeries.peak = 5;
    }

    const linear = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>(["event-tool-calls"]),
      DEFAULT_CHART_DIMENSIONS,
      { curve: "linear" },
    );
    const linearPath = linear.series[0]?.segments[0]?.path ?? "";
    expect(linearPath).toContain(" L ");
    expect(linearPath).not.toContain(" C ");

    const curved = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>(["event-tool-calls"]),
      DEFAULT_CHART_DIMENSIONS,
      { curve: "monotone" },
    );
    const curvedPath = curved.series[0]?.segments[0]?.path ?? "";
    expect(curvedPath).toContain(" C ");

    // Every cubic control point and vertex Y must remain within [plotTop, plotBottom].
    const ys: number[] = [];
    for (const match of curvedPath.matchAll(/[MC]\s*([^MC]+)/g)) {
      const nums = (match[1] ?? "")
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      for (let i = 1; i < nums.length; i += 2) {
        const y = nums[i];
        if (y !== undefined) ys.push(y);
      }
    }
    expect(ys.length).toBeGreaterThan(6);
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(curved.plotTop - 0.01);
      expect(y).toBeLessThanOrEqual(curved.plotBottom + 0.01);
    }
  });

  it("applies causal moving average and EMA smoothing while preserving null gaps", () => {
    const raw: (number | null)[] = [null, 0, 6, 0, null, 10, 20];

    expect(smoothSeriesValues(raw, "none")).toEqual(raw);

    const sma = smoothSeriesValues(raw, "sma");
    expect(sma[0]).toBeNull();
    expect(sma[1]).toBe(0);
    expect(sma[2]).toBe(3);
    expect(sma[3]).toBe(2);
    expect(sma[4]).toBeNull();
    expect(sma[5]).toBe(10);
    expect(sma[6]).toBe(15);

    const ema = smoothSeriesValues(raw, "ema");
    expect(ema[0]).toBeNull();
    expect(ema[1]).toBe(0);
    expect(ema[2]).toBeCloseTo(2.1, 6);
    expect(ema[3]).toBeCloseTo(1.365, 6);
    expect(ema[4]).toBeNull();
    expect(ema[5]).toBe(10);
    expect(ema[6]).toBeCloseTo(13.5, 6);

    const snap = sampleSnapshot();
    const geo = computePlotGeometry(
      snap,
      new Set<MissionControlMetricId>(["event-tool-calls", "estimated-token-spend"]),
      DEFAULT_CHART_DIMENSIONS,
      { curve: "monotone", smoothing: "ema-noisy" },
    );
    const events = geo.series.find((s) => s.series.id === "event-tool-calls");
    const tokens = geo.series.find((s) => s.series.id === "estimated-token-spend");
    // Raw value at index 3 is 5; EMA-noisy smooths event series: 0.35*5 + 0.65*2 = 3.05.
    expect(events?.pointsByIndex[3]?.rawValue).toBe(5);
    expect(events?.pointsByIndex[3]?.value).toBeCloseTo(3.05, 6);
    // Non-noisy cumulative token spend stays exact under EMA-noisy.
    expect(tokens?.pointsByIndex[4]?.rawValue).toBe(4_200);
    expect(tokens?.pointsByIndex[4]?.value).toBe(4_200);
  });
});

describe("MissionControlPage", () => {
  it("renders the header and the default workbench of tabbed panel groups", () => {
    const html = renderToStaticMarkup(
      <MissionControlPage
        api={{
          missionControlSnapshot: async () => sampleSnapshot(),
        }}
        active={false}
      />,
    );

    expect(html).not.toContain('<span class="page-title-text">Mission Control</span>');
    expect(html).toContain(">Mission Control<");
    expect(html).toContain('data-fullscreen="false"');
    expect(html).toContain('id="mission-control-fullscreen"');
    expect(html).toContain("Full screen");
    expect(html).toContain('id="mission-control-window-select"');
    expect(html).toContain("Last 15m");
    expect(html).toContain("Pause");
    expect(html).toContain('id="mission-control-add-panel"');
    expect(html).toContain("Add panel");
    expect(html).toContain('id="mission-control-layout-menu"');
    expect(html).toContain('aria-label="Mission Control workbench"');
    expect(html.match(/role="tablist"/g)).toHaveLength(5);
    for (const title of ["Trends", "Workflows", "Events", "Terminal", "Heartbeat"]) {
      expect(html).toContain(`>${title}</button>`);
    }
    expect(html.match(/role="tabpanel"/g)).toHaveLength(5);
    expect(html).toContain('id="trends-1-settings-trigger"');
    expect(html).toContain('id="trends-1-window"');
    expect(html).toContain("Mission Control telemetry graph");
    expect(html).toContain('aria-label="Live event stream"');
    expect(html).toContain("Waiting for live events…");
    expect(html).toContain('aria-label="Workspace terminal"');
    expect(html).toContain("Terminal is unavailable in this session.");
    expect(html).toContain('aria-label="Workflows"');
    expect(html).toContain("No workflows yet");
    expect(html).toContain('aria-label="Heartbeat"');
    expect(html).toContain('id="mission-control-heartbeat-run"');
    expect(html).toContain("Run now");
    expect(html).toContain("No heartbeats yet");
    expect(html).not.toContain('aria-label="Tracked metrics"');
    expect(html).not.toContain("mission-control-metrics-toggle");

    const activeTerminalHtml = renderToStaticMarkup(
      <MissionControlPage
        api={{
          missionControlSnapshot: async () => sampleSnapshot(),
          openTerminal: async () => ({
            id: "term-1",
            cwd: "/state/code60/relay/workspace",
            displayCwd: "…/relay/workspace",
            shell: "/bin/zsh",
            pid: 123,
            label: "Relay",
            project: null,
            projectId: null,
            targetKind: "relay",
            runId: null,
            startedAt: "2026-11-28T20:00:00.000Z",
          }),
          writeTerminal: async () => {},
          resizeTerminal: async () => {},
          closeTerminal: async () => {},
          onTerminalEvent: () => () => {},
        }}
        active
      />,
    );
    expect(activeTerminalHtml).toContain('aria-label="Terminal for Code60 workspace"');
  });

  it("renders live event records newest-first with filter controls in the bottom event stream", () => {
    const baseMs = Date.parse("2026-11-28T19:00:00.000Z");
    const html = renderToStaticMarkup(
      <MissionControlEventStream
        paused={false}
        events={[
          {
            id: 2,
            atMs: baseMs + 2_000,
            kind: "turn_ended",
            agent: "claude",
            surface: "relay",
            sessionId: "sess-1",
            updateType: null,
            status: "end_turn",
            summary: "Turn end_turn",
          },
          {
            id: 1,
            atMs: baseMs,
            kind: "tool_call",
            agent: "claude",
            surface: "relay",
            sessionId: "sess-1",
            updateType: "tool_call",
            status: "running",
            summary: "Read file · running",
          },
        ]}
      />,
    );

    expect(html).toContain('aria-label="Filter events"');
    expect(html).toContain("Tool calls");
    expect(html).toContain("Thoughts");
    expect(html).toContain("Turn ended");
    expect(html).toContain("Turn end_turn");
    expect(html).toContain("Read file · running");
    expect(html).toContain("claude · relay");
    // Newest event (Turn end_turn) appears before older event (Read file).
    expect(html.indexOf("Turn end_turn")).toBeLessThan(html.indexOf("Read file · running"));
  });

  it("renders in-progress workflows above history with segmented stage progress bars", () => {
    const makeRecord = (
      id: string,
      name: string,
      createdAt: string,
      snapshot: NonNullable<WorkflowRecord["snapshot"]>,
    ): WorkflowRecord => ({
      id,
      name,
      repository: "/repo",
      worktree: "/repo-wt",
      branch: `wf/${id}`,
      baseline: "abc",
      repositoryIdentity: "repo-id",
      repositoryGitIdentity: "git-id",
      worktreeIdentity: "wt-id",
      definition: {
        name,
        tasks: [
          { name: "Plan", instructions: "plan", verify: "check", checks: [] },
          { name: "Build", instructions: "build", verify: "check", checks: [] },
          { name: "Test", instructions: "test", verify: "check", checks: [] },
        ],
        repairs: 1,
        retries: 1,
        autoApprove: false,
      },
      key: id,
      createdAt,
      state: "submitted",
      snapshot,
    });

    const completedRecord = makeRecord("wf-old", "Release prep", "2026-11-28T18:00:00.000Z", {
      runId: "11111111-1111-4111-8111-111111111111",
      status: "completed",
      tasks: [
        { index: 0, name: "Plan", state: "accepted" },
        { index: 1, name: "Build", state: "accepted" },
        { index: 2, name: "Test", state: "accepted" },
      ],
      activeTaskIndex: null,
      eventCursor: 3,
      attempts: [],
      accepted: [],
    });

    const runningRecord = makeRecord("wf-live", "Migrate API", "2026-11-28T17:00:00.000Z", {
      runId: "22222222-2222-4222-8222-222222222222",
      status: "running",
      tasks: [
        { index: 0, name: "Plan", state: "accepted" },
        { index: 1, name: "Build", state: "implementing" },
        { index: 2, name: "Test", state: "pending" },
      ],
      activeTaskIndex: 1,
      eventCursor: 2,
      attempts: [],
      accepted: [],
    });

    const { inProgress, history } = partitionMissionControlWorkflows([
      completedRecord,
      runningRecord,
    ]);
    expect(inProgress.map((r) => r.id)).toEqual(["wf-live"]);
    expect(history.map((r) => r.id)).toEqual(["wf-old"]);

    const html = renderToStaticMarkup(
      <MissionControlWorkflows entries={[completedRecord, runningRecord]} loading={false} />,
    );
    expect(html).toContain(">In progress<");
    expect(html).not.toContain(">History<");
    expect(html).toContain("Migrate API");
    expect(html).toContain("Release prep");
    expect(html.indexOf("Migrate API")).toBeLessThan(html.indexOf("Release prep"));
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('data-stage-status="accepted"');
    expect(html).toContain('data-stage-status="active"');
    expect(html).toContain('data-stage-status="pending"');
  });

  it("renders heartbeat results newest-first in the right sidebar with a manual trigger button", () => {
    const olderRun: HeartbeatSnapshot["recentRuns"][number] = {
      id: "11111111-1111-4111-8111-111111111111",
      sequence: 1,
      trigger: "schedule",
      mode: "maintain",
      status: "healthy",
      startedAt: "2026-11-28T19:00:00.000Z",
      endedAt: "2026-11-28T19:00:02.000Z",
      durationMs: 2_000,
      actions: [],
    };
    const newerRun: HeartbeatSnapshot["recentRuns"][number] = {
      id: "22222222-2222-4222-8222-222222222222",
      sequence: 2,
      trigger: "manual",
      mode: "maintain",
      status: "warning",
      startedAt: "2026-11-28T19:15:00.000Z",
      endedAt: "2026-11-28T19:15:03.000Z",
      durationMs: 3_000,
      actions: [],
    };
    const snapshot: HeartbeatSnapshot = {
      revision: 2,
      policy: {
        enabled: true,
        intervalMinutes: 15,
        autoStopVerifiedOrphans: true,
        autoClearVerifiedLeftoverBlock: true,
        autoPruneCleanWorktrees: true,
        cleanWorktreeMinAgeHours: 24,
        autoHealSidecars: true,
        lowDiskGuard: true,
        autoRetryFailedWork: false,
      },
      nextRunAt: "2026-11-28T19:30:00.000Z",
      running: false,
      lowDiskPausedByHeartbeat: false,
      currentRun: null,
      lastCompletedRun: newerRun,
      recentRuns: [olderRun, newerRun],
      storageWarning: null,
    };

    const ordered = collectHeartbeatStreamRuns(snapshot);
    expect(ordered.map((run) => run.sequence)).toEqual([2, 1]);

    const html = renderToStaticMarkup(
      <MissionControlHeartbeatSidebar
        snapshot={snapshot}
        loading={false}
        triggering={false}
        error={null}
        canRun
        onRunNow={() => {}}
      />,
    );
    expect(html).toContain(">Heartbeat<");
    expect(html).toContain('id="mission-control-heartbeat-run"');
    expect(html).toContain("Run now");
    expect(html).toContain(">WARNING<");
    expect(html).toContain(">CLEAR<");
    expect(html.indexOf(">WARNING<")).toBeLessThan(html.indexOf(">CLEAR<"));
    expect(html).not.toContain("mission-control-heartbeat-dot");
    expect(html).not.toContain("Scheduled");
    expect(html).not.toContain("Manual");
    expect(html).not.toContain("checks");
    expect(html).not.toContain("2s");
  });

  it("renders the left Chat History sidebar and narrow chat drawer when chatContext is provided", () => {
    const relayChat = {
      kind: "relay",
      conversationId: "relay-conv-1",
      title: "Relay",
      run: {
        id: "relay-run-1",
        status: "idle",
        pending: [],
        stopping: false,
        modeChanging: false,
      },
    } as unknown as OrchestrationChat;

    const chatContext: MissionControlChatContext = {
      api: {
        missionControlSnapshot: async () => sampleSnapshot(),
      } as unknown as ApplicationClient,
      state: {
        snapshot: {
          chat: relayChat,
          chats: [relayChat],
          runs: [],
          knownProjects: [],
          customAgents: [],
          workers: [],
          liveIds: [],
          reviews: [],
          commands: [],
          database: null,
        },
        chatEventsByRun: {},
        events: {},
      } as unknown as MissionControlChatContext["state"],
      project: {
        scope: { database: null, project: undefined, workspace: undefined, viewKey: "relay" },
        setExplorerOpen: () => {},
        chatRequest: undefined,
      } as unknown as MissionControlChatContext["project"],
      navigation: {
        pending: false,
        busy: false,
        error: "",
        projectPending: false,
        conversationPending: false,
        open: async () => true,
        chatAction: async () => true,
        projectAction: async () => true,
        invalidate: () => {},
      } as unknown as NavigationActions,
      navigationRuns: [],
      transcripts: {
        events: {},
        errors: {},
        pending: 0,
        retry: () => {},
      } as unknown as MissionControlChatContext["transcripts"],
      workerId: undefined,
      splash: false,
      busy: false,
      openProjectFolder: () => {},
      connectDatabase: () => {},
      notify: () => {},
      openReview: () => {},
      fileAction: () => {},
      onOpenFullChat: () => {},
    };

    const inactivePageHtml = renderToStaticMarkup(
      <MissionControlPage
        api={{
          missionControlSnapshot: async () => sampleSnapshot(),
        }}
        active={false}
        chatContext={chatContext}
      />,
    );
    expect(inactivePageHtml).not.toContain('aria-label="Chat history"');
    expect(inactivePageHtml).not.toContain("cds-aichat-history-shell");

    const pageHtml = renderToStaticMarkup(
      <MissionControlPage
        api={{
          missionControlSnapshot: async () => sampleSnapshot(),
        }}
        active
        chatContext={chatContext}
      />,
    );
    expect(pageHtml).toContain('aria-label="Chat history"');
    expect(pageHtml).not.toContain('aria-label="Mission Control chat"');

    const drawerHtml = renderToStaticMarkup(
      <MissionControlChatDrawer
        context={chatContext}
        active
        historyOpen={false}
        onReopenHistory={() => {}}
        onClose={() => {}}
      />,
    );
    expect(drawerHtml).toContain('aria-label="Mission Control chat"');
    expect(drawerHtml).toContain("Open chat history");
    expect(drawerHtml).toContain("Open in full Chat");
    expect(drawerHtml).toContain("Close chat");
    expect(drawerHtml).toContain("content-page-header-slot");
  });

  it("shows the same backend queue in the drawer as in the Chat workspace", () => {
    const queuedChat = {
      kind: "relay",
      conversationId: "relay-conv-1",
      title: "Relay",
      run: {
        id: "relay-run-1",
        agent: "fake",
        status: "running",
        turns: 1,
        pending: [],
        stopping: false,
        modeChanging: false,
      },
      queued: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          text: "SHARED_QUEUED_TEXT",
          queuedAt: 1,
          state: "held",
        },
      ],
      queueHeld: true,
    } as unknown as OrchestrationChat;
    const api = {} as unknown as ApplicationClient;
    const context = {
      api,
      state: {
        snapshot: {
          chat: queuedChat,
          chats: [queuedChat],
          runs: [],
          workers: [],
          liveIds: [],
          reviews: [],
          commands: [],
        },
        chatEventsByRun: {},
      },
      project: {
        scope: { database: null, viewKey: "relay" },
        setExplorerOpen: () => {},
        chatRequest: undefined,
      },
      navigation: { projectPending: false, conversationPending: false },
      transcripts: { events: {}, errors: {}, retry: () => {} },
      workerId: undefined,
      splash: false,
      notify: () => {},
      openReview: () => {},
      fileAction: () => {},
      onOpenFullChat: () => {},
    } as unknown as MissionControlChatContext;
    const tray = (html: string) => {
      const start = html.indexOf('<section class="queued-messages"');
      return html.slice(start, html.indexOf("</section>", start));
    };
    const drawer = tray(
      renderToStaticMarkup(
        <MissionControlChatDrawer
          context={context}
          active
          historyOpen
          onReopenHistory={() => {}}
          onClose={() => {}}
        />,
      ),
    );
    // The Chat workspace hosts the same ChatPage with the conversation from the same snapshot.
    const workspace = tray(
      renderToStaticMarkup(
        <ChatPage api={api} chat={queuedChat} events={[]} database={null} active runs={[]} />,
      ),
    );
    expect(drawer).toContain("SHARED_QUEUED_TEXT");
    expect(drawer).toContain("1 queued message, held.");
    expect(drawer).toBe(workspace);
  });
});
