import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { DesktopAutomations } from "./automations.js";

const integration = {
  request: vi.fn(),
  subscribe: () => () => {},
  control: vi.fn(),
} as unknown as ConstructorParameters<typeof DesktopAutomations>[4];

it("chooses a repository in the picker without a second confirmation", async () => {
  const pick = vi.fn(async () => "/work/api");
  const confirm = vi.fn(async () => true);
  const automations = new DesktopAutomations(
    {},
    { pick, confirm },
    () => {},
    () => [],
    integration,
  );
  const choice = (await automations.request({ action: "pickRepository" })) as {
    token: string;
    label: string;
  };
  expect(choice.label).toBe("/work/api");
  expect(choice.token).toMatch(/^[0-9a-f-]{36}$/);
  expect(confirm).not.toHaveBeenCalled();
});

it("returns nothing when the picker is cancelled", async () => {
  const confirm = vi.fn(async () => true);
  const automations = new DesktopAutomations(
    {},
    { pick: async () => null, confirm },
    () => {},
    () => [],
    integration,
  );
  expect(await automations.request({ action: "pickRepository" })).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

it("reads scheduler status from the backend without asking for confirmation", async () => {
  const confirm = vi.fn(async () => true);
  const service = { pausedAll: false, activeExecutionId: null };
  const control = vi.fn(async () => ({ nativeState: "running", service }));
  const subscribe = vi.fn(() => () => {});
  const automations = new DesktopAutomations(
    {},
    { pick: async () => null, confirm },
    () => {},
    () => [],
    { request: vi.fn(), subscribe, control } as unknown as ConstructorParameters<
      typeof DesktopAutomations
    >[4],
  );
  expect(await automations.request({ action: "scheduler", control: "status" })).toEqual({
    nativeState: "running",
    service,
  });
  expect(control).toHaveBeenCalledOnce();
  expect(subscribe).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  automations.reset();
});

it("reports a stopped scheduler when no backend owns one, and offers no service control", async () => {
  const home = await mkdtemp(join(tmpdir(), "code60-automations-"));
  try {
    const automations = new DesktopAutomations(
      { HOME: home, XDG_STATE_HOME: join(home, "state") },
      { pick: async () => null, confirm: async () => true },
      () => {},
      () => [],
    );
    expect(await automations.request({ action: "scheduler", control: "status" })).toEqual({
      nativeState: "stopped",
      service: null,
    });
    await expect(
      automations.request({ action: "scheduler", control: "install" } as never),
    ).rejects.toThrow();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
