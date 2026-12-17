import { describe, expect, it, vi } from "vitest";
import type { SetupProviderId } from "../bridge/index.js";
import { AgentSetup } from "./agent-setup.js";
import { commandIdentity, PROVIDERS, ProviderMissingError } from "./provider-catalog.js";
import { loginMethods, ProviderSetupError } from "./provider-setup-policy.js";

/** A held promise a test releases, so an install stays in progress until the test says. */
function gate() {
  let release = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release };
}

/**
 * A setup whose connected providers are `connected` (the first is the primary), with a catalog
 * policy for each of `policies`. A test can hold an install open until it releases it.
 */
function fixture(
  options: {
    connected?: SetupProviderId[];
    policies?: SetupProviderId[];
    supported?: boolean;
    unavailable?: string;
    busy?: () => boolean;
  } = {},
) {
  const connected = options.connected ?? ["claude"];
  const commands = Object.fromEntries(
    PROVIDERS.map((provider) => [provider.id, [...provider.command]]),
  ) as Record<string, [string, ...string[]]>;
  const installed = new Set<string>();
  let hold: ReturnType<typeof gate> | undefined;
  const signals: AbortSignal[] = [];
  const policyFor = (id: SetupProviderId) => ({
    supported: options.supported,
    unavailable: options.unavailable,
    install: vi.fn(async (signal: AbortSignal) => {
      signals.push(signal);
      if (hold) {
        const stop = new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(new ProviderSetupError("timeout")), {
            once: true,
          }),
        );
        await Promise.race([hold.opened, stop]);
      }
      installed.add(id);
    }),
    cleanup: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
  });
  const ids = options.policies ?? connected;
  const policies = Object.fromEntries(ids.map((id) => [id, policyFor(id)])) as Record<
    string,
    ReturnType<typeof policyFor>
  >;
  const save = vi.fn(async () => {});
  const setup = new AgentSetup({
    command: (id) => commands[id],
    detect: async (id) => {
      if (!installed.has(id)) throw new ProviderMissingError(id);
    },
    probe: async () => {},
    providers: policies,
    save,
    changed: () => {},
    canChangePrimary: () => !(options.busy?.() ?? false),
  });
  setup.restore({
    version: 1,
    primary: connected[0],
    enabled: connected,
    commands: Object.fromEntries(
      connected.map((id) => [id, commandIdentity(commands[id] as [string, ...string[]])]),
    ),
  });
  const all = () => Object.values(policies);
  return {
    setup,
    policies,
    save,
    signals,
    hold: () => {
      hold = gate();
      return hold;
    },
    installed: (id: string) => installed.has(id),
    installs: () => all().reduce((sum, policy) => sum + policy.install.mock.calls.length, 0),
    cleanups: () => all().reduce((sum, policy) => sum + policy.cleanup.mock.calls.length, 0),
    logins: () => all().reduce((sum, policy) => sum + policy.login.mock.calls.length, 0),
  };
}

/** Waits until the repair install has finished and released the single setup lock. */
async function settled(setup: AgentSetup): Promise<void> {
  await vi.waitFor(() => {
    setup.begin({ mode: "add" });
  });
  const sessionId = setup.snapshot().session?.id ?? "";
  await setup.abandon({ sessionId });
}

describe("the Debugger's install-provider repair", () => {
  it("installs the pinned release for a connected provider without signing in or changing membership", async () => {
    const f = fixture({ connected: ["claude", "codex"] });
    const before = structuredClone(f.setup.record);
    expect(f.setup.installForRepair("codex")).toBeUndefined();
    await vi.waitFor(() => expect(f.installed("codex")).toBe(true));
    await settled(f.setup);
    expect(f.policies.codex?.cleanup).toHaveBeenCalled();
    expect(f.policies.codex?.install).toHaveBeenCalledTimes(1);
    expect(f.policies.claude?.install).not.toHaveBeenCalled();
    expect(f.logins()).toBe(0);
    expect(f.save).not.toHaveBeenCalled();
    expect(f.setup.record).toEqual(before);
    expect(f.setup.snapshot()).toMatchObject({ primary: "claude", session: null });
  });

  it("is refused while another repair runs, and holds the lock while it runs", async () => {
    const f = fixture();
    const held = f.hold();
    expect(f.setup.installForRepair("claude")).toBeUndefined();
    // A second repair, and a person's setup, wait for the one attempt (SEC-4.2.14).
    expect(f.setup.installForRepair("claude")).toBe("Another provider setup attempt is running.");
    expect(() => f.setup.begin({ mode: "add" })).toThrow(/Debugger repair/);
    held.release();
    await settled(f.setup);
    expect(f.installs()).toBe(1);
  });

  it("is refused while a person's setup is open or their install runs", async () => {
    const f = fixture({ policies: ["claude", "codex"] });
    f.setup.begin({ mode: "add" });
    expect(f.setup.installForRepair("claude")).toMatch(/open in Providers/);
    const sessionId = f.setup.snapshot().session?.id ?? "";
    await f.setup.attempt({ sessionId, provider: "codex" });
    expect(f.setup.snapshot().session).toMatchObject({ setupAction: "install" });
    const held = f.hold();
    f.setup.startProvider(
      { sessionId, provider: "codex", method: loginMethods.codex[0] ?? "default" },
      "page",
      true,
    );
    expect(f.setup.installForRepair("claude")).toBe("Another provider setup attempt is running.");
    held.release();
    await vi.waitFor(() => expect(f.setup.snapshot().session?.phase).toBe("success"));
    expect(f.installs()).toBe(1);
    expect(f.installed("claude")).toBe(false);
    await f.setup.abandon({ sessionId });
  });

  it("is refused for a provider Code60 cannot install, the Code60 Agent, or one not connected", () => {
    const unsupported = fixture({ supported: false, unavailable: "Not on this computer." });
    expect(unsupported.setup.installForRepair("claude")).toBe("Not on this computer.");
    const unknown = fixture();
    expect(unknown.setup.installForRepair("not-a-provider")).toMatch(/cannot install/);
    expect(unknown.setup.installForRepair("code60")).toMatch(/ships inside Code60/);
    const other = fixture({ policies: ["claude", "codex"] });
    expect(other.setup.installForRepair("codex")).toMatch(/not connected/);
    for (const f of [unsupported, unknown, other]) {
      expect(f.installs()).toBe(0);
      expect(f.cleanups()).toBe(0);
    }
  });

  it("is refused while agent work runs", () => {
    const f = fixture({ busy: () => true });
    expect(f.setup.installForRepair("claude")).toMatch(/Agent work is running/);
    expect(f.installs()).toBe(0);
  });

  it("is aborted by cancel and shutdown, which wait for it (SEC-4.2.15)", async () => {
    const f = fixture();
    f.hold();
    expect(f.setup.installForRepair("claude")).toBeUndefined();
    await vi.waitFor(() => expect(f.signals).toHaveLength(1));
    await f.setup.cancel();
    expect(f.signals[0]?.aborted).toBe(true);
    expect(f.installed("claude")).toBe(false);
    // The lock is free again once cleanup finished.
    expect(() => f.setup.begin({ mode: "add" })).not.toThrow();
  });

  it("blocks later attempts when its cleanup fails (SEC-4.2.9)", async () => {
    const f = fixture();
    f.policies.claude?.cleanup.mockRejectedValueOnce(new Error("process still running"));
    expect(f.setup.installForRepair("claude")).toBeUndefined();
    await vi.waitFor(() =>
      expect(f.setup.installForRepair("claude")).toBe("Provider setup cleanup has not finished."),
    );
    expect(f.installs()).toBe(0);
    expect(() => f.setup.begin({ mode: "add" })).toThrow(/cleanup is incomplete/);
  });

  it("leaves a person's own install working afterwards", async () => {
    const f = fixture({ policies: ["claude", "codex"] });
    expect(f.setup.installForRepair("claude")).toBeUndefined();
    await settled(f.setup);
    f.setup.begin({ mode: "add" });
    const sessionId = f.setup.snapshot().session?.id ?? "";
    await f.setup.attempt({ sessionId, provider: "codex" });
    f.setup.startProvider(
      { sessionId, provider: "codex", method: loginMethods.codex[0] ?? "default" },
      "page",
      true,
    );
    await vi.waitFor(() => expect(f.setup.snapshot().session?.phase).toBe("success"));
    expect(f.installed("codex")).toBe(true);
    await f.setup.finish({ sessionId });
    expect(f.setup.record?.enabled).toEqual(["claude", "codex"]);
  });
});
