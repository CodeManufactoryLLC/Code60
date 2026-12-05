import { TASKS_PLUGIN } from "./tasks.js";

export type { PluginManifest } from "./plugin.js";
export * from "./tasks.js";

/** Every first-party plugin, in catalog order (KB-ARCH-015). */
export const PLUGINS = [TASKS_PLUGIN] as const;
export type PluginId = (typeof PLUGINS)[number]["id"];
export const PLUGIN_IDS: readonly PluginId[] = PLUGINS.map((plugin) => plugin.id);
/** Plugin pages, spread into the navigation page list. */
export const pluginPages = [TASKS_PLUGIN.page] as const;
