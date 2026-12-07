import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeHost } from "../platform/index.js";
import { type AutostartPorts, setStartAtLogin, startsAtLogin } from "./autostart.js";
import { statusPage, TITLE_BAR_OVERLAY, trayMenu, windowBackground } from "./menu.js";
import { navigationDecision, permissionGranted } from "./navigation.js";
import {
  backendEnvironment,
  QUIT_SWITCH,
  quitRequested,
  resolveBackendRuntime,
} from "./runtime.js";

const ORIGIN = "http://127.0.0.1:6060";

describe("navigation policy", () => {
  it("loads only the backend's own origin in the window", () => {
    expect(navigationDecision(ORIGIN, `${ORIGIN}/`)).toBe("app");
    expect(navigationDecision(ORIGIN, `${ORIGIN}/api/connection?x=1#y`)).toBe("app");
    // A different port or host is a different origin, even on loopback.
    expect(navigationDecision(ORIGIN, "http://127.0.0.1:6061/")).toBe("external");
    expect(navigationDecision(ORIGIN, "http://localhost:6060/")).toBe("external");
  });

  it("sends plain web links to the browser and refuses everything else", () => {
    expect(navigationDecision(ORIGIN, "https://example.com/docs")).toBe("external");
    for (const target of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<script>1</script>",
      "code60://anything",
      "about:blank",
      "https://user:secret@example.com/",
      `${ORIGIN.replace("//", "//user@")}/`,
      "https://example.com/a b",
      "https://example.com/\\evil",
      "https://example.com/\u0000",
      "not a url",
      "",
      `https://example.com/${"a".repeat(2100)}`,
    ])
      expect(navigationDecision(ORIGIN, target), target).toBe("deny");
  });

  it("treats every address as foreign while there is no backend", () => {
    expect(navigationDecision("", `${ORIGIN}/`)).toBe("external");
    expect(navigationDecision("", "file:///tmp/x")).toBe("deny");
  });

  it("grants only clipboard writes, and only to the backend's origin", () => {
    expect(permissionGranted(ORIGIN, `${ORIGIN}/page`, "clipboard-sanitized-write")).toBe(true);
    expect(permissionGranted(ORIGIN, "https://example.com/", "clipboard-sanitized-write")).toBe(
      false,
    );
    for (const permission of [
      "media",
      "geolocation",
      "notifications",
      "clipboard-read",
      "openExternal",
    ])
      expect(permissionGranted(ORIGIN, `${ORIGIN}/`, permission), permission).toBe(false);
    expect(permissionGranted(ORIGIN, "not a url", "clipboard-sanitized-write")).toBe(false);
    expect(permissionGranted("", "", "clipboard-sanitized-write")).toBe(false);
  });
});

describe("backend runtime", () => {
  it("uses the package's own Node.js and backend tree when packaged", () => {
    // Joined, so each path is spelled with the separator of the system the shell runs on.
    const resources = "/Applications/Code60.app/Contents/Resources";
    expect(
      resolveBackendRuntime({
        packaged: true,
        resourcesPath: resources,
        sourceRoot: "/ignored",
        env: { CODE60_SHELL_NODE: "/usr/local/bin/node" },
      }),
    ).toEqual({
      node: join(resources, "node", "bin", "node"),
      entry: join(resources, "backend", "dist", "gateway", "main.js"),
      cwd: join(resources, "backend"),
      icon: join(resources, "icon.png"),
    });
  });

  it("runs a source checkout only on an explicitly named absolute Node.js", () => {
    const inputs = { packaged: false, resourcesPath: "/ignored", sourceRoot: "/work/code60" };
    expect(
      resolveBackendRuntime({ ...inputs, env: { CODE60_SHELL_NODE: "/opt/node/bin/node" } }),
    ).toEqual({
      node: "/opt/node/bin/node",
      entry: join("/work/code60", "dist", "gateway", "main.js"),
      cwd: "/work/code60",
      icon: join("/work/code60", "packaging", "icon.png"),
    });
    for (const env of [
      {},
      { CODE60_SHELL_NODE: "node" },
      { CODE60_SHELL_NODE: "/bin/node\u0000x" },
    ])
      expect(() => resolveBackendRuntime({ ...inputs, env })).toThrow("CODE60_SHELL_NODE");
  });

  it("names the operating system's own executable and icon files when told them", () => {
    const runtime = resolveBackendRuntime({
      packaged: true,
      resourcesPath: "resources",
      sourceRoot: "ignored",
      env: {},
      nodeExecutable: "node.exe",
      iconFile: "icon.ico",
    });
    expect(runtime.node).toBe(join("resources", "node", "bin", "node.exe"));
    expect(runtime.icon).toBe(join("resources", "icon.ico"));
  });

  it("recognises a request to quit only among a command line's arguments", () => {
    expect(QUIT_SWITCH).toBe("--quit");
    expect(quitRequested(["Code60.exe", "--quit"])).toBe(true);
    // A second launch's command line reaches the running instance with switches Chromium adds.
    expect(quitRequested(["Code60.exe", "--allow-file-access-from-files", "--quit"])).toBe(true);
    expect(quitRequested(["Code60.exe"])).toBe(false);
    expect(quitRequested(["--quit"])).toBe(false);
    expect(quitRequested(["Code60.exe", "--quit=1", "quit", "--quitting"])).toBe(false);
    expect(quitRequested([])).toBe(false);
  });

  it("keeps Electron's own variables out of the backend's environment", () => {
    expect(
      backendEnvironment({
        HOME: "/home/someone",
        PATH: "/usr/bin",
        XDG_STATE_HOME: "/state",
        ELECTRON_RUN_AS_NODE: "1",
        ELECTRON_ENABLE_LOGGING: "1",
        CODE60_SHELL_NODE: "/opt/node",
        NODE_OPTIONS: "--inspect",
        CHROME_DESKTOP: "code60.desktop",
        EMPTY: undefined,
      }),
    ).toEqual({ HOME: "/home/someone", PATH: "/usr/bin", XDG_STATE_HOME: "/state" });
  });
});

describe("tray menu", () => {
  const ready = { kind: "ready", origin: ORIGIN, owned: true } as const;
  const find = (items: ReturnType<typeof trayMenu>, id: string) =>
    items.find((item) => "id" in item && item.id === id);

  it("always offers Open and Quit, and never a way to close the backend by closing the window", () => {
    for (const backend of [
      { kind: "starting" },
      ready,
      { kind: "failed", reason: "x" },
      { kind: "stopped" },
    ] as const) {
      const items = trayMenu({ backend, startAtLogin: false, requirePairing: false });
      expect(find(items, "open")).toMatchObject({ enabled: true });
      expect(find(items, "quit")).toMatchObject({ enabled: true });
    }
    expect(
      find(
        trayMenu({ backend: { kind: "stopping" }, startAtLogin: null, requirePairing: null }),
        "quit",
      ),
    ).toMatchObject({ enabled: false });
  });

  it("offers a retry only after a failure", () => {
    const failed = trayMenu({
      backend: { kind: "failed", reason: "x" },
      startAtLogin: false,
      requirePairing: null,
    });
    expect(find(failed, "restart-backend")).toMatchObject({ enabled: true });
    expect(
      find(
        trayMenu({ backend: ready, startAtLogin: false, requirePairing: false }),
        "restart-backend",
      ),
    ).toBeUndefined();
  });

  it("enables pairing controls only against a ready backend with a known policy", () => {
    const on = trayMenu({ backend: ready, startAtLogin: true, requirePairing: true });
    expect(find(on, "require-pairing")).toMatchObject({ enabled: true, checked: true });
    expect(find(on, "show-pairing-code")).toMatchObject({ enabled: true });
    expect(find(on, "start-at-login")).toMatchObject({ enabled: true, checked: true });
    const off = trayMenu({ backend: ready, startAtLogin: null, requirePairing: false });
    expect(find(off, "require-pairing")).toMatchObject({ enabled: true, checked: false });
    expect(find(off, "show-pairing-code")).toMatchObject({ enabled: false });
    expect(find(off, "start-at-login")).toMatchObject({ enabled: false, checked: false });
    const starting = trayMenu({
      backend: { kind: "starting" },
      startAtLogin: false,
      requirePairing: true,
    });
    expect(find(starting, "require-pairing")).toMatchObject({ enabled: false });
    expect(find(starting, "show-pairing-code")).toMatchObject({ enabled: false });
  });

  it("builds a status page that cannot carry markup from its text", () => {
    const page = statusPage("Could not start", '<script>alert("x")</script> & more');
    expect(page.startsWith("data:text/html;charset=utf-8,")).toBe(true);
    const html = decodeURIComponent(page.slice(page.indexOf(",") + 1));
    expect(html).toContain("Could not start");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&#60;script&#62;");
  });

  it("gives the status page a draggable strip under the window controls", () => {
    const page = statusPage("Starting Code60…", "The local backend is starting.");
    const html = decodeURIComponent(page.slice(page.indexOf(",") + 1));
    expect(html).toContain("<header></header>");
    expect(html).toContain(`height:${TITLE_BAR_OVERLAY.height}px`);
    expect(html).toContain(`background:${TITLE_BAR_OVERLAY.color}`);
    expect(html).toContain("app-region:drag");
  });

  it("paints the window in the interface's background for the system color scheme", () => {
    expect(windowBackground(true)).toBe(TITLE_BAR_OVERLAY.color);
    expect(windowBackground(false)).toBe("#ffffff");
  });
});

describe("starting at login", () => {
  const directories: string[] = [];
  afterEach(async () => {
    for (const directory of directories.splice(0))
      await rm(directory, { recursive: true, force: true });
  });
  const linux = async () => {
    const home = await mkdtemp(join(tmpdir(), "code60-autostart-"));
    directories.push(home);
    const calls: boolean[] = [];
    const ports: AutostartPorts = {
      host: createFakeHost({ os: "linux" }),
      env: { HOME: home, XDG_CONFIG_HOME: join(home, "config") },
      command: ["/opt/Code60/code60", "--flag with space"],
      native: { get: () => false, set: (enabled) => calls.push(enabled) },
    };
    // The Linux host reads the environment by Linux rules, under which a Windows path names no
    // configuration home: on Windows the entry lands in the default, `.config` under the home.
    const configHome = process.platform === "win32" ? ".config" : "config";
    return { ports, calls, file: join(home, configHome, "autostart", "code60.desktop") };
  };

  it("writes and removes an XDG autostart entry on Linux, without the native API", async () => {
    const { ports, calls, file } = await linux();
    expect(await startsAtLogin(ports)).toBe(false);
    await setStartAtLogin(ports, true);
    expect(await startsAtLogin(ports)).toBe(true);
    const contents = await readFile(file, "utf8");
    expect(contents).toContain("[Desktop Entry]");
    expect(contents).toContain('Exec="/opt/Code60/code60" "--flag with space"');
    await setStartAtLogin(ports, false);
    expect(await startsAtLogin(ports)).toBe(false);
    await expect(readFile(file, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(calls).toEqual([]);
  });

  it("never removes or claims an autostart entry it did not write", async () => {
    const { ports, file } = await linux();
    await setStartAtLogin(ports, true);
    await writeFile(file, "[Desktop Entry]\nExec=/usr/bin/something-else\n");
    expect(await startsAtLogin(ports)).toBe(false);
    await setStartAtLogin(ports, false);
    expect(await readFile(file, "utf8")).toContain("something-else");
  });

  it.each([
    ["darwin", { HOME: "/Users/someone" }, "/Applications/Code60.app/Contents/MacOS/Code60"],
    [
      "win32",
      { USERPROFILE: "C:\\Users\\someone", APPDATA: "C:\\Users\\someone\\AppData\\Roaming" },
      "C:\\Users\\someone\\AppData\\Local\\Programs\\Code60\\Code60.exe",
    ],
  ] as const)(
    "uses the operating system's own login item where there is no file: %s",
    async (os, env, program) => {
      let enabled = false;
      const ports: AutostartPorts = {
        host: createFakeHost({ os }),
        env,
        command: [program],
        native: {
          get: () => enabled,
          set: (next) => {
            enabled = next;
          },
        },
      };
      expect(await startsAtLogin(ports)).toBe(false);
      await setStartAtLogin(ports, true);
      expect(await startsAtLogin(ports)).toBe(true);
      await setStartAtLogin(ports, false);
      expect(enabled).toBe(false);
    },
  );
});
