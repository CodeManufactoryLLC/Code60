import { describe, expect, it, vi } from "vitest";
import { schedulerHealthStatus } from "./scheduler-health.js";

const service = { appVersion: "1.0.0" };

function runtime(history: () => Promise<unknown>) {
  return { request: vi.fn(history), scheduler: { status: () => service } };
}

describe("schedulerHealthStatus", () => {
  it("counts low-disk and failed runs from recent history", async () => {
    const scheduler = runtime(async () => [
      { status: "skipped", reason: "low_disk" },
      { status: "failed", reason: null },
      { status: "interrupted", reason: null },
      { status: "succeeded", reason: null },
    ]);
    await expect(schedulerHealthStatus(scheduler, null)).resolves.toEqual({
      status: { nativeState: "running", service },
      error: null,
      recentLowDiskCount: 1,
      recentFailedCount: 2,
    });
    expect(scheduler.request).toHaveBeenCalledWith({ action: "history", limit: 20 });
  });

  it("reports an unavailable scheduler with its start error", async () => {
    await expect(schedulerHealthStatus(undefined, "failed to start")).resolves.toMatchObject({
      status: { nativeState: "unavailable", service: null },
      error: "failed to start",
    });
  });

  it("skips the history read when its signal already aborted", async () => {
    const scheduler = runtime(async () => []);
    const controller = new AbortController();
    controller.abort(new Error("Health check timed out."));
    await expect(schedulerHealthStatus(scheduler, null, controller.signal)).rejects.toThrow(
      "Health check timed out.",
    );
    expect(scheduler.request).not.toHaveBeenCalled();
  });

  it("drops a history result that arrives after its signal aborted", async () => {
    const controller = new AbortController();
    const scheduler = runtime(async () => {
      controller.abort(new Error("Health check timed out."));
      return [{ status: "failed", reason: null }];
    });
    await expect(schedulerHealthStatus(scheduler, null, controller.signal)).rejects.toThrow(
      "Health check timed out.",
    );
    expect(scheduler.request).toHaveBeenCalledOnce();
  });
});
