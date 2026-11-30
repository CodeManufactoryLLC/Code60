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

export type OpenRouterKeyStatus = "configured" | "temporary" | "missing" | "locked" | "unavailable";

/** The keychain could not store the key; the caller may offer explicitly accepted temporary RAM. */
export class KeychainUnavailableError extends Error {
  constructor(readonly status: "locked" | "unavailable") {
    super(
      status === "locked"
        ? "The system keychain is locked. Unlock it, or keep the key in memory until the backend restarts."
        : "The system keychain is unavailable. Keep the key in memory until the backend restarts, or set OPENROUTER_API_KEY for the backend.",
    );
  }
}

/**
 * Write-only OpenRouter key storage in the OS keychain, with an explicitly accepted backend-RAM
 * fallback for hosts without one (SEC-4.2.18). The key is never returned outside the backend.
 */
export function openRouterKeyStore(credentials: CredentialStorePort) {
  /** Explicitly accepted temporary key; lives only until this backend process exits. */
  let temporary: string | null = null;
  const keychain = async (signal?: AbortSignal) => {
    try {
      return await credentials({ action: "get", ...address }, signal);
    } catch {
      return { status: "unavailable" as const };
    }
  };
  return {
    /** Backend-only: the stored key, or null when none is stored or the keychain is unusable. */
    async read(signal?: AbortSignal): Promise<string | null> {
      const result = await keychain(signal);
      return result.status === "available" && result.secret ? result.secret : temporary;
    },
    async status(signal?: AbortSignal): Promise<OpenRouterKeyStatus> {
      const result = await keychain(signal);
      if (result.status === "available" && result.secret) return "configured";
      if (temporary) return "temporary";
      if (result.status === "available") return "missing";
      return result.status === "locked" ? "locked" : "unavailable";
    },
    /** Store in the keychain; throws KeychainUnavailableError unless `temporary` was accepted. */
    async write(
      key: string,
      options: { signal?: AbortSignal; temporary?: boolean } = {},
    ): Promise<"keychain" | "temporary"> {
      let status: "available" | "locked" | "unavailable" | "uncertain";
      try {
        status = (await credentials({ action: "set", ...address, secret: key }, options.signal))
          .status;
      } catch {
        status = "unavailable";
      }
      if (status === "available") {
        temporary = null;
        return "keychain";
      }
      if (!options.temporary)
        throw new KeychainUnavailableError(status === "locked" ? "locked" : "unavailable");
      temporary = key;
      return "temporary";
    },
    async clear(signal?: AbortSignal): Promise<void> {
      temporary = null;
      let status: string;
      try {
        status = (await credentials({ action: "delete", ...address }, signal)).status;
      } catch {
        status = "unavailable";
      }
      // Without a keychain there is nothing persistent to remove; the RAM copy is already gone.
      if (status === "locked" || status === "uncertain")
        throw new Error("Could not remove the OpenRouter key from the system keychain.");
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
      try {
        await keys.write(answer.key, { signal: context.signal });
      } catch (error) {
        if (!(error instanceof KeychainUnavailableError)) throw error;
        // No usable keychain (for example a Linux dev container): ask before keeping it in RAM.
        const consent = await context.input({
          challengeId: randomUUID(),
          kind: "confirmation",
          confirmation: "keep-openrouter-key-in-memory",
        });
        if (consent.kind !== "confirmation" || !consent.accepted)
          throw new ProviderSetupError("keychain");
        await keys.write(answer.key, { signal: context.signal, temporary: true });
      }
    },
  };
}
