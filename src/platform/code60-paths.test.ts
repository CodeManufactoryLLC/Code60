import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  code60DataChain,
  code60Paths,
  SERVICE_ENVIRONMENT_KEYS,
  serviceEnvironment,
  xdgHome,
} from "./code60-paths.js";

const HOME = "/home/someone";

describe("xdgHome", () => {
  it("uses the documented defaults when the variables are unset or empty", () => {
    for (const env of [
      { HOME },
      { HOME, XDG_CONFIG_HOME: "", XDG_STATE_HOME: "", XDG_DATA_HOME: "" },
    ]) {
      expect(xdgHome(env, "XDG_CONFIG_HOME")).toBe(join(HOME, ".config"));
      expect(xdgHome(env, "XDG_STATE_HOME")).toBe(join(HOME, ".local", "state"));
      expect(xdgHome(env, "XDG_DATA_HOME")).toBe(join(HOME, ".local", "share"));
    }
  });

  it("uses absolute values, normalized", () => {
    const env = {
      HOME,
      XDG_CONFIG_HOME: "/xdg/config/",
      XDG_STATE_HOME: "/xdg/./state",
      XDG_DATA_HOME: "/xdg/other/../data",
    };
    expect(xdgHome(env, "XDG_CONFIG_HOME")).toBe("/xdg/config");
    expect(xdgHome(env, "XDG_STATE_HOME")).toBe("/xdg/state");
    expect(xdgHome(env, "XDG_DATA_HOME")).toBe("/xdg/data");
  });

  it("ignores relative or unsafe values instead of resolving them against the working directory", () => {
    for (const value of ["relative/config", "./config", "~/config", "/bad\nline"]) {
      const env = { HOME, XDG_CONFIG_HOME: value, XDG_STATE_HOME: value, XDG_DATA_HOME: value };
      expect(xdgHome(env, "XDG_CONFIG_HOME")).toBe(join(HOME, ".config"));
      expect(xdgHome(env, "XDG_STATE_HOME")).toBe(join(HOME, ".local", "state"));
      expect(xdgHome(env, "XDG_DATA_HOME")).toBe(join(HOME, ".local", "share"));
    }
  });
});

describe("code60Paths", () => {
  it("places configuration, state and data under their own base directories", () => {
    const paths = code60Paths({
      HOME,
      XDG_CONFIG_HOME: "/c",
      XDG_STATE_HOME: "/s",
      XDG_DATA_HOME: "/d",
    });
    expect(paths.configFile).toBe("/c/code60/config.json");
    expect(paths.desktopPreferences).toBe("/s/code60/desktop.json");
    expect(paths.gateway).toBe("/s/code60/gateway");
    expect(paths.mcpRuntime).toBe("/s/code60/mcp-runtime");
    expect(paths.defaultDatabase).toBe("/d/code60/databases/default.sqlite");
    expect(paths.providers).toBe("/d/code60/providers");
  });

  it("keeps every state location inside the state root", () => {
    const paths = code60Paths({ HOME });
    const state = join(HOME, ".local", "state", "code60");
    for (const key of [
      "gateway",
      "automations",
      "heartbeat",
      "relay",
      "workflows",
      "usage",
      "mcpConfiguration",
      "mcpAuthentication",
      "mcpRuntime",
      "codebaseIndex",
      "memory",
      "customAgents",
      "logs",
      "alerts",
      "browserNpmCache",
    ] as const)
      expect(paths[key].startsWith(`${state}/`)).toBe(true);
  });
});

describe("code60DataChain", () => {
  it("starts at the home directory for the default data home", () => {
    expect(code60DataChain({ HOME }, "providers", "codex")).toEqual({
      anchor: HOME,
      components: [".local", "share", "code60", "providers", "codex"],
    });
  });

  it("starts at a configured data home and ends at the same directory as code60Paths", () => {
    const env = { HOME, XDG_DATA_HOME: "/d" };
    const chain = code60DataChain(env, "providers", "codex");
    expect(chain).toEqual({ anchor: "/d", components: ["code60", "providers", "codex"] });
    expect(join(chain.anchor, ...chain.components)).toBe(join(code60Paths(env).providers, "codex"));
  });
});

describe("serviceEnvironment", () => {
  it("passes only the shared allowlist, in a stable order", () => {
    const env = {
      OPENAI_API_KEY: "not-passed",
      CODEX_HOME: "/codex",
      XDG_DATA_HOME: "/d",
      PATH: "/usr/bin",
      HOME,
      SHELL: "/bin/zsh",
      XDG_STATE_HOME: "/s",
      XDG_CONFIG_HOME: "/c",
    };
    const result = serviceEnvironment(env, true);
    expect(Object.keys(result)).toEqual([...SERVICE_ENVIRONMENT_KEYS]);
    expect(result).not.toHaveProperty("OPENAI_API_KEY");
  });

  it("leaves out unset and empty values", () => {
    expect(serviceEnvironment({ HOME, PATH: "", XDG_DATA_HOME: undefined }, true)).toEqual({
      HOME,
    });
  });

  it("refuses an unsafe CODEX_HOME when validating and omits it otherwise", () => {
    const env = { HOME, CODEX_HOME: "relative/codex" };
    expect(() => serviceEnvironment(env, true)).toThrow(/safe absolute paths/);
    expect(serviceEnvironment(env, false)).toEqual({ HOME });
  });
});
