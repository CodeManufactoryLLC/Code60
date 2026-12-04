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
  return { ...actual, ...runtime.current.hooks };
});

import type { WebServerStatus } from "../src/bridge/index.js";
import { Switch as CarbonSwitch } from "../src/renderer/carbon/switch.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { WebServerPage } from "../src/renderer/web-server.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

afterEach(() => {
  harness().unmount();
  vi.useRealTimers();
});

it("clears a failed status read once the poll succeeds, and reports a failed change", async () => {
  vi.useFakeTimers();
  const status = {
    enabled: false,
    canManage: true,
    state: "disabled",
    url: null,
    error: null,
  } as unknown as WebServerStatus;
  let reads = 0;
  const api = {
    webServerStatus: vi.fn(async () => {
      if (reads++ === 0) throw new Error("Connection refused.");
      return status;
    }),
    // A failure with no message of its own falls back to the page's wording.
    setWebServerEnabled: vi.fn(async () => {
      throw {};
    }),
  };
  const tree = () =>
    elements(harness().render(() => WebServerPage({ api: api as never, visible: true })));
  const notices = () =>
    tree()
      .filter((node) => node.type === ErrorNotice)
      .map((node) => node.props.message);

  tree();
  await vi.advanceTimersByTimeAsync(0);
  expect(notices()).toEqual(["Could not read Remote Access Beta status. Code60 keeps trying."]);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(api.webServerStatus).toHaveBeenCalledTimes(2);
  expect(notices()).toEqual([]);

  const toggle = tree().find((node) => node.type === CarbonSwitch)?.props as {
    onChange(checked: boolean): void;
  };
  toggle.onChange(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(api.setWebServerEnabled).toHaveBeenCalledWith({ enabled: true });
  expect(notices()).toEqual(["Could not change Remote Access Beta."]);
});
