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

import { useAlerts } from "../src/renderer/alerts.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

afterEach(() => harness().unmount());

it("reports a failed alert read and a failed alert change in the hook's own words", async () => {
  // Failures with no message of their own fall back to the hook's wording.
  const api = {
    alerts: vi.fn(async () => {
      throw {};
    }),
    onAlertsChanged: () => () => {},
  };
  const render = () => harness().render(() => useAlerts(api as never, true));

  render();
  await vi.waitFor(() => expect(render().error).toBe("Could not load alerts."));

  await render().markAllRead();
  expect(api.alerts).toHaveBeenLastCalledWith({ action: "mark-all-read" });
  expect(render().error).toBe("Could not update alerts.");
});
