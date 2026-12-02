import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  session,
  shell,
  Tray,
  type WebContents,
} from "electron";
import { hostPlatform, requestBackendManagement, spawnOwnedProcess } from "../platform/index.js";
import { type AutostartPorts, setStartAtLogin, startsAtLogin } from "./autostart.js";
import { statusPage, TITLE_BAR_OVERLAY, type TrayAction, trayMenu } from "./menu.js";
import { navigationDecision, permissionGranted } from "./navigation.js";
import { BACKEND_PROTOCOL_VERSION } from "./protocol.js";
import { backendEnvironment, quitRequested, resolveBackendRuntime } from "./runtime.js";
import { type BackendState, BackendSupervisor } from "./supervisor.js";

// Electron glue only. Every decision lives in the modules imported above, which have unit tests;
// this file is exercised by the packaged smoke test (KB-ARCH-010, layer L2).

const env = process.env;
const windows = hostPlatform().os === "win32";
const runtime = resolveBackendRuntime({
  packaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  sourceRoot: join(dirname(fileURLToPath(import.meta.url)), "..", ".."),
  env,
  // Windows runs a program only by its full file name.
  nodeExecutable: windows ? "node.exe" : "node",
  // Windows picks the size it needs for the tray, the taskbar and the window from one icon file.
  iconFile: windows ? "icon.ico" : "icon.png",
});
const manage = (action: string, options?: { body?: unknown; timeoutMs?: number }) =>
  requestBackendManagement(env, BACKEND_PROTOCOL_VERSION, action, options);

let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;
let requirePairing: boolean | null = null;
let startAtLogin: boolean | null = null;

const supervisor = new BackendSupervisor(
  {
    spawn: () =>
      spawnOwnedProcess([runtime.node, runtime.entry], runtime.cwd, backendEnvironment(env)),
    runningBackend: async () => {
      const status = await manage("status");
      if (typeof status.pid !== "number") return null;
      return {
        pid: status.pid,
        parentPid: typeof status.parentPid === "number" ? status.parentPid : null,
      };
    },
    origin: async () => {
      const pairing = await manage("pair");
      if (typeof pairing.origin !== "string") throw new Error("The backend reported no address.");
      requirePairing = typeof pairing.requirePairing === "boolean" ? pairing.requirePairing : null;
      return pairing.origin;
    },
    shutdown: async () => {
      await manage("shutdown", { timeoutMs: 90_000 });
    },
    wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    now: () => Date.now(),
  },
  { onChange: (state) => present(state) },
);

const autostart: AutostartPorts = {
  host: hostPlatform(),
  env,
  command: [process.execPath, ...(app.isPackaged ? [] : [app.getAppPath()])],
  native: {
    get: () => app.getLoginItemSettings().openAtLogin,
    set: (openAtLogin) => app.setLoginItemSettings({ openAtLogin }),
  },
};

const appOrigin = () => (supervisor.state.kind === "ready" ? supervisor.state.origin : "");

/** Navigation, new windows and permissions are confined to the backend's own origin. */
function harden(contents: WebContents): void {
  const guard = (event: { preventDefault(): void }, url: string) => {
    const decision = navigationDecision(appOrigin(), url);
    if (decision === "app") return;
    event.preventDefault();
    if (decision === "external") void shell.openExternal(url);
  };
  contents.on("will-navigate", guard);
  contents.on("will-redirect", guard);
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (navigationDecision(appOrigin(), url) === "external") void shell.openExternal(url);
    return { action: "deny" };
  });
}

function showWindow(): void {
  if (!window || window.isDestroyed()) {
    window = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 900,
      minHeight: 600,
      show: false,
      title: "Code60",
      icon: runtime.icon,
      // The interface's header takes the title bar's place; see TITLE_BAR_OVERLAY.
      titleBarStyle: "hidden",
      titleBarOverlay: { ...TITLE_BAR_OVERLAY },
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
      },
    });
    // Closing the window keeps Code60 and its scheduled work running; Quit stops them.
    window.on("close", (event) => {
      if (quitting) return;
      event.preventDefault();
      window?.hide();
    });
    window.once("ready-to-show", () => window?.show());
    present(supervisor.state);
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** Shows the backend's interface, or a plain status page while there is none to show. */
function present(state: BackendState): void {
  refreshTray();
  if (!window || window.isDestroyed()) return;
  if (state.kind === "ready") void window.loadURL(state.origin);
  else if (state.kind === "starting")
    void window.loadURL(statusPage("Starting Code60…", "The local backend is starting."));
  else if (state.kind === "failed")
    void window.loadURL(
      statusPage(
        "Code60 could not start",
        `${state.reason} Choose Try again from the Code60 menu.`,
      ),
    );
}

async function act(action: TrayAction): Promise<void> {
  if (action === "open") showWindow();
  else if (action === "quit") app.quit();
  else if (action === "restart-backend") await supervisor.retry().catch(() => {});
  else if (action === "start-at-login") {
    await setStartAtLogin(autostart, !startAtLogin);
    startAtLogin = await startsAtLogin(autostart).catch(() => null);
  } else if (action === "require-pairing") {
    const next = !requirePairing;
    // Changing the pairing policy is a local management action that needs consent (SEC-1.2.8).
    const answer = await dialog.showMessageBox({
      type: "question",
      buttons: [next ? "Require a code" : "Stop requiring a code", "Cancel"],
      cancelId: 1,
      message: next ? "Require a pairing code?" : "Stop requiring a pairing code?",
      detail: "Connected browsers reconnect. Approved work keeps running.",
    });
    if (answer.response !== 0) return;
    const result = await manage("pairing", { body: { requirePairing: next } });
    requirePairing = result.requirePairing === true;
    window?.reload();
  } else if (action === "show-pairing-code") {
    const pairing = await manage("pair");
    // The code is shown to the person at this computer only; it is never logged or put in a URL.
    await dialog.showMessageBox({
      type: "info",
      message: "Pairing code",
      detail:
        typeof pairing.code === "string"
          ? `${pairing.code}\n\nValid for 60 seconds, for one use.`
          : "Pairing codes are not required right now.",
    });
  }
  refreshTray();
}

function menuTemplate(): MenuItemConstructorOptions[] {
  return trayMenu({ backend: supervisor.state, startAtLogin, requirePairing }).map((item) => {
    if (item.kind === "separator") return { type: "separator" };
    if (item.kind === "label") return { label: item.label, enabled: false };
    return {
      label: item.label,
      enabled: item.enabled,
      ...(item.kind === "toggle" ? { type: "checkbox" as const, checked: item.checked } : {}),
      click: () => void act(item.id).catch(() => refreshTray()),
    };
  });
}

function refreshTray(): void {
  const menu = Menu.buildFromTemplate(menuTemplate());
  tray?.setContextMenu(menu);
  // Without a tray (stock GNOME), the same actions stay reachable from the application menu.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: "Code60", submenu: menuTemplate() },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]),
  );
}

// A launch that finds Code60 running hands over its command line and ends. `--quit` asks the
// running one to quit; with nothing running there is nothing to stop.
if (!app.requestSingleInstanceLock() || quitRequested(process.argv)) app.quit();
else {
  app.on("second-instance", (_event, argv) => (quitRequested(argv) ? app.quit() : showWindow()));
  app.on("activate", showWindow);
  // The tray keeps Code60 alive with no window, so closing every window must not quit it.
  app.on("window-all-closed", () => {});
  app.on("web-contents-created", (_event, contents) => harden(contents));
  app.on("before-quit", (event) => {
    if (supervisor.state.kind === "stopped") return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void supervisor.stop().finally(() => app.exit(0));
  });
  hostPlatform().onTerminationRequest(() => app.quit());

  void app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
      callback(permissionGranted(appOrigin(), contents.getURL(), permission)),
    );
    session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
      permissionGranted(appOrigin(), origin, permission),
    );
    try {
      const icon = nativeImage.createFromPath(runtime.icon);
      const image = windows ? icon : icon.resize({ width: 18, height: 18 });
      tray = new Tray(image);
      tray.setToolTip("Code60");
      tray.on("click", showWindow);
    } catch {
      tray = undefined;
    }
    startAtLogin = await startsAtLogin(autostart).catch(() => null);
    showWindow();
    await supervisor.start().catch(() => {});
  });
}
