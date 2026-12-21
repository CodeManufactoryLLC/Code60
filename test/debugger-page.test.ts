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

import type { DebugRequest, DebugSnapshot } from "../src/bridge/index.js";
import { DebuggerPage, DebuggerView } from "../src/renderer/debugger.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

const CASE_ID = "00000000-0000-4000-8000-000000000001";
const snapshot: DebugSnapshot = {
  revision: 1,
  diagnosing: false,
  lastDiagnosedAt: null,
  open: [],
  history: [],
  metrics: {
    windowDays: 7,
    open: 0,
    fixedAutomatically: 0,
    fixedByRelay: 0,
    clearedOnRecheck: 0,
    closedByPerson: 0,
    owners: { supervisor: 0, relay: 0, person: 0 },
    autonomousRate: null,
    medianMinutesToResolve: null,
  },
  storageWarning: null,
  autonomy: null,
  repairing: [],
  relayEscalation: false,
  workflowQuestions: true,
  relayReady: true,
};

beforeEach(() => {
  vi.stubGlobal("document", { hidden: false, addEventListener() {}, removeEventListener() {} });
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

type ViewProps = Parameters<typeof DebuggerView>[0];

it("loads, follows pushed changes, and sends each action as one request", async () => {
  let pushed: ((next: DebugSnapshot) => void) | undefined;
  const debuggerApi = vi.fn(async (request: DebugRequest) =>
    request.action === "snapshot" ? snapshot : { ...snapshot, revision: 2 },
  );
  const notices: string[] = [];
  const api = {
    debugger: debuggerApi,
    onDebuggerChanged: (listener: (next: DebugSnapshot) => void) => {
      pushed = listener;
      return () => {
        pushed = undefined;
      };
    },
  };
  const render = () =>
    harness().render(() =>
      DebuggerPage({ api, active: true, onNotify: (message) => notices.push(message) }),
    );
  const props = () =>
    elements(render()).find((node) => node.type === DebuggerView)?.props as unknown as ViewProps;

  render();
  await vi.waitFor(() => expect(props().snapshot?.revision).toBe(1));
  expect(props().loading).toBe(false);

  pushed?.({ ...snapshot, revision: 5 });
  expect(props().snapshot?.revision).toBe(5);

  props().onDiagnose();
  await vi.waitFor(() => expect(notices).toEqual(["Diagnosis finished."]));
  props().onRecheck(CASE_ID);
  await vi.waitFor(() => expect(debuggerApi).toHaveBeenCalledTimes(3));
  props().onClose(CASE_ID);
  await vi.waitFor(() => expect(debuggerApi).toHaveBeenCalledTimes(4));
  await vi.waitFor(() => expect(props().busy).toBe(false));
  props().onRepair(CASE_ID);
  await vi.waitFor(() => expect(debuggerApi).toHaveBeenCalledTimes(5));
  await vi.waitFor(() => expect(props().busy).toBe(false));
  props().onAutonomy("disk", false);
  await vi.waitFor(() => expect(debuggerApi).toHaveBeenCalledTimes(6));
  await vi.waitFor(() => expect(props().busy).toBe(false));
  props().onWorkflowQuestions(false);
  await vi.waitFor(() => expect(props().busy).toBe(false));
  props().onEscalation(true);
  await vi.waitFor(() => expect(debuggerApi).toHaveBeenCalledTimes(8));
  expect(debuggerApi.mock.calls.map(([request]) => request)).toEqual([
    { action: "snapshot" },
    { action: "diagnose" },
    { action: "recheck", caseId: CASE_ID },
    { action: "close", caseId: CASE_ID },
    { action: "repair", caseId: CASE_ID },
    { action: "autonomy", domain: "disk", enabled: false },
    { action: "workflowQuestions", enabled: false },
    { action: "escalation", enabled: true },
  ]);
  await vi.waitFor(() => expect(props().busy).toBe(false));
});

it("reports each failure in its own words and retries the request that failed", async () => {
  let failClose = true;
  const debuggerApi = vi.fn(async (request: DebugRequest) => {
    if (request.action === "close" && failClose) throw new Error("This case is already resolved.");
    if (request.action === "snapshot" && debuggerApi.mock.calls.length === 1) throw {};
    return snapshot;
  });
  const api = { debugger: debuggerApi, onDebuggerChanged: () => () => {} };
  const render = () => harness().render(() => DebuggerPage({ api, active: true }));
  const props = () =>
    elements(render()).find((node) => node.type === DebuggerView)?.props as unknown as ViewProps;

  render();
  await vi.waitFor(() => expect(props().failure?.message).toBe("Could not load the Debugger."));
  props().failure?.retry?.();
  await vi.waitFor(() => expect(props().failure).toBeNull());

  props().onClose(CASE_ID);
  await vi.waitFor(() => expect(props().failure?.message).toBe("This case is already resolved."));
  failClose = false;
  props().failure?.retry?.();
  await vi.waitFor(() =>
    expect(debuggerApi.mock.calls.filter(([request]) => request.action === "close")).toHaveLength(
      2,
    ),
  );
  await vi.waitFor(() => expect(props().failure).toBeNull());
});

it("says the Debugger is out of reach, with no retry, when this session has none", async () => {
  const render = () =>
    harness().render(() =>
      DebuggerPage({ api: { onDebuggerChanged: () => () => {} }, active: true }),
    );
  const props = () =>
    elements(render()).find((node) => node.type === DebuggerView)?.props as unknown as ViewProps;
  render();
  await vi.waitFor(() =>
    expect(props().failure).toEqual({ message: "Could not reach the Debugger. Reload the page." }),
  );
});
