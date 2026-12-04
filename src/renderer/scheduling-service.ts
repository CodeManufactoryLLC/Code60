import type { SchedulerStatus } from "../bridge/index.js";

export function schedulingServiceState(status: SchedulerStatus | undefined, failed: boolean) {
  if (!status) return failed ? "unavailable" : "checking";
  if (status.service) return "running";
  return status.nativeState === "stopped" ? "stopped" : "unavailable";
}

export const schedulingServiceLabels = {
  checking: "Checking…",
  unavailable: "Status unavailable",
  running: "Running",
  stopped: "Stopped",
} as const;
