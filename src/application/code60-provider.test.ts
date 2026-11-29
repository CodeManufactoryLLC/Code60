import { describe, expect, it, vi } from "vitest";
import type { CoreDeps } from "../core/index.js";
import type { CredentialStorePort } from "../platform/index.js";
import { AgentSetup } from "./agent-setup.js";
import {
  code60ProviderAgents,
  code60SetupPolicy,
  OPENROUTER_KEY_ENV,
  openRouterKeyStore,
} from "./code60-provider.js";
import { PROVIDERS } from "./provider-catalog.js";

// Assemble the synthetic key at runtime so repository secret scanning does not flag the fixture.
const KEY = ["sk", "or", "v1", "synthetic", "fixture"].join("-");

/** In-memory keychain that records every request it receives. */
function memoryKeychain(
  initial: string | null = null,
  status: "available" | "locked" = "available",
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

  it("treats a failing helper as unavailable", async () => {
    const keys = openRouterKeyStore(async () => {
      throw new Error("helper crashed");
    });
    expect(await keys.status()).toBe("unavailable");
    expect(await keys.read()).toBeNull();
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
      { write: async () => {} },
      { [OPENROUTER_KEY_ENV]: "env-key" },
    );
    expect(policy.supported).toBe(false);
  });
});
