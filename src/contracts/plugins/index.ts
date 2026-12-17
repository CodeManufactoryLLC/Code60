import { FACTORY_PLUGIN } from "./factory.js";
import { OPENSPEC_PLUGIN } from "./openspec.js";
import { SPECS_PLUGIN } from "./specs.js";
import { TASKS_PLUGIN } from "./tasks.js";

export * from "./factory.js";
export * from "./factory-line.js";
export * from "./openspec.js";
export type { PluginManifest } from "./plugin.js";
export * from "./spec-file.js";
export * from "./specs.js";
export * from "./tasks.js";

/** Every first-party plugin, in catalog order. */
export const PLUGINS = [TASKS_PLUGIN, OPENSPEC_PLUGIN, SPECS_PLUGIN, FACTORY_PLUGIN] as const;
export type PluginId = (typeof PLUGINS)[number]["id"];
export const PLUGIN_IDS: readonly PluginId[] = PLUGINS.map((plugin) => plugin.id);
/** Saved on/off choices, keyed by plugin id; a missing entry means the plugin's default. */
export type PluginSwitches = Partial<Record<string, boolean>>;

/** The plugins Settings → Plugins can turn off; the others are always on. */
export const SWITCHABLE_PLUGINS = PLUGINS.filter((plugin) => plugin.switchable);
/** Whether Settings → Plugins can turn plugin `id` off. */
export const pluginSwitchable = (id: string): boolean =>
  SWITCHABLE_PLUGINS.some((plugin) => plugin.id === id);

/**
 * Whether each plugin is on, from the saved switches and each plugin's default. A plugin that
 * cannot be switched is on whatever was saved for it before it became part of the core.
 */
export function pluginStates(saved: PluginSwitches | undefined): Record<PluginId, boolean> {
  return Object.fromEntries(
    PLUGINS.map((plugin) => [
      plugin.id,
      plugin.switchable ? (saved?.[plugin.id] ?? plugin.defaultEnabled) : true,
    ]),
  ) as Record<PluginId, boolean>;
}
/** Plugin pages, spread into the navigation page list. */
export const pluginPages = [
  TASKS_PLUGIN.page,
  OPENSPEC_PLUGIN.page,
  SPECS_PLUGIN.page,
  FACTORY_PLUGIN.page,
] as const;
