export * from "./workstreams.js";

/** Features that answer plugin calls (`src/bridge/plugins`). */
export const PLUGIN_IDS = ["workstreams"] as const;
export type PluginId = (typeof PLUGIN_IDS)[number];
