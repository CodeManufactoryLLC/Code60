import { join, posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { code60DataChain, code60DataChainFor, code60Paths, xdgHome } from "./code60-paths.js";

const HOME = "/home/someone";

// POSIX rules, whatever machine runs this.
describe("xdgHome", () => {
  it("uses the documented defaults when the variables are unset or empty", () => {
    for (const env of [
      { HOME },
      { HOME, XDG_CONFIG_HOME: "", XDG_STATE_HOME: "", XDG_DATA_HOME: "" },
    ]) {
      expect(xdgHome(env, "XDG_CONFIG_HOME", posix)).toBe(posix.join(HOME, ".config"));
      expect(xdgHome(env, "XDG_STATE_HOME", posix)).toBe(posix.join(HOME, ".local", "state"));
      expect(xdgHome(env, "XDG_DATA_HOME", posix)).toBe(posix.join(HOME, ".local", "share"));
    }
  });

  it("uses absolute values, normalized", () => {
    const env = {
      HOME,
      XDG_CONFIG_HOME: "/xdg/config/",
      XDG_STATE_HOME: "/xdg/./state",
      XDG_DATA_HOME: "/xdg/other/../data",
    };
    expect(xdgHome(env, "XDG_CONFIG_HOME", posix)).toBe("/xdg/config");
    expect(xdgHome(env, "XDG_STATE_HOME", posix)).toBe("/xdg/state");
    expect(xdgHome(env, "XDG_DATA_HOME", posix)).toBe("/xdg/data");
  });

  it("ignores relative or unsafe values instead of resolving them against the working directory", () => {
    for (const value of ["relative/config", "./config", "~/config", "/bad\nline"]) {
      const env = { HOME, XDG_CONFIG_HOME: value, XDG_STATE_HOME: value, XDG_DATA_HOME: value };
      expect(xdgHome(env, "XDG_CONFIG_HOME", posix)).toBe(posix.join(HOME, ".config"));
      expect(xdgHome(env, "XDG_STATE_HOME", posix)).toBe(posix.join(HOME, ".local", "state"));
      expect(xdgHome(env, "XDG_DATA_HOME", posix)).toBe(posix.join(HOME, ".local", "share"));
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
    expect(code60DataChainFor({ HOME }, posix, "providers", "codex")).toEqual({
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

// Windows rules apply wherever this runs: the path flavor names the operating system.
describe("Windows base directories", () => {
  const PROFILE = "C:\\Users\\someone";
  const folders = {
    HOME: PROFILE,
    APPDATA: "C:\\Users\\someone\\AppData\\Roaming",
    LOCALAPPDATA: "D:\\Local",
  };

  it("keeps configuration in the roaming folder and state and data in the local one", () => {
    expect(xdgHome(folders, "XDG_CONFIG_HOME", win32)).toBe(folders.APPDATA);
    expect(xdgHome(folders, "XDG_STATE_HOME", win32)).toBe("D:\\Local");
    expect(xdgHome(folders, "XDG_DATA_HOME", win32)).toBe("D:\\Local");
  });

  it("falls back to the standard profile folders when the variables are missing or unsafe", () => {
    for (const env of [
      { HOME: PROFILE },
      { HOME: PROFILE, APPDATA: "relative\\Roaming", LOCALAPPDATA: "C:\\bad\nline" },
    ]) {
      expect(xdgHome(env, "XDG_CONFIG_HOME", win32)).toBe(`${PROFILE}\\AppData\\Roaming`);
      expect(xdgHome(env, "XDG_STATE_HOME", win32)).toBe(`${PROFILE}\\AppData\\Local`);
      expect(xdgHome(env, "XDG_DATA_HOME", win32)).toBe(`${PROFILE}\\AppData\\Local`);
    }
  });

  it("still lets an XDG variable choose the place", () => {
    expect(xdgHome({ ...folders, XDG_STATE_HOME: "E:\\state" }, "XDG_STATE_HOME", win32)).toBe(
      "E:\\state",
    );
  });

  it("creates the data chain from the local folder, which already exists", () => {
    expect(code60DataChainFor(folders, win32, "providers", "codex")).toEqual({
      anchor: "D:\\Local",
      components: ["code60", "providers", "codex"],
    });
    expect(code60DataChainFor({ HOME: PROFILE }, win32, "providers")).toEqual({
      anchor: PROFILE,
      components: ["AppData", "Local", "code60", "providers"],
    });
    expect(code60DataChainFor({ ...folders, XDG_DATA_HOME: "E:\\data" }, win32)).toEqual({
      anchor: "E:\\data",
      components: ["code60"],
    });
  });
});
