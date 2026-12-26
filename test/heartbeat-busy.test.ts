import { afterEach, beforeEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import {
  DEFAULT_HEARTBEAT_POLICY,
  type HeartbeatRequest,
  type HeartbeatSnapshot,
} from "../src/bridge/index.js";
import { HeartbeatPage } from "../src/renderer/heartbeat.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

const idle: HeartbeatSnapshot = {
  revision: 1,
  policy: { ...DEFAULT_HEARTBEAT_POLICY },
  nextRunAt: "2026-11-27T12:15:00.000Z",
  running: false,
  lowDiskPausedByHeartbeat: false,
  currentRun: null,
  lastCompletedRun: null,
  recentRuns: [],
  storageWarning: null,
};

beforeEach(() => {
  vi.stubGlobal("document", {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
  });
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

it("stops showing a run as running when the page was left before the run finished (#685 K)", async () => {
  let finishRun: (snapshot: HeartbeatSnapshot) => void = () => {};
  const heartbeat = vi.fn(async (request: HeartbeatRequest) => {
    if (request.action !== "run") return idle;
    return new Promise<HeartbeatSnapshot>((resolve) => {
      finishRun = resolve;
    });
  });
  const api = { heartbeat, onHeartbeatChanged: () => () => {} };
  const render = (active: boolean) =>
    harness().render(() => HeartbeatPage({ api: api as never, active }));
  const primary = (active: boolean) =>
    elements(render(active)).find((node) => Array.isArray(node.props.actions))?.props
      .primaryAction as { label: string; run(): void };

  render(true);
  await vi.waitFor(() => expect(primary(true).label).toBe("Run heartbeat"));
  primary(true).run();
  await vi.waitFor(() => expect(primary(true).label).toBe("Running…"));

  // Leaving the page (another tab) runs the visible effect's cleanup mid-run.
  render(false);
  finishRun(idle);
  await vi.waitFor(() => expect(heartbeat).toHaveBeenCalledTimes(2));
  await Promise.resolve();

  // Coming back must not leave the page stuck on a run that already ended.
  render(true);
  await vi.waitFor(() => expect(primary(true).label).toBe("Run heartbeat"));
});
