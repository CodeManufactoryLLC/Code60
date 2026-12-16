import type { Capability } from "../knowledge.js";
import type { PageDefinition } from "../navigation.js";

/**
 * What a first-party plugin declares at build time. The registry in `index.ts`
 * is `as const`, so navigation and the capability catalog still derive their ids from it.
 */
export interface PluginManifest {
  /** Wire id: names the plugin in `plugin-call` and in `pluginRevisions`. */
  readonly id: string;
  readonly label: string;
  /** The plugin's page. Its id stays stable when a built-in feature becomes a plugin. */
  readonly page: PageDefinition;
  /** Whether the plugin is on until the user turns it off in Settings → Plugins. */
  readonly defaultEnabled: boolean;
  /**
   * Whether Settings → Plugins can turn it off. Projects, Specs and Factory are the core of
   * Code60, so they are always on; a saved choice to turn one off is ignored and kept.
   */
  readonly switchable: boolean;
  /** The plugin's entry in the generated capability catalog. */
  readonly capability: Capability;
}
