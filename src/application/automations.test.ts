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
