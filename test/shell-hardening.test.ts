import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The Electron entry point cannot be loaded by the unit runner, so its security-relevant settings
// are pinned from its source here and exercised for real by scripts/test-shell.mjs and the
// packaged smoke test (SEC-1.6.1 to SEC-1.6.4, SEC-1.6.9).
const main = readFileSync(new URL("../src/shell/main.ts", import.meta.url), "utf8");

describe("desktop shell entry point", () => {
  it("creates a sandboxed, isolated window with no Node.js access and no preload", () => {
    for (const setting of [
      "sandbox: true",
      "contextIsolation: true",
      "nodeIntegration: false",
      "webSecurity: true",
      "allowRunningInsecureContent: false",
      "webviewTag: false",
    ])
      expect(main, setting).toContain(setting);
    expect(main).not.toMatch(/\bpreload\s*:/);
    expect(main).not.toContain("ipcMain");
    expect(main).not.toContain("nodeIntegrationInWorker");
  });

  it("routes every navigation, redirect, new window and permission through the policy", () => {
    for (const hook of [
      '"will-navigate"',
      '"will-redirect"',
      '"will-attach-webview"',
      "setWindowOpenHandler",
      "setPermissionRequestHandler",
      "setPermissionCheckHandler",
      '"web-contents-created"',
    ])
      expect(main, hook).toContain(hook);
    expect(main).toContain('return { action: "deny" }');
    // openExternal is reachable only behind the navigation decision.
    for (const match of main.matchAll(/shell\.openExternal\(/g)) {
      const before = main.slice(Math.max(0, (match.index ?? 0) - 160), match.index);
      expect(before).toContain('"external"');
    }
  });

  it("runs the backend through the supervisor on the resolved runtime, never on Electron", () => {
    expect(main).toContain("spawnOwnedProcess([runtime.node, runtime.entry]");
    expect(main).toContain("backendEnvironment(env)");
    expect(main).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(main).not.toMatch(/\bfork\(|utilityProcess/);
  });

  it("keeps running when the window closes and stops the backend before exiting on Quit", () => {
    expect(main).toContain('app.on("window-all-closed", () => {})');
    expect(main).toContain("void supervisor.stop().finally(() => app.exit(0))");
    expect(main).toContain("requestSingleInstanceLock");
    // A second launch with --quit stops the running Code60 the same way as its Quit action.
    expect(main).toContain("quitRequested(argv) ? app.quit() : showWindow()");
  });
});
