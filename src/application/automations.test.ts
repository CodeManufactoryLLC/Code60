import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { DesktopAutomations } from "./automations.js";

type Integration = ConstructorParameters<typeof DesktopAutomations>[3];

it("reads scheduler status from the backend without asking for confirmation", async () => {
  const confirm = vi.fn(async () => true);
  const service = { pausedAll: false, activeExecutionId: null };
  const control = vi.fn(async () => ({ nativeState: "running", service }));
  const subscribe = vi.fn(() => () => {});
  const automations = new DesktopAutomations({}, { confirm }, () => {}, {
    request: vi.fn(),
    subscribe,
    control,
  } as unknown as Integration);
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
      { confirm: async () => true },
      () => {},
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

it("deletes a job only after the person confirms, and accepts only the pages' own requests", async () => {
  const request = vi.fn(async () => true);
  const confirm = vi.fn(async () => false);
  const automations = new DesktopAutomations({}, { confirm }, () => {}, {
    request,
    subscribe: () => () => {},
    control: vi.fn(),
  } as unknown as Integration);
  const remove = { action: "delete", id: "8d2f0c1e-3b4a-4c5d-9e6f-7a8b9c0d1e2f", revision: 1 };
  expect(await automations.request(remove)).toBeNull();
  expect(request).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce(true);
  expect(await automations.request(remove)).toBe(true);
  expect(request).toHaveBeenCalledWith(remove);
  // The Scheduled Jobs editor's requests went with the page.
  for (const removed of [{ action: "pickRepository" }, { action: "history" }, { action: "status" }])
    await expect(automations.request(removed)).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
  automations.reset();
});
