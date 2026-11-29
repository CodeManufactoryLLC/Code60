import { createHash, randomUUID } from "node:crypto";
import type { CoreDeps } from "../core/index.js";
import type { CredentialStorePort } from "../platform/index.js";
import { commandIdentity, PROVIDERS } from "./provider-catalog.js";
import { ProviderSetupError, type ProviderSetupPolicy } from "./provider-setup-policy.js";

/** Environment variable the built-in Code60 Agent reads its OpenRouter key from. */
export const OPENROUTER_KEY_ENV = "OPENROUTER_API_KEY";
const OPENROUTER_KEYS_URL = "https://openrouter.ai/keys";
/** Fixed keychain address of the single provider credential Code60 stores (SEC-4.2.18). */
const address = {
  service: "code60.provider.openrouter",
  account: createHash("sha256").update("code60.provider.openrouter.api-key").digest("hex"),
} as const;

export type OpenRouterKeyStatus = "configured" | "missing" | "locked" | "unavailable";

/** Write-only OpenRouter key storage in the OS keychain. The key is never returned to callers outside the backend. */
export function openRouterKeyStore(credentials: CredentialStorePort) {
  return {
    /** Backend-only: the stored key, or null when none is stored or the keychain is unusable. */
    async read(signal?: AbortSignal): Promise<string | null> {
      try {
        const result = await credentials({ action: "get", ...address }, signal);
        return result.status === "available" && result.secret ? result.secret : null;
      } catch {
        return null;
      }
    },
    async status(signal?: AbortSignal): Promise<OpenRouterKeyStatus> {
      try {
        const result = await credentials({ action: "get", ...address }, signal);
        if (result.status === "available") return result.secret ? "configured" : "missing";
        return result.status === "locked" ? "locked" : "unavailable";
      } catch {
        return "unavailable";
      }
    },
    async write(key: string, signal?: AbortSignal): Promise<void> {
      const result = await credentials({ action: "set", ...address, secret: key }, signal);
      if (result.status !== "available") throw new ProviderSetupError("login");
    },
    async clear(signal?: AbortSignal): Promise<void> {
      const result = await credentials({ action: "delete", ...address }, signal);
      if (result.status !== "available") throw new Error("Could not remove the OpenRouter key.");
    },
  };
}
export type OpenRouterKeyStore = ReturnType<typeof openRouterKeyStore>;

const standardCommand = () => PROVIDERS.find((provider) => provider.id === "code60")?.command ?? [];

/**
 * Inject the stored OpenRouter key into the built-in Code60 Agent only. A key already present in
 * the backend or spec environment wins, and custom launch commands are left untouched.
 */
export function code60ProviderAgents(
  agents: CoreDeps["agents"],
  env: NodeJS.ProcessEnv,
  keys: Pick<OpenRouterKeyStore, "read"> | undefined,
): CoreDeps["agents"] {
  if (!keys) return agents;
  const prepare = async (spec: Parameters<CoreDeps["agents"]["start"]>[0]) => {
    if (
      spec.name !== "code60" ||
      env[OPENROUTER_KEY_ENV] ||
      spec.env?.[OPENROUTER_KEY_ENV] ||
      commandIdentity(spec.command) !== commandIdentity(standardCommand())
    )
      return spec;
    const key = await keys.read();
    if (!key) return spec;
    const base =
      spec.env ??
      Object.fromEntries(
        Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      );
    return { ...spec, env: { ...base, [OPENROUTER_KEY_ENV]: key } };
  };
  const restore = agents.restore?.bind(agents);
  return {
    start: async (spec, signal) => agents.start(await prepare(spec), signal),
    ...(restore
      ? {
          restore: async (spec: Parameters<typeof restore>[0], id: string, signal?: AbortSignal) =>
            restore(await prepare(spec), id, signal),
        }
      : {}),
  };
}

/** Setup for the bundled agent: nothing to install; "sign in" asks for an OpenRouter API key. */
export function code60SetupPolicy(
  keys: Pick<OpenRouterKeyStore, "write">,
  env: NodeJS.ProcessEnv,
): ProviderSetupPolicy {
  return {
    supported: !env[OPENROUTER_KEY_ENV],
    install: async () => {},
    cleanup: async () => {},
    login: async (context) => {
      const answer = await context.input({
        challengeId: randomUUID(),
        kind: "api-key",
        verificationUrl: OPENROUTER_KEYS_URL,
      });
      if (answer.kind !== "api-key") throw new ProviderSetupError("login");
      await keys.write(answer.key, context.signal);
    },
  };
}
