import type { BackendState } from "./supervisor.js";

/** One entry of the tray menu, independent of any windowing toolkit. */
export type TrayItem =
  | { kind: "separator" }
  | { kind: "label"; label: string }
  | { kind: "action"; id: TrayAction; label: string; enabled: boolean }
  | { kind: "toggle"; id: TrayAction; label: string; enabled: boolean; checked: boolean };

export type TrayAction =
  | "open"
  | "restart-backend"
  | "start-at-login"
  | "require-pairing"
  | "show-pairing-code"
  | "update"
  | "check-for-updates-automatically"
  | "quit";

export interface TrayModel {
  backend: BackendState;
  /** Whether Code60 starts when the user logs in; null when the system cannot say. */
  startAtLogin: boolean | null;
  /** The backend's pairing policy; null until it has been read. */
  requirePairing: boolean | null;
  /** The update entry: its label for the current update state, and whether it can be chosen. */
  update?: { label: string; enabled: boolean };
  /**
   * The opt-in automatic update check (SEC-4.4.4): whether it is on, and whether this build can
   * verify an update at all (SEC-4.4.6). A build that cannot shows it off and disabled.
   */
  checkForUpdates?: { on: boolean; supported: boolean };
  /** How many alerts wait for the user (SEC-1.6.11); absent or 0 shows nothing. */
  needsYou?: number;
}

const STATUS: Record<BackendState["kind"], string> = {
  starting: "Code60 is starting…",
  ready: "Code60 is running",
  failed: "Code60 could not start",
  stopping: "Code60 is stopping…",
  stopped: "Code60 is stopped",
};

/** The tray menu for the current state. Closing the window never appears here: it only hides it. */
export function trayMenu(model: TrayModel): TrayItem[] {
  const ready = model.backend.kind === "ready";
  return [
    { kind: "label", label: STATUS[model.backend.kind] },
    ...(ready && model.needsYou
      ? [
          {
            kind: "action",
            id: "open",
            label: `${model.needsYou} ${model.needsYou === 1 ? "item needs" : "items need"} you`,
            enabled: true,
          } as const,
        ]
      : []),
    { kind: "action", id: "open", label: "Open Code60", enabled: true },
    ...(model.backend.kind === "failed"
      ? [{ kind: "action", id: "restart-backend", label: "Try again", enabled: true } as const]
      : []),
    { kind: "separator" },
    {
      kind: "toggle",
      id: "start-at-login",
      label: "Start at login",
      enabled: model.startAtLogin !== null,
      checked: model.startAtLogin === true,
    },
    {
      kind: "toggle",
      id: "require-pairing",
      label: "Require a pairing code",
      enabled: ready && model.requirePairing !== null,
      checked: model.requirePairing === true,
    },
    {
      kind: "action",
      id: "show-pairing-code",
      label: "Show pairing code…",
      enabled: ready && model.requirePairing === true,
    },
    { kind: "separator" },
    ...(model.update ? [{ kind: "action", id: "update", ...model.update } as const] : []),
    ...(model.checkForUpdates
      ? [
          {
            kind: "toggle",
            id: "check-for-updates-automatically",
            label: "Check for updates automatically",
            enabled: model.checkForUpdates.supported,
            checked: model.checkForUpdates.supported && model.checkForUpdates.on,
          } as const,
        ]
      : []),
    {
      kind: "action",
      id: "quit",
      label: "Quit Code60",
      enabled: model.backend.kind !== "stopping",
    },
  ];
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/**
 * The window has no system title bar or menu bar: the system draws only its window controls, over
 * the top edge of the page, in the colors of the interface's header (Carbon g100, 3rem tall). The
 * header itself drags the window. The menu's actions stay on the tray and their keyboard shortcuts.
 */
export const TITLE_BAR_OVERLAY = Object.freeze({
  color: "#161616",
  symbolColor: "#f4f4f4",
  height: 48,
});

/**
 * What the window paints wherever the page has not drawn yet, such as the strip a resize has just
 * uncovered: the interface's own background (Carbon g100 or white), so that strip does not flash.
 */
export const windowBackground = (dark: boolean): string => (dark ? "#161616" : "#ffffff");

/**
 * A self-contained page shown in the window while there is no backend to load. Its top strip
 * stands in for the header, so the window can still be moved.
 */
export function statusPage(title: string, detail: string): string {
  const bar = `header{position:fixed;inset:0 0 auto;height:${TITLE_BAR_OVERLAY.height}px;background:${TITLE_BAR_OVERLAY.color};-webkit-app-region:drag;app-region:drag}`;
  const html = `<!doctype html><meta charset="utf-8"><title>Code60</title><style>html{font:15px system-ui,sans-serif;color-scheme:light dark}body{margin:0;box-sizing:border-box;min-height:100vh;display:grid;place-content:center;text-align:center;padding:2rem}h1{font-size:1.25rem;font-weight:600}p{opacity:.75;max-width:32rem}${bar}</style><header></header><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
