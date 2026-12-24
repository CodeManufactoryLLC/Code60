import type { ModelDefaultRole } from "../bridge/index.js";
import type { Config, ProviderFallback, SessionSelection } from "../core/index.js";
import { PROVIDERS, providerDisplayName } from "./provider-catalog.js";

/** What a fallback reads, each time a start needs it, so it always sees the current setup. */
export interface ProviderFallbackSource {
  /** The verified providers in the person's saved order (`AgentSetup.enabled`). */
  enabled(): readonly string[];
  config(): Config | undefined;
  /** The provider's own saved session defaults for `role`. */
  selections(provider: string, role: ModelDefaultRole): readonly SessionSelection[] | undefined;
}

const known = new Set(PROVIDERS.map(({ id }) => id));

/**
 * The saved provider order as a run's fallback. Only verified, catalogued providers with a
 * configured command are offered, so a disconnected or unverified provider is skipped. A fallback
 * start uses the target provider's own `role` defaults, as a manual switch does. Workers
 * (`role` "worker") fall back only at their first session start.
 */
export function providerFallback(
  source: ProviderFallbackSource,
  role: ModelDefaultRole,
  adopted?: ProviderFallback["adopted"],
): ProviderFallback {
  const command = (provider: string) => {
    const agents = source.config()?.agents;
    return agents && Object.hasOwn(agents, provider) ? agents[provider]?.command : undefined;
  };
  return {
    order: () => source.enabled().filter((id) => known.has(id) && command(id)),
    target(provider) {
      if (!known.has(provider) || !source.enabled().includes(provider)) return undefined;
      const found = command(provider);
      if (!found) return undefined;
      const initialSettings = source.selections(provider, role);
      return { command: found, ...(initialSettings?.length ? { initialSettings } : {}) };
    },
    displayName: providerDisplayName,
    // A worker falls back only when it first starts; once it has run it keeps its provider.
    ...(role === "worker" ? { firstStartOnly: true } : {}),
    ...(adopted ? { adopted } : {}),
  };
}
