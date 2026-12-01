import { expect, it } from "vitest";
import type { SchedulerStatus, ServiceStatus } from "../bridge/index.js";
import { schedulingServiceState } from "./scheduling-service.js";

const live = { pausedAll: false } as ServiceStatus;
it.each([
  ["stopped", null, "stopped"],
  ["running", live, "running"],
  ["running", { ...live, pausedAll: true }, "running"],
  ["stopped", live, "running"],
  ["unavailable", live, "running"],
  ["unavailable", null, "unavailable"],
  ["running", null, "unavailable"],
] as const)("distinguishes native=%s and live health", (nativeState, service, expected) => {
  expect(schedulingServiceState({ nativeState, service } as SchedulerStatus, false)).toBe(expected);
});
it("does not guess while loading or after a failed read", () => {
  expect(schedulingServiceState(undefined, false)).toBe("checking");
  expect(schedulingServiceState(undefined, true)).toBe("unavailable");
});
