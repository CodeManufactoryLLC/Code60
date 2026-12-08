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

it("saves a workflow job only when every provider it names is enabled, and returns its roles to the editor", async () => {
  const saved: { draft: { action: Record<string, unknown> } }[] = [];
  const stored = {
    id: "8d2f0c1e-3b4a-4c5d-9e6f-7a8b9c0d1e2f",
    revision: 1,
    name: "Nightly",
    trigger: { type: "schedule", schedule: { type: "daily", time: "09:00", timeZone: "UTC" } },
    enabled: false,
    action: {
      type: "workflow",
      provider: "claude",
      providerHash: "a".repeat(64),
      repository: { path: "/work/api", dev: "1", ino: "2" },
      baseBranch: "main",
      tasks: [{ name: "Task", instructions: "I", verify: "V", checks: [] }],
      repairs: 1,
      retries: 1,
      autoApprove: true,
      agents: { verifier: "codex" },
      agentHashes: { verifier: "b".repeat(64) },
      coordinator: false,
      maxParallel: 2,
    },
  };
  const request = vi.fn(async (value: { action: string; draft?: unknown }) => {
    if (value.action === "create") saved.push(value as (typeof saved)[number]);
    return stored;
  });
  const automations = new DesktopAutomations(
    {},
    { pick: async () => "/work/api", confirm: async () => true },
    () => {},
    () => ["claude", "codex"],
    { request, subscribe: () => () => {}, control: vi.fn() } as unknown as ConstructorParameters<
      typeof DesktopAutomations
    >[4],
  );
  const { token } = (await automations.request({ action: "pickRepository" })) as { token: string };
  const draft = (verifier: string) => ({
    name: "Nightly",
    trigger: stored.trigger,
    enabled: false,
    action: {
      type: "workflow",
      provider: "claude",
      baseBranch: "main",
      tasks: stored.action.tasks,
      repairs: 1,
      retries: 1,
      autoApprove: true,
      agents: { verifier },
      repositoryToken: token,
    },
  });
  await expect(automations.request({ action: "create", draft: draft("gemini") })).rejects.toThrow(
    "Choose an enabled, verified provider.",
  );
  expect(saved).toEqual([]);
  await automations.request({ action: "create", draft: draft("codex") });
  expect(saved[0]?.draft.action).toMatchObject({
    agents: { verifier: "codex" },
    repository: "/work/api",
  });

  // The editor gets the roles back, and never the pins of the saved commands.
  const editor = (await automations.request({ action: "get", id: stored.id })) as {
    draft: { action: Record<string, unknown> };
  };
  expect(editor.draft.action).toMatchObject({
    agents: { verifier: "codex" },
    coordinator: false,
    maxParallel: 2,
  });
  expect(editor.draft.action).not.toHaveProperty("agentHashes");
  expect(editor.draft.action).not.toHaveProperty("providerHash");
  automations.reset();
});
