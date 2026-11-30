import { describe, expect, it, vi } from "vitest";
import type { CoreDeps } from "../core/index.js";
import type { CredentialStorePort } from "../platform/index.js";
import { AgentSetup } from "./agent-setup.js";
import {
  code60ProviderAgents,
  code60SetupPolicy,
  EnvironmentKeyError,
  KeychainUnavailableError,
  OPENROUTER_KEY_ENV,
  openRouterKeyStore,
  takeEnvironmentKey,
} from "./code60-provider.js";
import { PROVIDERS } from "./provider-catalog.js";

// Assemble the synthetic key at runtime so repository secret scanning does not flag the fixture.
const KEY = ["sk", "or", "v1", "synthetic", "fixture"].join("-");

/** In-memory keychain that records every request it receives. */
function memoryKeychain(
  initial: string | null = null,
  status: "available" | "locked" | "unavailable" = "available",
) {
  let secret = initial;
  const requests: Parameters<CredentialStorePort>[0][] = [];
  const port: CredentialStorePort = async (request) => {
    requests.push(request);
    if (status !== "available") return { status };
    if (request.action === "set") secret = request.secret;
    if (request.action === "delete") secret = null;
    return request.action === "get" ? { status, secret } : { status };
  };
  return { port, requests, secret: () => secret };
}

function recordingAgents() {
  const specs: Parameters<CoreDeps["agents"]["start"]>[0][] = [];
  const agents = {
    start: vi.fn(async (spec: Parameters<CoreDeps["agents"]["start"]>[0]) => {
      specs.push(spec);
      return {} as Awaited<ReturnType<CoreDeps["agents"]["start"]>>;
    }),
    restore: vi.fn(async (spec: Parameters<CoreDeps["agents"]["start"]>[0]) => {
      specs.push(spec);
      return {} as Awaited<ReturnType<CoreDeps["agents"]["start"]>>;
    }),
  } as unknown as CoreDeps["agents"];
  return { agents, specs };
}

const standard = PROVIDERS.find((provider) => provider.id === "code60")?.command ?? ["missing"];
const spec = (name: string, command: readonly [string, ...string[]] = standard as never) => ({
  name,
  command,
  cwd: "/tmp/worktree",
});

describe("OpenRouter key store", () => {
  it("writes, reports and clears the key at one fixed keychain address", async () => {
    const keychain = memoryKeychain();
    const keys = openRouterKeyStore(keychain.port);
    expect(await keys.status()).toBe("missing");
    await keys.write(KEY);
    expect(await keys.status()).toBe("configured");
    expect(await keys.read()).toBe(KEY);
    await keys.clear();
    expect(await keys.status()).toBe("missing");
    expect(await keys.read()).toBeNull();
    const services = new Set(keychain.requests.map((request) => request.service));
    const accounts = new Set(keychain.requests.map((request) => request.account));
    expect([...services]).toEqual(["code60.provider.openrouter"]);
    expect(accounts.size).toBe(1);
  });

  it("reports a locked keychain and refuses to pretend a write succeeded", async () => {
    const keys = openRouterKeyStore(memoryKeychain(null, "locked").port);
    expect(await keys.status()).toBe("locked");
    expect(await keys.read()).toBeNull();
    await expect(keys.write(KEY)).rejects.toThrow();
  });

  it("keeps the key only in memory after explicit consent when no keychain works", async () => {
    const keychain = memoryKeychain(null, "unavailable");
    const keys = openRouterKeyStore(keychain.port);
    await expect(keys.write(KEY)).rejects.toBeInstanceOf(KeychainUnavailableError);
    expect(await keys.read()).toBeNull();
    expect(await keys.write(KEY, { temporary: true })).toBe("temporary");
    expect(await keys.status()).toBe("temporary");
    expect(await keys.read()).toBe(KEY);
    await keys.clear();
    expect(await keys.read()).toBeNull();
    expect(await keys.status()).toBe("unavailable");
    // A fresh store (a backend restart) never remembers the RAM copy.
    await keys.write(KEY, { temporary: true });
    expect(await openRouterKeyStore(keychain.port).read()).toBeNull();
  });

  it("treats a failing helper as unavailable", async () => {
    const keys = openRouterKeyStore(async () => {
      throw new Error("helper crashed");
    });
    expect(await keys.status()).toBe("unavailable");
    expect(await keys.read()).toBeNull();
  });
});

describe("environment-supplied OpenRouter key", () => {
  it("takes the key out of the backend environment so nothing else inherits it", () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", [OPENROUTER_KEY_ENV]: `  ${KEY}\n` };
    expect(takeEnvironmentKey(env)).toBe(KEY);
    expect(OPENROUTER_KEY_ENV in env).toBe(false);
    expect(env).toEqual({ PATH: "/usr/bin" });
    // A blank value is not a key, and is still removed.
    const blank: NodeJS.ProcessEnv = { [OPENROUTER_KEY_ENV]: "  " };
    expect(takeEnvironmentKey(blank)).toBeNull();
    expect(blank).toEqual({});
    // Nothing to take: the environment is not touched, even when it cannot be changed.
    expect(takeEnvironmentKey(Object.freeze({ PATH: "/usr/bin" }))).toBeNull();
  });

  it("is read-only, wins over a stored key and is never copied to the keychain", async () => {
    const keychain = memoryKeychain("stored-key");
    const keys = openRouterKeyStore(keychain.port, KEY);
    expect(keys.fromEnvironment).toBe(true);
    expect(await keys.status()).toBe("environment");
    expect(await keys.read()).toBe(KEY);
    await expect(keys.write("replacement")).rejects.toBeInstanceOf(EnvironmentKeyError);
    await expect(keys.write("replacement", { temporary: true })).rejects.toBeInstanceOf(
      EnvironmentKeyError,
    );
    await expect(keys.clear()).rejects.toBeInstanceOf(EnvironmentKeyError);
    expect(keychain.requests).toEqual([]);
    expect(keychain.secret()).toBe("stored-key");
    expect(openRouterKeyStore(keychain.port).fromEnvironment).toBe(false);
  });

  it("reaches only the standard Code60 Agent command", async () => {
    const { agents, specs } = recordingAgents();
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", [OPENROUTER_KEY_ENV]: KEY };
    const keys = openRouterKeyStore(memoryKeychain().port, takeEnvironmentKey(env));
    const wrapped = code60ProviderAgents(agents, env, keys);
    await wrapped.start(spec("code60"), undefined);
    await wrapped.start(
      spec("claude", ["npx", "-y", "@agentclientprotocol/claude-agent-acp"]),
      undefined,
    );
    await wrapped.start(spec("code60", ["/custom/agent"]), undefined);
    expect(specs.map((item) => item.env?.[OPENROUTER_KEY_ENV])).toEqual([
      KEY,
      undefined,
      undefined,
    ]);
    // Processes that inherit the backend environment no longer find the key there.
    expect(specs[1]?.env).toBeUndefined();
    expect(env[OPENROUTER_KEY_ENV]).toBeUndefined();
  });

  it("verifies the operator's key in setup without offering key entry", () => {
    const keys = openRouterKeyStore(memoryKeychain().port, KEY);
    expect(code60SetupPolicy(keys, {}).supported).toBe(false);
    expect(code60SetupPolicy(openRouterKeyStore(memoryKeychain().port), {}).supported).toBe(true);
  });
});

describe("code60ProviderAgents", () => {
  const keys = { read: async () => KEY };
  const env = { PATH: "/usr/bin", HOME: "/home/test" };

  it("injects the stored key into the standard Code60 Agent command only", async () => {
    const { agents, specs } = recordingAgents();
    const wrapped = code60ProviderAgents(agents, env, keys);
    await wrapped.start(spec("code60"), undefined);
    await wrapped.restore?.(spec("code60"), "session-1");
    expect(specs.map((item) => item.env?.[OPENROUTER_KEY_ENV])).toEqual([KEY, KEY]);
    expect(specs[0]?.env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/test" });
  });

  it("never injects the key into other providers or custom commands", async () => {
    const { agents, specs } = recordingAgents();
    const wrapped = code60ProviderAgents(agents, env, keys);
    await wrapped.start(
      spec("claude", ["npx", "-y", "@agentclientprotocol/claude-agent-acp"]),
      undefined,
    );
    await wrapped.start(spec("code60", ["/custom/agent"]), undefined);
    expect(specs.every((item) => item.env === undefined)).toBe(true);
  });

  it("lets a key already in the environment win and leaves the spec alone without a key", async () => {
    const { agents, specs } = recordingAgents();
    await code60ProviderAgents(agents, { ...env, [OPENROUTER_KEY_ENV]: "env-key" }, keys).start(
      spec("code60"),
      undefined,
    );
    await code60ProviderAgents(agents, env, { read: async () => null }).start(
      spec("code60"),
      undefined,
    );
    expect(specs.map((item) => item.env)).toEqual([undefined, undefined]);
  });
});

describe("Code60 Agent setup", () => {
  it("asks for an OpenRouter key, stores it, and verifies with a fresh probe", async () => {
    const keychain = memoryKeychain();
    const keys = openRouterKeyStore(keychain.port);
    const save = vi.fn(async () => {});
    const setup = new AgentSetup({
      command: () => [...standard] as [string, ...string[]],
      detect: async () => {},
      probe: async () => {
        if (!keychain.secret())
          throw Object.assign(new Error("Authentication required"), { authRequired: true });
      },
      providers: { code60: code60SetupPolicy(keys, {}) },
      save,
      changed: () => {},
      canChangePrimary: () => true,
    });
    setup.begin({ mode: "primary" });
    const sessionId = setup.snapshot().session?.id ?? "";
    expect(setup.snapshot().providers[0]).toMatchObject({
      id: "code60",
      loginMethods: ["api-key"],
    });

    await setup.attempt({ sessionId, provider: "code60" });
    expect(setup.snapshot().session).toMatchObject({
      phase: "failed",
      setupAction: "login",
      error: "Enter an OpenRouter API key to connect Code60 Agent.",
    });

    const request = { sessionId, provider: "code60" as const, method: "api-key" as const };
    const { attemptId } = setup.startProvider(request, "page-a", false);
    const address = { sessionId, provider: "code60" as const, attemptId };
    await vi.waitFor(() =>
      expect(setup.readProvider(address, "page-a").challenge?.kind).toBe("api-key"),
    );
    const challenge = setup.readProvider(address, "page-a").challenge;
    expect(challenge).toMatchObject({ verificationUrl: "https://openrouter.ai/keys" });
    setup.submitProvider(
      {
        ...address,
        challengeId: challenge?.challengeId ?? "",
        answer: { kind: "api-key", key: KEY },
      },
      "page-a",
    );
    await vi.waitFor(() => expect(setup.snapshot().session?.phase).toBe("success"));
    expect(keychain.secret()).toBe(KEY);
    expect(JSON.stringify(setup.snapshot())).not.toContain(KEY);
    await setup.finish({ sessionId });
    expect(setup.record).toMatchObject({ primary: "code60", enabled: ["code60"] });
  });

  it("defers to a backend OPENROUTER_API_KEY instead of offering key entry", () => {
    const policy = code60SetupPolicy(
      { write: async () => "keychain" as const },
      { [OPENROUTER_KEY_ENV]: "env-key" },
    );
    expect(policy.supported).toBe(false);
  });
});

describe("Code60 Agent setup without a keychain", () => {
  async function attempt(accept: boolean) {
    const keys = openRouterKeyStore(memoryKeychain(null, "unavailable").port);
    const setup = new AgentSetup({
      command: () => [...standard] as [string, ...string[]],
      detect: async () => {},
      probe: async () => {
        if (!(await keys.read()))
          throw Object.assign(new Error("Authentication required"), { authRequired: true });
      },
      providers: { code60: code60SetupPolicy(keys, {}) },
      save: async () => {},
      changed: () => {},
      canChangePrimary: () => true,
    });
    setup.begin({ mode: "primary" });
    const sessionId = setup.snapshot().session?.id ?? "";
    await setup.attempt({ sessionId, provider: "code60" });
    const { attemptId } = setup.startProvider(
      { sessionId, provider: "code60", method: "api-key" },
      "page-a",
      false,
    );
    const address = { sessionId, provider: "code60" as const, attemptId };
    const next = async (kind: string) => {
      await vi.waitFor(() =>
        expect(setup.readProvider(address, "page-a").challenge?.kind).toBe(kind),
      );
      return setup.readProvider(address, "page-a").challenge?.challengeId ?? "";
    };
    setup.submitProvider(
      { ...address, challengeId: await next("api-key"), answer: { kind: "api-key", key: KEY } },
      "page-a",
    );
    const consent = await next("confirmation");
    expect(setup.readProvider(address, "page-a").challenge).toMatchObject({
      confirmation: "keep-openrouter-key-in-memory",
    });
    setup.submitProvider(
      { ...address, challengeId: consent, answer: { kind: "confirmation", accepted: accept } },
      "page-a",
    );
    await vi.waitFor(() =>
      expect(["success", "failed"]).toContain(setup.snapshot().session?.phase),
    );
    return { setup, keys };
  }

  it("connects after the user agrees to keep the key in memory until restart", async () => {
    const { setup, keys } = await attempt(true);
    expect(setup.snapshot().session?.phase).toBe("success");
    expect(await keys.status()).toBe("temporary");
    expect(JSON.stringify(setup.snapshot())).not.toContain(KEY);
  });

  it("explains the missing keychain instead of a generic sign-in failure when declined", async () => {
    const { setup, keys } = await attempt(false);
    expect(setup.snapshot().session).toMatchObject({
      phase: "failed",
      failureReason: "keychain",
      setupAction: "login",
    });
    expect(setup.snapshot().session?.error).toContain("system keychain is unavailable");
    expect(await keys.read()).toBeNull();
  });
});
