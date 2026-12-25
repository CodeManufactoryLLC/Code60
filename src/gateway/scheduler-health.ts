/** The parts of the scheduler runtime the health check reads. */
export interface SchedulerHealthSource<Service> {
  request(request: { action: "history"; limit: number }): Promise<unknown>;
  scheduler: { status(): Service };
}

/**
 * The scheduler snapshot the health check reports. The history read cannot be cancelled, so an
 * aborted `signal` skips it when it has not started and drops its result when it has.
 */
export async function schedulerHealthStatus<Service>(
  scheduler: SchedulerHealthSource<Service> | undefined,
  error: string | null,
  signal?: AbortSignal,
) {
  let recentLowDiskCount = 0;
  let recentFailedCount = 0;
  if (scheduler && !signal?.aborted) {
    try {
      const history = await scheduler.request({ action: "history", limit: 20 });
      const executions = Array.isArray(history)
        ? (history as Array<{ status: string; reason: string | null }>)
        : [];
      for (const item of executions) {
        if (item.reason === "low_disk") recentLowDiskCount++;
        if (item.status === "failed" || item.status === "interrupted") recentFailedCount++;
      }
    } catch {
      /* Best-effort execution rollup only. */
    }
  }
  signal?.throwIfAborted();
  return {
    status: {
      nativeState: scheduler ? ("running" as const) : ("unavailable" as const),
      service: scheduler?.scheduler.status() ?? null,
    },
    error,
    recentLowDiskCount,
    recentFailedCount,
  };
}
