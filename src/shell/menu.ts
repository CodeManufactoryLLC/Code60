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
  | "quit";

export interface TrayModel {
  backend: BackendState;
  /** Whether Code60 starts when the user logs in; null when the system cannot say. */
  startAtLogin: boolean | null;
  /** The backend's pairing policy; null until it has been read. */
  requirePairing: boolean | null;
  /** The update entry: its label for the current update state, and whether it can be chosen. */
  update?: { label: string; enabled: boolean };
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

/** A self-contained page shown in the window while there is no backend to load. */
export function statusPage(title: string, detail: string): string {
  const html = `<!doctype html><meta charset="utf-8"><title>Code60</title><style>html{font:15px system-ui,sans-serif;color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;padding:2rem}h1{font-size:1.25rem;font-weight:600}p{opacity:.75;max-width:32rem}</style><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
