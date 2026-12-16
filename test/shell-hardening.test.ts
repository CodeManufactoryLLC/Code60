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
    expect(main).toContain(
      "void supervisor.stop().finally(() => (installOnQuit ? installUpdate() : app.exit(0)))",
    );
    expect(main).toContain("requestSingleInstanceLock");
    // A second launch with --quit stops the running Code60 the same way as its Quit action.
    expect(main).toContain("if (quitRequested(argv)) app.quit();");
  });

  it("downloads and installs only on request, from the source built into the package (SEC-4.4.2, SEC-4.4.4)", () => {
    for (const setting of [
      "autoUpdater.autoDownload = false",
      "autoUpdater.autoInstallOnAppQuit = false",
      "autoUpdater.allowDowngrade = false",
      "autoUpdater.allowPrerelease = prerelease(app.getVersion())",
      "autoUpdater.logger = null",
      "autoUpdater.setFeedURL(updatePolicy.feed)",
    ])
      expect(main).toContain(setting);
    // The policy comes from inside the application archive and from nowhere else.
    expect(main).toContain('join(app.getAppPath(), "update-policy.json")');
    expect(main).not.toMatch(/env\.[A-Z_]*(?:UPDATE|FEED)/);
    // One check and one download, both behind the Updater's ports; nothing timed in this file.
    expect(main.match(/autoUpdater\.checkForUpdates\(/g)).toHaveLength(1);
    expect(main.match(/autoUpdater\.downloadUpdate\(/g)).toHaveLength(1);
    expect(main.match(/autoUpdater\.quitAndInstall\(/g)).toHaveLength(1);
    expect(main).not.toMatch(/checkForUpdatesAndNotify|setInterval/);
    // Every update starts in requestUpdate: the menu entry and an announcement's click, which
    // confirm each step, and the switch on either launch.
    expect(main.match(/updater\.request\(/g)).toHaveLength(1);
    expect(main.match(/requestUpdate\("(?:ask|given)"\)/g)).toHaveLength(4);
    // The opt-in automatic check is the only background request, and it never downloads.
    expect(main.match(/requestUpdate\("background"\)/g)).toHaveLength(1);
    expect(main).toContain(
      'const automaticChecks = new AutomaticUpdateChecks({ check: () => requestUpdate("background") });',
    );
    // It runs only on the user's saved choice in a build that can verify an update (SEC-4.4.6).
    expect(main.match(/automaticChecks\.set\(/g)).toHaveLength(2);
    expect(main).toContain('if (consent === "background") return;');
    expect(main).toContain("if (!updateSupported()) return;");
    // The choice is read from and written to the shell's own preferences, nowhere else.
    expect(main).not.toMatch(/env\.[A-Z_]*(?:CHECK|AUTOMATIC)/);
    // Windows: the update must be signed by whoever signed the running program (SEC-4.4.5).
    expect(main).toContain(".codePublisher(process.execPath)");
    expect(main).toContain("publisher: (file) => hostPlatform().codePublisher(file)");
    expect(main).toContain('else if (action === "update") await requestUpdate("ask")');
    expect(main).toContain('else if (updateRequested(argv)) requestUpdate("given").catch');
  });
});
