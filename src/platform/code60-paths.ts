import paths, { join, type PlatformPath } from "node:path";
import { userHome } from "./environment.js";

type Env = Readonly<Record<string, string | undefined>>;

const XDG_DEFAULTS = {
  XDG_CONFIG_HOME: [".config"],
  XDG_STATE_HOME: [".local", "state"],
  XDG_DATA_HOME: [".local", "share"],
} as const;
export type XdgBaseDirectory = keyof typeof XDG_DEFAULTS;

/** An explicitly configured base directory, or null when unset, empty, relative or unsafe. */
function configuredXdgHome(env: Env, name: XdgBaseDirectory, flavor: PlatformPath): string | null {
  const value = env[name];
  return value && flavor.isAbsolute(value) && !/[\0\r\n]/.test(value)
    ? flavor.resolve(value)
    : null;
}

/**
 * Resolves an XDG base directory. Per the XDG Base Directory specification, an unset, empty or
 * relative value is ignored in favour of the default under the user's home.
 *
 * `flavor` is the path rules to apply. It defaults to those of the running system; an adapter for
 * one operating system passes its own, so it describes that system's paths wherever it is run.
 */
export function xdgHome(env: Env, name: XdgBaseDirectory, flavor: PlatformPath = paths): string {
  return configuredXdgHome(env, name, flavor) ?? flavor.join(userHome(env), ...XDG_DEFAULTS[name]);
}

/** Every per-user Code60 location. Derive new locations here rather than joining base paths. */
export function code60Paths(env: Env) {
  const config = join(xdgHome(env, "XDG_CONFIG_HOME"), "code60");
  const state = join(xdgHome(env, "XDG_STATE_HOME"), "code60");
  const data = join(xdgHome(env, "XDG_DATA_HOME"), "code60");
  return {
    /** `$XDG_CONFIG_HOME/code60`: user-edited configuration (`config.json`, `mcp.json`). */
    config,
    configFile: join(config, "config.json"),
    /** `$XDG_STATE_HOME/code60`: runtime state and remembered preferences. */
    state,
    desktopPreferences: join(state, "desktop.json"),
    gateway: join(state, "gateway"),
    automations: join(state, "automations"),
    heartbeat: join(state, "heartbeat"),
    relay: join(state, "relay"),
    workflows: join(state, "workflows"),
    usage: join(state, "usage"),
    mcpConfiguration: join(state, "mcp-configuration"),
    mcpAuthentication: join(state, "mcp-authentication"),
    mcpRuntime: join(state, "mcp-runtime"),
    codebaseIndex: join(state, "codebase-index"),
    memory: join(state, "memory"),
    customAgents: join(state, "custom-agents"),
    logs: join(state, "logs"),
    alerts: join(state, "alerts"),
    browserNpmCache: join(state, "browser-npm-cache"),
    /** `$XDG_DATA_HOME/code60`: installed releases, databases and managed providers. */
    data,
    databases: join(data, "databases"),
    defaultDatabase: join(data, "databases", "default.sqlite"),
    providers: join(data, "providers"),
  };
}
export type Code60Paths = ReturnType<typeof code60Paths>;

/**
 * The directories to create, one at a time, to reach a location under `$XDG_DATA_HOME/code60`.
 * Starts at the user's home for the default data home so `.local` and `share` are checked too;
 * a configured data home is the user's explicit choice and is the starting point itself.
 */
export function code60DataChain(
  env: Env,
  ...components: string[]
): { anchor: string; components: string[] } {
  const configured = configuredXdgHome(env, "XDG_DATA_HOME", paths);
  return configured
    ? { anchor: configured, components: ["code60", ...components] }
    : {
        anchor: userHome(env),
        components: [...XDG_DEFAULTS.XDG_DATA_HOME, "code60", ...components],
      };
}
