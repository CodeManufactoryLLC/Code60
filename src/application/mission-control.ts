import {
  MISSION_CONTROL_MAX_EVENTS,
  MISSION_CONTROL_METRICS,
  MISSION_CONTROL_RETENTION_MS,
  MISSION_CONTROL_SAMPLE_INTERVAL_MS,
  MISSION_CONTROL_WINDOW_MS,
  type MissionControlEventKind,
  type MissionControlEventMetadata,
  type MissionControlEventRecord,
  type MissionControlEventSink,
  type MissionControlMetricSeries,
  type MissionControlQuery,
  type MissionControlSnapshot,
  type MissionControlWindow,
} from "../bridge/index.js";
import {
  type CpuTickTotals,
  computeCpuUtilizationPercent,
  readHostCpuTicks,
} from "../platform/index.js";

export interface MissionControlEventCounts {
  toolCalls: number;
  thoughts: number;
  acpPayloads: number;
  turnsStarted: number;
  turnsEnded: number;
}

export interface MissionControlSample {
  atMs: number;
  cpuPercent: number | null;
  diskUsedPercent: number | null;
  runningAgents: number;
  workingAgents: number;
  openDebugCases: number;
  events: MissionControlEventCounts;
}

export interface MissionControlPorts {
  now?: () => number;
  sampleIntervalMs?: number;
  retentionMs?: number;
  maxEvents?: number;
  diskProbeIntervalMs?: number;
  readCpuTicks?: () => CpuTickTotals;
  readDiskUsedPercent?: () => number | null;
  runningAgents: () => number;
  workingAgents?: () => number;
  /** Open Universal Debugger cases. */
  openDebugCases?: () => number;
  usageTokens: (
    windowStartMs: number,
    windowEndMs: number,
    bucketMs: number,
    bucketCount: number,
  ) => { values: number[]; unavailable: boolean };
}

const DEFAULT_DISK_PROBE_INTERVAL_MS = 30_000;

const BUCKET_MS_BY_WINDOW: Record<MissionControlWindow, number> = {
  "30s": 1_000,
  "1m": 1_000,
  "2m": 1_000,
  "5m": 5_000,
  "15m": 5_000,
  "1h": 15_000,
  "24h": 360_000,
};

function emptyEventCounts(): MissionControlEventCounts {
  return {
    toolCalls: 0,
    thoughts: 0,
    acpPayloads: 0,
    turnsStarted: 0,
    turnsEnded: 0,
  };
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function summarizeValues(values: readonly (number | null)[]): {
  latest: number | null;
  peak: number | null;
  total: number | null;
} {
  let latest: number | null = null;
  let peak: number | null = null;
  let total = 0;
  let hasAny = false;
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) continue;
    hasAny = true;
    latest = value;
    peak = peak === null ? value : Math.max(peak, value);
    total += value;
  }
  return { latest, peak, total: hasAny ? total : null };
}

const DEFAULT_EVENT_SUMMARY: Record<MissionControlEventKind, string> = {
  tool_call: "Tool call",
  thought: "Thought",
  acp_payload: "ACP update",
  turn_started: "Turn started",
  turn_ended: "Turn ended",
};

function sanitizeSingleLine(value: string | undefined, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function buildEventSummary(
  kind: MissionControlEventKind,
  meta?: MissionControlEventMetadata,
): string {
  const explicit = sanitizeSingleLine(meta?.summary, 240);
  if (explicit) return explicit;
  if (kind === "tool_call") {
    const title = sanitizeSingleLine(meta?.toolName ?? meta?.toolKind, 120);
    const status = sanitizeSingleLine(meta?.status, 40);
    if (title && status) return `${title}, ${status}`;
    if (title) return title;
  }
  if (kind === "acp_payload") {
    const updateType = sanitizeSingleLine(meta?.updateType, 80);
    if (updateType && typeof meta?.sizeBytes === "number" && Number.isFinite(meta.sizeBytes)) {
      return `${updateType}, ${Math.max(0, Math.round(meta.sizeBytes)).toLocaleString("en-US")} B`;
    }
    if (updateType) return updateType;
  }
  if (kind === "turn_ended") {
    const status = sanitizeSingleLine(meta?.status, 40);
    if (status) return `Turn ${status}`;
  }
  return DEFAULT_EVENT_SUMMARY[kind];
}

/**
 * Lightweight continuous in-memory telemetry sampler for Experiments -> Mission Control.
 * Retains up to 24h of samples and a bounded live event stream in memory without disk churn,
 * and hydrates historical cumulative token spend directly from UsageStore SQLite.
 */
export class MissionControlService {
  private readonly now: () => number;
  private readonly sampleIntervalMs: number;
  private readonly retentionMs: number;
  private readonly diskProbeIntervalMs: number;
  private readonly readCpuTicks: () => CpuTickTotals;
  private readonly maxSamples: number;
  private readonly maxEvents: number;
  private readonly samples: MissionControlSample[] = [];
  private readonly recentEvents: MissionControlEventRecord[] = [];
  private nextEventId = 1;
  private readonly eventCounters: MissionControlEventCounts = emptyEventCounts();
  private readonly lastSampledEvents: MissionControlEventCounts = emptyEventCounts();
  private lastCpuTicks: CpuTickTotals | null = null;
  private cachedDiskUsedPercent: number | null = null;
  private lastDiskProbeMs: number | null = null;
  private startedAtMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  readonly eventSink: MissionControlEventSink = (kind, meta) => {
    this.recordEvent(kind, meta);
  };

  constructor(private readonly ports: MissionControlPorts) {
    this.now = ports.now ?? (() => Date.now());
    this.sampleIntervalMs = Math.max(
      1_000,
      ports.sampleIntervalMs ?? MISSION_CONTROL_SAMPLE_INTERVAL_MS,
    );
    this.retentionMs = Math.max(
      this.sampleIntervalMs,
      ports.retentionMs ?? MISSION_CONTROL_RETENTION_MS,
    );
    this.diskProbeIntervalMs = Math.max(
      this.sampleIntervalMs,
      ports.diskProbeIntervalMs ?? DEFAULT_DISK_PROBE_INTERVAL_MS,
    );
    this.readCpuTicks = ports.readCpuTicks ?? readHostCpuTicks;
    this.maxSamples = Math.ceil(this.retentionMs / this.sampleIntervalMs) + 4;
    this.maxEvents = Math.max(1, Math.floor(ports.maxEvents ?? MISSION_CONTROL_MAX_EVENTS));
    this.startedAtMs = this.now();
  }

  /** Records one live ACP/turn event in O(1) for the next sample delta and bounded event stream. */
  recordEvent(kind: MissionControlEventKind, meta?: MissionControlEventMetadata): void {
    switch (kind) {
      case "tool_call":
        this.eventCounters.toolCalls++;
        break;
      case "thought":
        this.eventCounters.thoughts++;
        break;
      case "acp_payload":
        this.eventCounters.acpPayloads++;
        break;
      case "turn_started":
        this.eventCounters.turnsStarted++;
        break;
      case "turn_ended":
        this.eventCounters.turnsEnded++;
        break;
    }
    if (meta?.recordInStream === false) return;
    this.recentEvents.push({
      id: this.nextEventId++,
      atMs: this.now(),
      kind,
      agent: sanitizeSingleLine(meta?.agent, 64),
      surface: sanitizeSingleLine(meta?.surface, 64),
      sessionId: sanitizeSingleLine(meta?.sessionId, 128),
      updateType: sanitizeSingleLine(meta?.updateType, 80),
      status: sanitizeSingleLine(meta?.status, 48),
      summary: buildEventSummary(kind, meta),
    });
    while (this.recentEvents.length > this.maxEvents) {
      this.recentEvents.shift();
    }
  }

  /** Read the latest sample without building chart series or querying usage history. */
  headerMetrics(): import("../bridge/index.js").HeaderMetrics | null {
    const sample = this.samples.at(-1);
    if (!sample) return null;
    const { workingAgents, runningAgents, diskUsedPercent } = sample;
    return { workingAgents, runningAgents, diskUsedPercent };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAtMs = this.now();
    this.lastCpuTicks = this.safeReadCpuTicks();
    this.appendSample(
      this.startedAtMs,
      null,
      this.readDiskCached(this.startedAtMs),
      this.safeAgentCount(this.ports.runningAgents),
      this.safeAgentCount(this.ports.workingAgents),
      this.safeAgentCount(this.ports.openDebugCases),
      this.drainEventDelta(),
    );
    this.timer = setInterval(() => {
      this.sample();
    }, this.sampleIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Takes one telemetry sample immediately and appends it to the in-memory ring buffer. */
  sample(): MissionControlSample {
    const atMs = this.now();
    const nextTicks = this.safeReadCpuTicks();
    const cpuPercent =
      this.lastCpuTicks && nextTicks
        ? computeCpuUtilizationPercent(this.lastCpuTicks, nextTicks)
        : null;
    if (nextTicks) this.lastCpuTicks = nextTicks;
    const diskUsedPercent = this.readDiskCached(atMs);
    const runningAgents = this.safeAgentCount(this.ports.runningAgents);
    const workingAgents = this.safeAgentCount(this.ports.workingAgents);
    const openDebugCases = this.safeAgentCount(this.ports.openDebugCases);
    return this.appendSample(
      atMs,
      cpuPercent,
      diskUsedPercent,
      runningAgents,
      workingAgents,
      openDebugCases,
      this.drainEventDelta(),
    );
  }

  snapshot(query?: MissionControlQuery): MissionControlSnapshot {
    const window: MissionControlWindow = query?.window ?? "15m";
    const nowMs = this.now();
    const windowMs = MISSION_CONTROL_WINDOW_MS[window];
    const bucketMs = BUCKET_MS_BY_WINDOW[window];
    const bucketCount = Math.max(1, Math.round(windowMs / bucketMs));
    const windowEndMs = nowMs;
    const windowStartMs = windowEndMs - windowMs;
    const timestamps = Array.from(
      { length: bucketCount },
      (_, index) => windowStartMs + (index + 1) * bucketMs,
    );

    const tokenResult = this.ports.usageTokens(windowStartMs, windowEndMs, bucketMs, bucketCount);
    const tokenValues: (number | null)[] = Array.from({ length: bucketCount }, (_, index) => {
      const value = tokenResult.values[index];
      return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
    });

    const cpuSum = new Float64Array(bucketCount);
    const cpuCount = new Int32Array(bucketCount);
    const diskSum = new Float64Array(bucketCount);
    const diskCount = new Int32Array(bucketCount);
    const agentMax = new Int32Array(bucketCount).fill(-1);
    const workingMax = new Int32Array(bucketCount).fill(-1);
    const debugMax = new Int32Array(bucketCount).fill(-1);
    const eventSampled = new Uint8Array(bucketCount);
    const toolCallSum = new Float64Array(bucketCount);
    const thoughtSum = new Float64Array(bucketCount);
    const acpPayloadSum = new Float64Array(bucketCount);
    const turnStartedSum = new Float64Array(bucketCount);
    const turnEndedSum = new Float64Array(bucketCount);

    for (const entry of this.samples) {
      if (entry.atMs < windowStartMs || entry.atMs > windowEndMs) continue;
      const idx = Math.min(
        bucketCount - 1,
        Math.max(0, Math.floor((entry.atMs - windowStartMs) / bucketMs)),
      );
      if (entry.cpuPercent !== null) {
        cpuSum[idx] = (cpuSum[idx] ?? 0) + entry.cpuPercent;
        cpuCount[idx] = (cpuCount[idx] ?? 0) + 1;
      }
      if (entry.diskUsedPercent !== null) {
        diskSum[idx] = (diskSum[idx] ?? 0) + entry.diskUsedPercent;
        diskCount[idx] = (diskCount[idx] ?? 0) + 1;
      }
      if (entry.runningAgents > (agentMax[idx] ?? -1)) {
        agentMax[idx] = entry.runningAgents;
      }
      if (entry.workingAgents > (workingMax[idx] ?? -1)) {
        workingMax[idx] = entry.workingAgents;
      }
      if (entry.openDebugCases > (debugMax[idx] ?? -1)) {
        debugMax[idx] = entry.openDebugCases;
      }
      eventSampled[idx] = 1;
      toolCallSum[idx] = (toolCallSum[idx] ?? 0) + entry.events.toolCalls;
      thoughtSum[idx] = (thoughtSum[idx] ?? 0) + entry.events.thoughts;
      acpPayloadSum[idx] = (acpPayloadSum[idx] ?? 0) + entry.events.acpPayloads;
      turnStartedSum[idx] = (turnStartedSum[idx] ?? 0) + entry.events.turnsStarted;
      turnEndedSum[idx] = (turnEndedSum[idx] ?? 0) + entry.events.turnsEnded;
    }

    // Include live unsampled event deltas since the last 5s tick in the final bucket so bursts appear immediately.
    const pending = this.peekEventDelta();
    const hasPendingEvents =
      pending.toolCalls > 0 ||
      pending.thoughts > 0 ||
      pending.acpPayloads > 0 ||
      pending.turnsStarted > 0 ||
      pending.turnsEnded > 0;
    if (hasPendingEvents && bucketCount > 0) {
      const tail = bucketCount - 1;
      eventSampled[tail] = 1;
      toolCallSum[tail] = (toolCallSum[tail] ?? 0) + pending.toolCalls;
      thoughtSum[tail] = (thoughtSum[tail] ?? 0) + pending.thoughts;
      acpPayloadSum[tail] = (acpPayloadSum[tail] ?? 0) + pending.acpPayloads;
      turnStartedSum[tail] = (turnStartedSum[tail] ?? 0) + pending.turnsStarted;
      turnEndedSum[tail] = (turnEndedSum[tail] ?? 0) + pending.turnsEnded;
    }

    const cpuValues: (number | null)[] = Array.from({ length: bucketCount }, (_, idx) => {
      const count = cpuCount[idx] ?? 0;
      if (count <= 0) return null;
      return roundOneDecimal((cpuSum[idx] ?? 0) / count);
    });
    const diskValues: (number | null)[] = Array.from({ length: bucketCount }, (_, idx) => {
      const count = diskCount[idx] ?? 0;
      if (count <= 0) return null;
      return roundOneDecimal((diskSum[idx] ?? 0) / count);
    });
    const agentValues: (number | null)[] = Array.from({ length: bucketCount }, (_, idx) => {
      const peak = agentMax[idx] ?? -1;
      return peak >= 0 ? peak : null;
    });
    const workingValues: (number | null)[] = Array.from({ length: bucketCount }, (_, idx) => {
      const peak = workingMax[idx] ?? -1;
      return peak >= 0 ? peak : null;
    });
    const debugValues: (number | null)[] = Array.from({ length: bucketCount }, (_, idx) => {
      const peak = debugMax[idx] ?? -1;
      return peak >= 0 ? peak : null;
    });
    const mapEvents = (sums: Float64Array): (number | null)[] =>
      Array.from({ length: bucketCount }, (_, idx) =>
        eventSampled[idx] ? (sums[idx] ?? 0) : null,
      );
    const toolCallValues = mapEvents(toolCallSum);
    const thoughtValues = mapEvents(thoughtSum);
    const acpPayloadValues = mapEvents(acpPayloadSum);
    const turnStartedValues = mapEvents(turnStartedSum);
    const turnEndedValues = mapEvents(turnEndedSum);

    // Smooth single-bucket timer-jitter holes only when real consecutive samples are
    // separated by <= 2x sampleIntervalMs; never bridge pre-startup or sleep gaps.
    if (bucketMs === this.sampleIntervalMs && this.samples.length >= 2) {
      this.fillTimerJitterGaps(
        cpuValues,
        windowStartMs,
        windowEndMs,
        bucketMs,
        (s) => s.cpuPercent !== null,
        true,
      );
      this.fillTimerJitterGaps(
        diskValues,
        windowStartMs,
        windowEndMs,
        bucketMs,
        (s) => s.diskUsedPercent !== null,
        true,
      );
      this.fillTimerJitterGaps(
        agentValues,
        windowStartMs,
        windowEndMs,
        bucketMs,
        () => true,
        false,
      );
      for (const peakSeries of [workingValues, debugValues]) {
        this.fillTimerJitterGaps(
          peakSeries,
          windowStartMs,
          windowEndMs,
          bucketMs,
          () => true,
          false,
        );
      }
      for (const eventSeries of [
        toolCallValues,
        thoughtValues,
        acpPayloadValues,
        turnStartedValues,
        turnEndedValues,
      ]) {
        this.fillZeroJitterGaps(eventSeries, windowStartMs, windowEndMs, bucketMs);
      }
    }

    const seriesById: Record<string, (number | null)[]> = {
      "estimated-token-spend": tokenValues,
      "cpu-utilization": cpuValues,
      "disk-space": diskValues,
      "running-agents": agentValues,
      "working-agents": workingValues,
      "open-debug-cases": debugValues,
      "event-tool-calls": toolCallValues,
      "event-thoughts": thoughtValues,
      "event-acp-payloads": acpPayloadValues,
      "event-turns-started": turnStartedValues,
      "event-turns-ended": turnEndedValues,
    };

    const series: MissionControlMetricSeries[] = MISSION_CONTROL_METRICS.map((metric) => {
      const values = seriesById[metric.id] ?? Array<number | null>(bucketCount).fill(null);
      const { latest, peak, total } = summarizeValues(values);
      return {
        ...metric,
        values,
        latest,
        peak,
        ...(metric.group === "events" ? { total } : {}),
      };
    });

    return {
      generatedAt: new Date(nowMs).toISOString(),
      startedAt: new Date(this.startedAtMs).toISOString(),
      window,
      windowStartMs,
      windowEndMs,
      sampleIntervalMs: this.sampleIntervalMs,
      bucketMs,
      timestamps,
      usageUnavailable: tokenResult.unavailable,
      series,
      events: [...this.recentEvents].reverse(),
    };
  }

  private fillTimerJitterGaps(
    values: (number | null)[],
    windowStartMs: number,
    windowEndMs: number,
    bucketMs: number,
    includeSample: (sample: MissionControlSample) => boolean,
    fractional: boolean,
  ): void {
    const maxContinuousGapMs = this.sampleIntervalMs * 2;
    let prevSample: MissionControlSample | null = null;
    for (const entry of this.samples) {
      if (!includeSample(entry)) continue;
      if (prevSample && entry.atMs - prevSample.atMs <= maxContinuousGapMs) {
        if (entry.atMs >= windowStartMs && prevSample.atMs <= windowEndMs) {
          const leftIdx = Math.min(
            values.length - 1,
            Math.max(0, Math.floor((prevSample.atMs - windowStartMs) / bucketMs)),
          );
          const rightIdx = Math.min(
            values.length - 1,
            Math.max(0, Math.floor((entry.atMs - windowStartMs) / bucketMs)),
          );
          if (rightIdx - leftIdx === 2 && values[leftIdx + 1] === null) {
            const leftVal = values[leftIdx];
            const rightVal = values[rightIdx];
            if (
              leftVal !== null &&
              rightVal !== null &&
              leftVal !== undefined &&
              rightVal !== undefined
            ) {
              values[leftIdx + 1] = fractional
                ? roundOneDecimal((leftVal + rightVal) / 2)
                : Math.round((leftVal + rightVal) / 2);
            }
          }
        }
      }
      prevSample = entry;
    }
  }

  /** Event counters are sums (not gauges): a single-bucket timer-drift hole has 0 new events, never an interpolated copy. */
  private fillZeroJitterGaps(
    values: (number | null)[],
    windowStartMs: number,
    windowEndMs: number,
    bucketMs: number,
  ): void {
    const maxContinuousGapMs = this.sampleIntervalMs * 2;
    let prevSample: MissionControlSample | null = null;
    for (const entry of this.samples) {
      if (prevSample && entry.atMs - prevSample.atMs <= maxContinuousGapMs) {
        if (entry.atMs >= windowStartMs && prevSample.atMs <= windowEndMs) {
          const leftIdx = Math.min(
            values.length - 1,
            Math.max(0, Math.floor((prevSample.atMs - windowStartMs) / bucketMs)),
          );
          const rightIdx = Math.min(
            values.length - 1,
            Math.max(0, Math.floor((entry.atMs - windowStartMs) / bucketMs)),
          );
          if (rightIdx - leftIdx === 2 && values[leftIdx + 1] === null) {
            values[leftIdx + 1] = 0;
          }
        }
      }
      prevSample = entry;
    }
  }

  private peekEventDelta(): MissionControlEventCounts {
    return {
      toolCalls: Math.max(0, this.eventCounters.toolCalls - this.lastSampledEvents.toolCalls),
      thoughts: Math.max(0, this.eventCounters.thoughts - this.lastSampledEvents.thoughts),
      acpPayloads: Math.max(0, this.eventCounters.acpPayloads - this.lastSampledEvents.acpPayloads),
      turnsStarted: Math.max(
        0,
        this.eventCounters.turnsStarted - this.lastSampledEvents.turnsStarted,
      ),
      turnsEnded: Math.max(0, this.eventCounters.turnsEnded - this.lastSampledEvents.turnsEnded),
    };
  }

  private drainEventDelta(): MissionControlEventCounts {
    const delta = this.peekEventDelta();
    this.lastSampledEvents.toolCalls = this.eventCounters.toolCalls;
    this.lastSampledEvents.thoughts = this.eventCounters.thoughts;
    this.lastSampledEvents.acpPayloads = this.eventCounters.acpPayloads;
    this.lastSampledEvents.turnsStarted = this.eventCounters.turnsStarted;
    this.lastSampledEvents.turnsEnded = this.eventCounters.turnsEnded;
    return delta;
  }

  private appendSample(
    atMs: number,
    cpuPercent: number | null,
    diskUsedPercent: number | null,
    runningAgents: number,
    workingAgents: number,
    openDebugCases: number,
    events: MissionControlEventCounts,
  ): MissionControlSample {
    const sample: MissionControlSample = {
      atMs,
      cpuPercent,
      diskUsedPercent,
      runningAgents: Math.max(0, Math.floor(runningAgents)),
      workingAgents: Math.max(0, Math.floor(workingAgents)),
      openDebugCases: Math.max(0, Math.floor(openDebugCases)),
      events,
    };
    this.samples.push(sample);
    const cutoff = atMs - this.retentionMs - this.sampleIntervalMs;
    while (
      this.samples.length > this.maxSamples ||
      (this.samples.length > 0 && (this.samples[0]?.atMs ?? atMs) < cutoff)
    ) {
      this.samples.shift();
    }
    return sample;
  }

  private readDiskCached(atMs: number): number | null {
    if (!this.ports.readDiskUsedPercent) return null;
    if (this.lastDiskProbeMs === null || atMs - this.lastDiskProbeMs >= this.diskProbeIntervalMs) {
      this.lastDiskProbeMs = atMs;
      try {
        const reading = this.ports.readDiskUsedPercent();
        this.cachedDiskUsedPercent =
          typeof reading === "number" && Number.isFinite(reading)
            ? Math.max(0, Math.min(100, roundOneDecimal(reading)))
            : null;
      } catch {
        this.cachedDiskUsedPercent = null;
      }
    }
    return this.cachedDiskUsedPercent;
  }

  private safeReadCpuTicks(): CpuTickTotals | null {
    try {
      return this.readCpuTicks();
    } catch {
      return null;
    }
  }

  private safeAgentCount(reader?: () => number): number {
    if (!reader) return 0;
    try {
      const count = reader();
      return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    } catch {
      return 0;
    }
  }
}
