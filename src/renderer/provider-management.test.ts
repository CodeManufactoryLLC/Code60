import { beforeEach, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import { useProviderManagement } from "./provider-management.js";

const hooks = vi.hoisted(() => ({ slots: [] as unknown[], index: 0 }));
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.slots)) hooks.slots[index] = initial;
    return [
      hooks.slots[index],
      (value: unknown) => {
        hooks.slots[index] = value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    hooks.slots[index] ??= { current: initial };
    return hooks.slots[index];
  },
}));
beforeEach(() => {
  hooks.slots = [];
  hooks.index = 0;
});
function fixture() {
  const api = {
    providerAction: vi.fn(async () => {}),
    modelDefault: vi.fn(async () => {}),
  } as unknown as ApplicationClient;
  const snapshot = {
    agentSetup: {
      complete: true,
      primary: "claude",
      enabled: ["claude", "codex"],
      session: null,
      management: { blockedReason: null },
      providers: [{ id: "claude" }, { id: "codex" }, { id: "kiro" }],
    },
  } as Snapshot;
  const render = () => {
    hooks.index = 0;
    return useProviderManagement(api, snapshot);
  };
  return { api, snapshot, render };
}
it("shares single-flight state and retryable failures across consumers", async () => {
  const { api, render } = fixture();
  let release!: () => void;
  vi.mocked(api.providerAction).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const gallery = render();
  const pending = gallery.act({ type: "set-primary", provider: "codex" });
  expect(render().pending).toBe(true);
  await gallery.act({ type: "disconnect", provider: "codex" });
  expect(api.providerAction).toHaveBeenCalledTimes(1);
  release();
  await pending;
  expect(render().pending).toBe(false);
  vi.mocked(api.providerAction).mockRejectedValueOnce(new Error("Save failed. Retry."));
  await render().act({ type: "disconnect", provider: "codex" });
  expect(render().error).toBe("Save failed. Retry.");
  await render().act({ type: "disconnect", provider: "codex" });
  expect(render().error).toBe("");
});
it("sends a disconnect for the only connected provider and returns to first-run setup", async () => {
  const { api, snapshot } = fixture();
  if (!snapshot.agentSetup) throw new Error("Missing setup");
  snapshot.agentSetup.enabled = ["claude"];
  hooks.index = 0;
  const sole = useProviderManagement(api, snapshot);
  await sole.act({ type: "disconnect", provider: "claude" });
  expect(api.providerAction).toHaveBeenCalledWith({ type: "disconnect", provider: "claude" });
  await sole.act({ type: "set-primary", provider: "claude" });
  expect(api.providerAction).toHaveBeenCalledTimes(1);
  snapshot.agentSetup = { ...snapshot.agentSetup, complete: false, primary: null, enabled: [] };
  hooks.index = 0;
  const empty = useProviderManagement(api, snapshot);
  expect(empty.addReason).toBeNull();
  empty.add();
  hooks.index = 0;
  expect(useProviderManagement(api, snapshot).mode).toBe("primary");
});
it("keeps primary actions blocked and clears only the selected role's saved default", async () => {
  const { api, render } = fixture();
  await render().act({ type: "disconnect", provider: "claude" });
  await render().act({ type: "set-primary", provider: "claude" });
  expect(api.providerAction).not.toHaveBeenCalled();
  const request = { type: "clear", provider: "claude", role: "worker" } as const;
  await render().clearDefault(request);
  expect(api.modelDefault).toHaveBeenCalledExactlyOnceWith(request);
});
it("saves a provider's Code Mode choice and reports a save that fails", async () => {
  const { api, render } = fixture();
  const setCodeModeOff = vi.fn(async () => {});
  api.setCodeModeOff = setCodeModeOff;
  await render().setCodeMode({ provider: "code60", off: true });
  expect(setCodeModeOff).toHaveBeenCalledExactlyOnceWith({ provider: "code60", off: true });
  expect(render().error).toBe("");
  delete api.setCodeModeOff;
  await render().setCodeMode({ provider: "code60", off: false });
  expect(render().error).toBe("Could not save Code Mode. Try again.");
});
it("uses add setup, gates duplicates and retains the creation control when the catalog is exhausted", () => {
  const { snapshot, render } = fixture();
  render().add();
  expect(render().mode).toBe("add");
  render().closeSetup();
  expect(render().mode).toBeNull();
  if (!snapshot.agentSetup) throw new Error("Missing setup");
  snapshot.agentSetup.enabled.push("kiro");
  expect(render().addReason).toBe("All supported providers are connected");
  render().add();
  expect(render().mode).toBeNull();
});

it("opens setup at the sign-in step of a connected provider and refuses others", () => {
  const { snapshot, render } = fixture();
  if (!snapshot.agentSetup) throw new Error("Missing setup");
  snapshot.agentSetup.providers = snapshot.agentSetup.providers.map((item) => ({
    ...item,
    loginMethods: ["default"],
  }));
  render().signIn("kiro");
  expect(render().mode).toBeNull();
  render().signIn("claude");
  expect(render()).toMatchObject({ mode: "reauth", provider: "claude" });
  render().closeSetup();
  expect(render()).toMatchObject({ mode: null, provider: null });
});
it("sends moves, including the primary's own, only for connected providers while unblocked", async () => {
  const { api, snapshot, render } = fixture();
  await render().act({ type: "move", provider: "claude", index: 1 });
  expect(api.providerAction).toHaveBeenLastCalledWith({
    type: "move",
    provider: "claude",
    index: 1,
  });
  await render().act({ type: "move", provider: "kiro", index: 0 });
  expect(api.providerAction).toHaveBeenCalledTimes(1);
  if (!snapshot.agentSetup) throw new Error("Missing setup");
  snapshot.agentSetup.management = { blockedReason: "Finish active work" };
  await render().act({ type: "move", provider: "codex", index: 0 });
  expect(api.providerAction).toHaveBeenCalledTimes(1);
});
