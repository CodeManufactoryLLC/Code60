export * from "./campaigns.js";

/** Features that answer plugin calls (`src/bridge/plugins`). */
export const PLUGIN_IDS = ["campaigns"] as const;
export type PluginId = (typeof PLUGIN_IDS)[number];
