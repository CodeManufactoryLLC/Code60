import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  nativeImage,
  nativeTheme,
  session,
  shell,
  Tray,
  type WebContents,
} from "electron";
import electronUpdater from "electron-updater";
import {
  code60Paths,
  devTelemetry,
  hostPlatform,
  requestBackendManagement,
  spawnOwnedProcess,
  startDevTelemetry,
} from "../platform/index.js";
import { alertAddress, nextAttention, pollAttention, readAttention } from "./attention.js";
import { type AutostartPorts, setStartAtLogin, startsAtLogin } from "./autostart.js";
import { drainBackendOutput } from "./backend-output.js";
import { HeldNotifications } from "./held-notifications.js";
import {
  statusPage,
  TITLE_BAR_OVERLAY,
  type TrayAction,
  trayMenu,
  windowBackground,
} from "./menu.js";
import { navigationDecision, permissionGranted } from "./navigation.js";
import { readShellPreferences, writeShellPreferences } from "./preferences.js";
import { BACKEND_PROTOCOL_VERSION } from "./protocol.js";
import { backendEnvironment, quitRequested, resolveBackendRuntime } from "./runtime.js";
import { type BackendState, BackendSupervisor } from "./supervisor.js";
import {
  AutomaticUpdateChecks,
  feedFile,
  manifestName,
  parseUpdatePolicy,
  prerelease,
  type UpdateConsent,
  Updater,
  updateMenuLabel,
  updateRequested,
  updateSupport,
} from "./updater.js";

// Electron glue only. Every decision lives in the modules imported above, which have unit tests;
// this file is exercised by the packaged smoke test (layer L2).

const env = process.env;
// Contributor dev telemetry: a no-op unless CODE60_DEV_TELEMETRY=1.
startDevTelemetry({
  env,
  directory: code60Paths(env).devTelemetry,
  proc: "shell",
  probes: true,
});
const windows = hostPlatform().os === "win32";
const macOS = hostPlatform().os === "darwin";
const runtime = resolveBackendRuntime({
  packaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  sourceRoot: join(dirname(fileURLToPath(import.meta.url)), "..", ".."),
  env,
  // Windows runs a program only by its full file name.
  nodeExecutable: windows ? "node.exe" : "node",
  // Windows picks the size it needs for the tray, the taskbar and the window from one icon file.
  iconFile: windows ? "icon.ico" : "icon.png",
  // A template image: the "Template" suffix makes macOS recolor it for light and dark menu bars,
  // and Electron loads trayTemplate@2x.png beside it on Retina displays.
  ...(macOS ? { trayIconFile: "trayTemplate.png" } : {}),
});
/** Always drains the backend's output pipes; dev telemetry also keeps stderr for the contributor's agent. */
async function readBackendOutput(starting: ReturnType<typeof spawnOwnedProcess>) {
  const child = await starting;
  drainBackendOutput(
    child,
    devTelemetry().enabled
      ? (line) => devTelemetry().event("backend.stderr", { pid: child.pid, line })
      : undefined,
  );
  return child;
}
const manage = (action: string, options?: { body?: unknown; timeoutMs?: number }) =>
  requestBackendManagement(env, BACKEND_PROTOCOL_VERSION, action, options);

let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;
let installOnQuit = false;
let requirePairing: boolean | null = null;
let startAtLogin: boolean | null = null;
/** The user's opt-in to automatic update checks, read from the shell's own preferences. */
let checkForUpdates = false;
// The attention summary is held in memory only and never logged.
let attentionSeen: Set<string> | null = null;
let needsYou = 0;
/** Shown notifications kept for their click; capped because `close` may never arrive. */
const notifications = new HeldNotifications<Notification>(32);

const supervisor = new BackendSupervisor(
  {
    spawn: () =>
      readBackendOutput(
        spawnOwnedProcess([runtime.node, runtime.entry], runtime.cwd, backendEnvironment(env)),
      ),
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

// Updates. The policy is read from inside the application archive, never from a
// setting, the environment or the command line; the decisions are in updater.ts.
const { autoUpdater } = electronUpdater;
const updatePolicy = (() => {
  try {
    return parseUpdatePolicy(readFileSync(join(app.getAppPath(), "update-policy.json"), "utf8"));
  } catch {
    return null;
  }
})();
const UPDATE_REQUEST_MS = 30_000;
const UPDATE_METADATA_BYTES = 65_536;
/** Reads one small release file; anything larger or slower is refused. */
async function feedText(name: string): Promise<Uint8Array> {
  if (!updatePolicy) throw new Error("No update source.");
  const response = await fetch(feedFile(updatePolicy.feed, name), {
    signal: AbortSignal.timeout(UPDATE_REQUEST_MS),
  });
  if (!response.ok) throw new Error("The update source did not answer.");
  const body = new Uint8Array(await response.arrayBuffer());
  if (body.byteLength > UPDATE_METADATA_BYTES) throw new Error("Release metadata is too large.");
  return body;
}
let updater: Updater | undefined;
let updaterReady: Promise<Updater> | undefined;
/** Builds the Updater once. It reads only this program's own signature; it fetches nothing. */
function loadUpdater(): Promise<Updater> {
  // On Windows it first asks who signed this program, which takes a moment.
  updaterReady ??= createUpdater().then(
    (created) => {
      updater = created;
      refreshTray();
      return created;
    },
    (error: unknown) => {
      // Never silent: a request that cannot even be set up says so, and the next one tries again.
      console.warn(`Update error: ${error instanceof Error ? error.message : "unknown"}`);
      updaterReady = undefined;
      throw error;
    },
  );
  return updaterReady;
}
/** The one way an update starts. `consent` says whether the user is still to be asked. */
async function requestUpdate(consent: UpdateConsent): Promise<void> {
  updater = await loadUpdater();
  if (updater.state.kind === "unsupported") {
    // A build that cannot verify an update never checks on its own.
    if (consent === "background") return;
    // A request from the command line shows no dialog, so a build that cannot update says why here.
    console.info(`Update: unsupported. ${updater.state.reason}`);
    // Asked afresh next time: a signature check that failed once must not settle it for good.
    updaterReady = undefined;
  }
  await updater.request(consent);
}
/** The opt-in automatic check: reads release metadata only, at most once a day. */
const automaticChecks = new AutomaticUpdateChecks({ check: () => requestUpdate("background") });
const updateSupported = () => updater !== undefined && updater.state.kind !== "unsupported";
/** The shell's own preferences live in Electron's per-user data folder, never in Code60's state. */
const preferencesDirectory = () => join(app.getPath("userData"), "preferences");
/** Tells the person an automatic check found a newer release; a click opens the confirmed flow. */
function announceUpdate(version: string): void {
  if (!Notification.isSupported()) return;
  const shown = new Notification({
    title: `Code60 ${version} is available`,
    body: "Click to download it, or choose it later from the Code60 menu.",
  });
  const forget = notifications.hold(shown);
  shown.on("click", () => {
    forget();
    requestUpdate("ask").catch(() => refreshTray());
  });
  shown.on("close", forget);
  shown.on("failed", forget);
  shown.show();
}
const createUpdater = async () =>
  new Updater({
    support: updateSupport({
      packaged: app.isPackaged,
      os: hostPlatform().os,
      appImage: Boolean(env.APPIMAGE),
      // An update must be signed by whoever signed this program.
      publisher: app.isPackaged
        ? await hostPlatform()
            .codePublisher(process.execPath)
            .catch(() => null)
        : null,
      policy: updatePolicy,
    }),
    policy: updatePolicy,
    currentVersion: app.getVersion(),
    onChange: (state) => {
      // One line per step, for a request made from the command line, which shows no dialog.
      console.info(`Update: ${state.kind}${"reason" in state ? `. ${state.reason}` : ""}`);
      refreshTray();
    },
    ports: {
      check: async () => {
        const result = await autoUpdater.checkForUpdates();
        if (!result?.isUpdateAvailable) return null;
        return {
          version: result.updateInfo.version,
          files: result.updateInfo.files.map((file) => ({
            name: basename(new URL(file.url, "https://feed.invalid/").pathname),
            sha512: file.sha512,
          })),
        };
      },
      manifest: async () => {
        const host = hostPlatform();
        const name = manifestName(host.os, host.arch);
        const [body, signature] = await Promise.all([feedText(name), feedText(`${name}.sig`)]);
        return { body, signature: Buffer.from(signature).toString("utf8") };
      },
      download: () => autoUpdater.downloadUpdate(),
      publisher: (file) => hostPlatform().codePublisher(file),
      discard: async (files) => {
        await Promise.all(files.map((file) => rm(file, { force: true })));
      },
      // Quit first, so the backend stops the way it always does; the package is applied after.
      install: () => {
        installOnQuit = true;
        app.quit();
      },
      confirm: async (step, version) => {
        const answer = await dialog.showMessageBox({
          type: "question",
          buttons: [step === "download" ? "Download" : "Restart and install", "Not now"],
          cancelId: 1,
          message:
            step === "download"
              ? `Download Code60 ${version}?`
              : `Restart Code60 to install version ${version}?`,
          detail:
            step === "download"
              ? "The update is verified before it can be installed."
              : "Running agents are stopped, as when you quit Code60.",
        });
        return answer.response === 0;
      },
      tell: async (message, detail) => {
        await dialog.showMessageBox({ type: "info", message, detail });
      },
      announce: announceUpdate,
    },
  });
if (updatePolicy) {
  // Nothing is fetched or installed unless the Updater asks for it.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  // A prerelease build follows prereleases; a release build never does.
  autoUpdater.allowPrerelease = prerelease(app.getVersion());
  autoUpdater.disableWebInstaller = true;
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.logger = null;
  autoUpdater.setFeedURL(updatePolicy.feed);
  // The Updater reports failures to the person; this only keeps them from being thrown.
  autoUpdater.on("error", (error) => {
    console.warn(`Update error: ${error.message.split("\n", 1)[0]}`);
  });
}

/** Applies the downloaded package once the backend has stopped, then lets the new version start. */
function installUpdate(): void {
  // The new version starts before this process is gone, so it must be able to take the lock.
  app.releaseSingleInstanceLock();
  autoUpdater.quitAndInstall(true, true);
  // If the package could not be applied there is nothing left to wait for.
  setTimeout(() => app.exit(1), UPDATE_REQUEST_MS).unref();
}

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
      backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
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
    const created = window;
    const repaint = () =>
      created.setBackgroundColor(windowBackground(nativeTheme.shouldUseDarkColors));
    nativeTheme.on("updated", repaint);
    created.once("closed", () => nativeTheme.off("updated", repaint));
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

/** Opens the window on one alert; the interface follows the `#alert=` link to its target. */
function openAlert(id: string): void {
  showWindow();
  const state = supervisor.state;
  if (state.kind !== "ready" || !window || window.isDestroyed()) return;
  // A jump within the page resolves as ERR_FAILED in Electron although it succeeds.
  window.loadURL(alertAddress(window.webContents.getURL(), state.origin, id)).catch(() => {});
}

/** Reads what needs the user and updates the badge, the tray and system notifications. */
async function refreshAttention(): Promise<void> {
  if (supervisor.state.kind !== "ready") return;
  const attention = readAttention(await manage("attention"));
  if (!attention) return;
  const inFront = Boolean(
    window && !window.isDestroyed() && window.isVisible() && window.isFocused(),
  );
  const view = nextAttention(attentionSeen, attention, inFront);
  attentionSeen = view.seen;
  app.setBadgeCount(view.badge);
  tray?.setToolTip(view.tooltip);
  if (view.badge !== needsYou) {
    needsYou = view.badge;
    refreshTray();
  }
  const notice = view.notification;
  if (!notice || !Notification.isSupported()) return;
  // Held until clicked, closed or failed (or pushed out by newer ones), so the click still
  // arrives after garbage collection.
  const shown = new Notification({
    title: notice.title,
    ...(notice.body ? { body: notice.body } : {}),
  });
  const forget = notifications.hold(shown);
  shown.on("click", () => {
    forget();
    openAlert(notice.id);
  });
  shown.on("close", forget);
  shown.on("failed", forget);
  shown.show();
}

async function act(action: TrayAction): Promise<void> {
  if (action === "open") showWindow();
  else if (action === "quit") app.quit();
  else if (action === "update") await requestUpdate("ask");
  else if (action === "check-for-updates-automatically") {
    // Only the person's choice in this menu changes it, and only where an update can be verified.
    if (!updateSupported()) return;
    const next = !checkForUpdates;
    await writeShellPreferences(preferencesDirectory(), { checkForUpdates: next });
    checkForUpdates = next;
    automaticChecks.set(next);
  } else if (action === "restart-backend") await supervisor.retry().catch(() => {});
  else if (action === "start-at-login") {
    await setStartAtLogin(autostart, !startAtLogin);
    startAtLogin = await startsAtLogin(autostart).catch(() => null);
  } else if (action === "require-pairing") {
    const next = !requirePairing;
    // Changing the pairing policy is a local management action that needs consent.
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
  return trayMenu({
    backend: supervisor.state,
    startAtLogin,
    requirePairing,
    update: updateMenuLabel(updater?.state ?? { kind: "idle" }),
    checkForUpdates: { on: checkForUpdates, supported: updateSupported() },
    needsYou,
  }).map((item) => {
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
// running one to quit; with nothing running there is nothing to stop. `--update` asks it to
// update itself, and is the user's consent to do so.
const handOver = (argv: readonly string[]) => {
  if (quitRequested(argv)) app.quit();
  else if (updateRequested(argv)) requestUpdate("given").catch(() => {});
  else showWindow();
};
if (!app.requestSingleInstanceLock() || quitRequested(process.argv)) app.quit();
else {
  app.on("second-instance", (_event, argv) => handOver(argv));
  app.on("activate", showWindow);
  // The tray keeps Code60 alive with no window, so closing every window must not quit it.
  app.on("window-all-closed", () => {});
  app.on("web-contents-created", (_event, contents) => harden(contents));
  app.on("before-quit", (event) => {
    if (supervisor.state.kind === "stopped") return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void supervisor.stop().finally(() => (installOnQuit ? installUpdate() : app.exit(0)));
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
      const icon = nativeImage.createFromPath(runtime.trayIcon);
      // The macOS template is already drawn at menu bar size; Linux scales the application icon.
      const image = windows || macOS ? icon : icon.resize({ width: 18, height: 18 });
      tray = new Tray(image);
      tray.setToolTip("Code60");
      tray.on("click", showWindow);
    } catch {
      tray = undefined;
    }
    startAtLogin = await startsAtLogin(autostart).catch(() => null);
    checkForUpdates = (await readShellPreferences(preferencesDirectory())).checkForUpdates;
    // Knowing whether this build can verify an update needs no request; checks wait for opt-in.
    void loadUpdater()
      .then((loaded) => automaticChecks.set(checkForUpdates && loaded.state.kind !== "unsupported"))
      .catch(() => {});
    showWindow();
    // A backend without the attention action, or one that is restarting, just shows nothing.
    pollAttention(refreshAttention);
    await supervisor.start().catch(() => {});
    if (updateRequested(process.argv)) requestUpdate("given").catch(() => {});
  });
}
