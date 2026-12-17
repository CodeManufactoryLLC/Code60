import { FACTORY_PLUGIN } from "./factory.js";
import { SPECS_PLUGIN } from "./specs.js";
import { TASKS_PLUGIN } from "./tasks.js";

export * from "./factory.js";
export * from "./factory-line.js";
export type { PluginManifest } from "./plugin.js";
export * from "./spec-file.js";
export * from "./specs.js";
export * from "./tasks.js";

/** Every first-party plugin, in catalog order. */
export const PLUGINS = [TASKS_PLUGIN, SPECS_PLUGIN, FACTORY_PLUGIN] as const;
export type PluginId = (typeof PLUGINS)[number]["id"];
export const PLUGIN_IDS: readonly PluginId[] = PLUGINS.map((plugin) => plugin.id);
/** Plugin pages, spread into the navigation page list. */
export const pluginPages = [TASKS_PLUGIN.page, SPECS_PLUGIN.page, FACTORY_PLUGIN.page] as const;
