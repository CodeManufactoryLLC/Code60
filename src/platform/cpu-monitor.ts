import { cpus } from "node:os";

export interface CpuTickTotals {
  idle: number;
  total: number;
}

/** Reads cumulative host CPU ticks across all logical cores via `os.cpus()`. */
export function readHostCpuTicks(): CpuTickTotals {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    const { user, nice, sys, idle: coreIdle, irq } = cpu.times;
    idle += coreIdle;
    total += user + nice + sys + coreIdle + irq;
  }
  return { idle, total };
}

/**
 * Computes host-wide CPU utilization (0–100%, rounded to 1 decimal place)
 * from two cumulative CPU tick snapshots. Returns `null` when total ticks did
 * not advance.
 */
export function computeCpuUtilizationPercent(
  previous: CpuTickTotals,
  current: CpuTickTotals,
): number | null {
  const deltaTotal = current.total - previous.total;
  if (!Number.isFinite(deltaTotal) || deltaTotal <= 0) return null;
  const deltaIdle = current.idle - previous.idle;
  const busy = Math.max(0, Math.min(deltaTotal, deltaTotal - deltaIdle));
  const percent = (busy / deltaTotal) * 100;
  return Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
}
