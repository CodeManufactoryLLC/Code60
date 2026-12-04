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
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { HeartbeatPage } from "../src/renderer/heartbeat.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

const running: HeartbeatSnapshot = {
  revision: 1,
  policy: { ...DEFAULT_HEARTBEAT_POLICY },
  nextRunAt: "2026-11-27T12:15:00.000Z",
  running: true,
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

it("reports each failed Heartbeat request with its own message and retries that request", async () => {
  let loads = 0;
  const heartbeat = vi.fn(async (request: HeartbeatRequest) => {
    if (request.action === "snapshot" && loads++ > 0) return running;
    // A failure with no message of its own falls back to the page's wording.
    throw {};
  });
  const api = { heartbeat, onHeartbeatChanged: () => () => {} };
  const render = () => harness().render(() => HeartbeatPage({ api: api as never, active: true }));
  const notice = () => {
    const found = elements(render()).find((node) => node.type === ErrorNotice);
    return found?.props as { message: string; action: { onClick(): void } } | undefined;
  };
  const shows = (message: string) => vi.waitFor(() => expect(notice()?.message).toBe(message));

  render();
  await shows("Could not load Heartbeat status.");

  notice()?.action.onClick();
  await vi.waitFor(() => expect(notice()).toBeUndefined());

  const title = () =>
    elements(render()).find((node) => Array.isArray(node.props.actions))?.props as {
      actions: { id: string; run(): void }[];
      primaryAction: { run(): void };
    };
  title()
    .actions.find((action) => action.id === "heartbeat-cancel")
    ?.run();
  await shows("Could not cancel Heartbeat.");
  const cancels = () =>
    heartbeat.mock.calls.filter(([request]) => request.action === "cancel").length;
  notice()?.action.onClick();
  await vi.waitFor(() => expect(cancels()).toBe(2));

  title().primaryAction.run();
  await shows("Could not run Heartbeat.");
  // Retry repeats the run that failed, not a reload of the page's data.
  const runs = () => heartbeat.mock.calls.filter(([request]) => request.action === "run").length;
  expect(runs()).toBe(1);
  notice()?.action.onClick();
  await vi.waitFor(() => expect(runs()).toBe(2));

  const toggle = elements(render()).find((node) => typeof node.props.onToggle === "function");
  const onToggle = toggle?.props.onToggle as ((enabled: boolean) => void) | undefined;
  onToggle?.(false);
  await shows("Could not save Heartbeat policy.");
  const saves = () =>
    heartbeat.mock.calls.filter(([request]) => request.action === "updatePolicy").length;
  notice()?.action.onClick();
  await vi.waitFor(() => expect(saves()).toBe(2));
});

it("says Heartbeat is out of reach, with no retry, when this session has no Heartbeat", async () => {
  const render = () =>
    harness().render(() =>
      HeartbeatPage({ api: { onHeartbeatChanged: () => () => {} } as never, active: true }),
    );
  render();
  await vi.waitFor(() => {
    const found = elements(render()).find((node) => node.type === ErrorNotice);
    expect(found?.props).toMatchObject({
      message: "Could not reach Heartbeat in this session. Reload the page.",
      action: undefined,
    });
  });
});
