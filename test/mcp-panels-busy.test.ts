import { afterEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return {
    ...actual,
    ...runtime.current.hooks,
    useImperativeHandle<T>(ref: { current: T | null } | undefined, create: () => T) {
      if (ref) ref.current = create();
    },
  };
});

import type { McpTargetAddress } from "../src/bridge/index.js";
import { type McpRecoveryActions, McpRecoveryPanel } from "../src/renderer/mcp-recovery.js";
import { type McpRuntimeActions, McpRuntimePanel } from "../src/renderer/mcp-runtime.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

afterEach(() => {
  harness().unmount();
});

const userA: McpTargetAddress = { scope: "user", targetId: "a" };
const userB: McpTargetAddress = { scope: "user", targetId: "b" };

/** A request that stays open until the test settles it. */
function held<T>() {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

it("clears the recovery panel's busy state when its owner changes mid-action (#685 M)", async () => {
  const list = held<object>();
  const api = { mcpRecovery: vi.fn(() => list.promise) };
  const actions: { current: McpRecoveryActions | null } = { current: null };
  const busy = vi.fn();
  const render = (target: McpTargetAddress) =>
    harness().render(() =>
      McpRecoveryPanel({
        api: api as never,
        target,
        active: true,
        onChanged: () => {},
        actionsRef: actions,
        onBusyChange: busy,
      }),
    );

  render(userA);
  actions.current?.open();
  render(userA);
  expect(busy).toHaveBeenLastCalledWith(true);

  render(userB);
  list.settle({ pending: [] });
  await vi.waitFor(() => expect(api.mcpRecovery).toHaveBeenCalledTimes(1));
  await list.promise;
  await Promise.resolve();
  render(userB);
  expect(busy).toHaveBeenLastCalledWith(false);
});

it("clears the runtime panel's busy state when its owner changes mid-action (#685 M)", async () => {
  const enable = held<object>();
  const mcpRuntime = vi.fn((request: { action: string }) =>
    request.action === "enable" ? enable.promise : Promise.resolve({}),
  );
  const api = { mcpRuntime, onMcpChanged: () => () => {} };
  const actions: { current: McpRuntimeActions | null } = { current: null };
  const busy = vi.fn();
  const render = (target: McpTargetAddress) =>
    harness().render(() =>
      McpRuntimePanel({
        api: api as never,
        active: true,
        read: { target, revision: "rev", rows: [] } as never,
        blocked: false,
        actionsRef: actions,
        onBusyChange: busy,
      }),
    );

  render(userA);
  actions.current?.toggleEnabled("server", false);
  render(userA);
  expect(busy).toHaveBeenLastCalledWith(true);

  render(userB);
  enable.settle({});
  await enable.promise;
  await Promise.resolve();
  render(userB);
  expect(busy).toHaveBeenLastCalledWith(false);
});
