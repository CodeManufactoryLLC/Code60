import {
  MISSION_CONTROL_METRICS,
  MISSION_CONTROL_RETENTION_MS,
  MISSION_CONTROL_SAMPLE_INTERVAL_MS,
  MISSION_CONTROL_WINDOW_MS,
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

export interface MissionControlSample {
  atMs: number;
  cpuPercent: number | null;
  diskUsedPercent: number | null;
  runningAgents: number;
  workingAgents: number;
}

export interface MissionControlPorts {
  now?: () => number;
  sampleIntervalMs?: number;
  retentionMs?: number;
  diskProbeIntervalMs?: number;
  readCpuTicks?: () => CpuTickTotals;
  readDiskUsedPercent?: () => number | null;
  runningAgents: () => number;
  workingAgents?: () => number;
  usageTokens: (
    windowStartMs: number,
    windowEndMs: number,
    bucketMs: number,
    bucketCount: number,
  ) => { values: number[]; unavailable: boolean };
}

const DEFAULT_DISK_PROBE_INTERVAL_MS = 30_000;

const BUCKET_MS_BY_WINDOW: Record<MissionControlWindow, number> = {
  "5m": 5_000,
  "15m": 5_000,
  "1h": 15_000,
  "24h": 360_000,
};

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function summarizeValues(values: readonly (number | null)[]): {
  latest: number | null;
  peak: number | null;
} {
  let latest: number | null = null;
  let peak: number | null = null;
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) continue;
    latest = value;
    peak = peak === null ? value : Math.max(peak, value);
  }
  return { latest, peak };
}

/**
 * Lightweight continuous in-memory telemetry sampler for Experiments -> Mission Control.
 * Retains up to 24h of 5s samples in memory without disk churn and hydrates historical
 * cumulative token spend directly from UsageStore SQLite.
 */
export class MissionControlService {
  private readonly now: () => number;
  private readonly sampleIntervalMs: number;
  private readonly retentionMs: number;
  private readonly diskProbeIntervalMs: number;
  private readonly readCpuTicks: () => CpuTickTotals;
  private readonly maxSamples: number;
  private readonly samples: MissionControlSample[] = [];
  private lastCpuTicks: CpuTickTotals | null = null;
  private cachedDiskUsedPercent: number | null = null;
  private lastDiskProbeMs: number | null = null;
  private startedAtMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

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
    this.startedAtMs = this.now();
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
    return this.appendSample(atMs, cpuPercent, diskUsedPercent, runningAgents, workingAgents);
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
      this.fillTimerJitterGaps(
        workingValues,
        windowStartMs,
        windowEndMs,
        bucketMs,
        () => true,
        false,
      );
    }

    const seriesById: Record<string, (number | null)[]> = {
      "estimated-token-spend": tokenValues,
      "cpu-utilization": cpuValues,
      "disk-space": diskValues,
      "running-agents": agentValues,
      "working-agents": workingValues,
    };

    const series: MissionControlMetricSeries[] = MISSION_CONTROL_METRICS.map((metric) => {
      const values = seriesById[metric.id] ?? Array<number | null>(bucketCount).fill(null);
      const { latest, peak } = summarizeValues(values);
      return {
        ...metric,
        values,
        latest,
        peak,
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

  private appendSample(
    atMs: number,
    cpuPercent: number | null,
    diskUsedPercent: number | null,
    runningAgents: number,
    workingAgents: number,
  ): MissionControlSample {
    const sample: MissionControlSample = {
      atMs,
      cpuPercent,
      diskUsedPercent,
      runningAgents: Math.max(0, Math.floor(runningAgents)),
      workingAgents: Math.max(0, Math.floor(workingAgents)),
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
