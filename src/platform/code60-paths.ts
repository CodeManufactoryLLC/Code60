import paths, { join, win32 } from "node:path";
import { userHome } from "./environment.js";

type Env = Readonly<Record<string, string | undefined>>;
type PlatformPath = typeof paths;

const XDG_DEFAULTS = {
  XDG_CONFIG_HOME: [".config"],
  XDG_STATE_HOME: [".local", "state"],
  XDG_DATA_HOME: [".local", "share"],
} as const;
export type XdgBaseDirectory = keyof typeof XDG_DEFAULTS;

/**
 * Windows keeps per-user settings in the roaming application data folder and per-machine state
 * and data in the local one. Each is named by an environment variable, with the standard place
 * under the user's profile when the variable is missing.
 */
const WINDOWS_DEFAULTS = {
  XDG_CONFIG_HOME: ["APPDATA", ["AppData", "Roaming"]],
  XDG_STATE_HOME: ["LOCALAPPDATA", ["AppData", "Local"]],
  XDG_DATA_HOME: ["LOCALAPPDATA", ["AppData", "Local"]],
} as const;

/** An absolute, safe directory named by `env[name]`, or null when unset, empty, relative or unsafe. */
function configuredDirectory(env: Env, name: string, flavor: PlatformPath): string | null {
  const value = env[name];
  return value && flavor.isAbsolute(value) && !/[\0\r\n]/.test(value)
    ? flavor.resolve(value)
    : null;
}

/**
 * Where a base directory is when no XDG variable names one: a starting directory that already
 * exists, and the components below it. On Windows that is the application data folder; elsewhere
 * the XDG default under the user's home.
 */
function defaultBase(
  env: Env,
  name: XdgBaseDirectory,
  flavor: PlatformPath,
): { anchor: string; components: readonly string[] } {
  if (flavor === win32) {
    const [variable, fallback] = WINDOWS_DEFAULTS[name];
    const named = configuredDirectory(env, variable, flavor);
    return named
      ? { anchor: named, components: [] }
      : { anchor: userHome(env), components: fallback };
  }
  return { anchor: userHome(env), components: XDG_DEFAULTS[name] };
}

/**
 * Resolves an XDG base directory. Per the XDG Base Directory specification, an unset, empty or
 * relative value is ignored in favour of the default: under the user's home, or on Windows the
 * application data folder (`%APPDATA%` for configuration, `%LOCALAPPDATA%` for state and data).
 *
 * `flavor` is the path rules to apply. It defaults to those of the running system; an adapter for
 * one operating system passes its own, so it describes that system's paths wherever it is run.
 */
export function xdgHome(env: Env, name: XdgBaseDirectory, flavor: PlatformPath = paths): string {
  const configured = configuredDirectory(env, name, flavor);
  if (configured) return configured;
  const { anchor, components } = defaultBase(env, name, flavor);
  return flavor.join(anchor, ...components);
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
    /** The conversation mailboxes, one SQLite file (`MAILBOX_STORE_FORMAT`). */
    mailbox: join(state, "mailbox.sqlite"),
    debugger: join(state, "debugger"),
    relay: join(state, "relay"),
    usage: join(state, "usage"),
    mcpConfiguration: join(state, "mcp-configuration"),
    mcpAuthentication: join(state, "mcp-authentication"),
    mcpRuntime: join(state, "mcp-runtime"),
    codebaseIndex: join(state, "codebase-index"),
    memory: join(state, "memory"),
    customAgents: join(state, "custom-agents"),
    logs: join(state, "logs"),
    /** Contributor dev telemetry; written only when `CODE60_DEV_TELEMETRY=1`. */
    devTelemetry: join(state, "dev-telemetry"),
    alerts: join(state, "alerts"),
    /** Images agents showed in their chats, private and named by the SHA-256 of their bytes. */
    shownImages: join(state, "chat-images"),
    /** What one-turn helpers (titles, overviews, reviews, drafts, memory) were sent. */
    helperTurns: join(state, "helper-turns"),
    /**
     * The GitHub sign-in, only in a Code60 container with no usable keychain and only after the
     * person's consent. A private directory holding `sign-in.json`.
     */
    githubSignIn: join(state, "github"),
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
 * a configured data home, or Windows' local application data folder, is the starting point
 * itself.
 */
export function code60DataChain(
  env: Env,
  ...components: string[]
): { anchor: string; components: string[] } {
  return code60DataChainFor(env, paths, ...components);
}

/** {@link code60DataChain} under the path rules of a named operating system. */
export function code60DataChainFor(
  env: Env,
  flavor: PlatformPath,
  ...components: string[]
): { anchor: string; components: string[] } {
  const configured = configuredDirectory(env, "XDG_DATA_HOME", flavor);
  if (configured) return { anchor: configured, components: ["code60", ...components] };
  const base = defaultBase(env, "XDG_DATA_HOME", flavor);
  return { anchor: base.anchor, components: [...base.components, "code60", ...components] };
}
