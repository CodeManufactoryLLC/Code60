import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import { useLayoutEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  abbreviateTerminalPath,
  type KeyPress,
  type TerminalEvent,
  type TerminalTarget,
} from "../bridge/index.js";
import { errorMessage } from "./error-message.js";
import { Icon } from "./icons.js";
import { isAppShortcut, shortcutPlatform, useKeymap } from "./keymap.js";
import { observeAppearance } from "./table-appearance.js";

function readTerminalTheme(element?: Element | null): ITheme {
  const root = document.documentElement;
  const style = getComputedStyle(element ?? root);
  const dark = root.dataset.colorScheme === "dark";
  const bg =
    style.getPropertyValue("--code60-sidebar-surface").trim() ||
    style.getPropertyValue("--cds-layer-01").trim() ||
    style.getPropertyValue("--chat-neutral").trim() ||
    (dark ? "#212121" : "#f7f7f7");
  const fg =
    style.getPropertyValue("--cds-text-primary").trim() ||
    style.getPropertyValue("--text").trim() ||
    (dark ? "#d0d0d0" : "#393939");
  const accent =
    style.getPropertyValue("--cds-interactive").trim() ||
    style.getPropertyValue("--accent").trim() ||
    (dark ? "#4589ff" : "#0f62fe");
  const selection =
    style.getPropertyValue("--cds-layer-selected-01").trim() ||
    style.getPropertyValue("--hover-bg").trim() ||
    (dark ? "#393939" : "#e0e0e0");
  if (dark) {
    return {
      background: bg,
      foreground: fg,
      cursor: accent,
      cursorAccent: bg,
      selectionBackground: selection,
      black: "#262626",
      red: "#fa4d56",
      green: "#42be65",
      yellow: "#f1c21b",
      blue: "#78a9ff",
      magenta: "#d4bbff",
      cyan: "#3ddbd9",
      // Off-white: pure white on the dark terminal is past the 15:1 ceiling.
      white: "#d0d0d0",
      brightBlack: "#8d8d8d",
      brightRed: "#ff8389",
      brightGreen: "#6fdc8c",
      brightYellow: "#fdd13a",
      brightBlue: "#a6c8ff",
      brightMagenta: "#e8daff",
      brightCyan: "#82cfff",
      brightWhite: "#e0e0e0",
    };
  }
  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: selection,
    black: "#161616",
    red: "#da1e28",
    green: "#198038",
    yellow: "#8e6a00",
    blue: "#0f62fe",
    magenta: "#8a3ffc",
    cyan: "#007d79",
    white: "#525252",
    brightBlack: "#6f6f6f",
    brightRed: "#a2191f",
    brightGreen: "#0e6027",
    brightYellow: "#684e00",
    brightBlue: "#0043ce",
    brightMagenta: "#6929c4",
    brightCyan: "#005d5d",
    brightWhite: "#000000",
  };
}

function readMonoFont(): string {
  return (
    getComputedStyle(document.documentElement).getPropertyValue("--mono").trim() ||
    "ui-monospace, SFMono-Regular, Menlo, monospace"
  );
}

type TerminalPhase =
  | { state: "connecting" }
  | { state: "running"; cwd: string; displayCwd: string; shell: string }
  | {
      state: "exited";
      cwd: string;
      displayCwd: string;
      shell: string;
      code: number | null;
      signal: string | null;
    }
  | { state: "error"; message: string };

/**
 * Custom xterm.js key handler: lets Code60 app shortcuts bubble, handles copy/paste
 * without double-pasting on macOS (where Cmd+V triggers the browser's native paste event).
 */
/** How long the terminal's size must hold still before the shell is told about it. */
const PTY_RESIZE_DELAY_MS = 100;

/**
 * Passes on only the last value of a burst, once `delayMs` pass without another. Dragging a window
 * edge changes the terminal's size on most frames; the shell redraws its prompt on every size it
 * is told about, so it hears only the size the drag settles on.
 */
export function createTrailing<Value>(
  run: (value: Value) => void,
  delayMs: number,
  timers: {
    set(callback: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  } = {
    set: (callback, ms) => setTimeout(callback, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
) {
  let handle: unknown;
  return {
    push(value: Value) {
      if (handle !== undefined) timers.clear(handle);
      handle = timers.set(() => {
        handle = undefined;
        run(value);
      }, delayMs);
    },
    cancel() {
      if (handle !== undefined) timers.clear(handle);
      handle = undefined;
    },
  };
}

export function handleTerminalKeyEvent(
  event: Pick<
    KeyboardEvent,
    "type" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key" | "preventDefault"
  > &
    Partial<Pick<KeyboardEvent, "code">>,
  options: {
    mac: boolean;
    /** Whether the keymap binds this key to an app command that works in the terminal. */
    isAppShortcut?(event: KeyPress): boolean;
    hasSelection(): boolean;
    getSelection(): string;
    paste(text: string): void;
    clipboard?: Pick<Clipboard, "readText" | "writeText"> | undefined;
    isDisposed(): boolean;
  },
): boolean {
  if (event.type !== "keydown") return true;
  const { mac, clipboard } = options;
  // Let Code60 app shortcuts bubble out of the terminal.
  if (options.isAppShortcut?.({ ...event, code: event.code ?? "" })) return false;
  const isCopy = mac
    ? event.metaKey && !event.ctrlKey && event.key.toLowerCase() === "c"
    : event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "c";
  if (isCopy && options.hasSelection()) {
    const text = options.getSelection();
    if (text && clipboard?.writeText) {
      event.preventDefault();
      void clipboard.writeText(text).catch(() => {});
    }
    return false;
  }
  if (mac && event.metaKey && !event.ctrlKey && event.key.toLowerCase() === "v") {
    // Returning false without preventDefault lets the browser fire one native paste event,
    // which xterm.js handles directly via its built-in paste listener (avoiding double paste).
    return false;
  }
  const isLinuxPaste = !mac && event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "v";
  if (isLinuxPaste && clipboard?.readText) {
    event.preventDefault();
    void clipboard
      .readText()
      .then((text) => {
        if (!options.isDisposed() && text) options.paste(text);
      })
      .catch(() => {});
    return false;
  }
  return true;
}

export type TerminalOutputAction =
  { kind: "write"; data: string } | { kind: "exit"; code: number | null; signal: string | null };

/**
 * Routes terminal events to one panel. Output and exit that arrive before `openTerminal`
 * resolves are held only while that open is pending; after exit or a failed open nothing is
 * buffered.
 */
export function createTerminalOutputRouter() {
  let active: string | null = null;
  let pending = false;
  let buffered: TerminalEvent[] = [];
  const handle = (event: TerminalEvent): TerminalOutputAction | null => {
    if (!active) {
      if (pending) buffered.push(event);
      return null;
    }
    if (event.id !== active) return null;
    if (event.type === "data") return { kind: "write", data: event.data };
    active = null;
    return { kind: "exit", code: event.code, signal: event.signal };
  };
  return {
    activeId: () => active,
    bufferedCount: () => buffered.length,
    beginOpen() {
      active = null;
      pending = true;
      buffered = [];
    },
    /**
     * Marks the terminal open and returns what it sent while the open was pending, ending
     * with its exit if the shell already ended.
     */
    opened(id: string): TerminalOutputAction[] {
      const early = buffered.filter((event) => event.id === id);
      active = id;
      pending = false;
      buffered = [];
      return early.flatMap((event) => handle(event) ?? []);
    },
    failed() {
      pending = false;
      buffered = [];
    },
    close() {
      active = null;
      pending = false;
      buffered = [];
    },
    handle,
  };
}

/** Interactive xterm.js panel pinned to one opaque agent/project terminal target. */
export function TerminalPanel({
  api,
  target,
  label,
  visible,
}: {
  api: ApplicationClient;
  target: TerminalTarget;
  label: string;
  visible: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const lastSizeRef = useRef<{ cols: number; rows: number }>({ cols: 80, rows: 24 });
  const keymap = useKeymap();
  const keymapRef = useRef(keymap);
  keymapRef.current = keymap;
  const [generation, setGeneration] = useState(0);
  const [phase, setPhase] = useState<TerminalPhase>({ state: "connecting" });

  // Layout effects open and fit the terminal before the browser paints it at a stale size.
  // biome-ignore lint/correctness/useExhaustiveDependencies: target is pinned per tab; generation triggers explicit restarts.
  useLayoutEffect(() => {
    const container = hostRef.current;
    if (!container) return;
    if (
      !api.openTerminal ||
      !api.writeTerminal ||
      !api.resizeTerminal ||
      !api.closeTerminal ||
      !api.onTerminalEvent
    ) {
      setPhase({
        state: "error",
        message: "Could not open the terminal. Reload the page and try again.",
      });
      return;
    }

    let disposed = false;
    sessionIdRef.current = null;
    setPhase({ state: "connecting" });

    const terminal = new Terminal({
      cursorBlink: false,
      fontFamily: readMonoFont(),
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 5000,
      theme: readTerminalTheme(container),
      // Lifts any foreground a program picks (ANSI black on the dark surface) to 4.5:1.
      minimumContrastRatio: 4.5,
      allowProposedApi: false,
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(container);
    termRef.current = terminal;
    fitRef.current = fitAddon;

    const mac = shortcutPlatform() === "mac";
    terminal.attachCustomKeyEventHandler((event) =>
      handleTerminalKeyEvent(event, {
        mac,
        isAppShortcut: (press) => isAppShortcut(keymapRef.current, press),
        hasSelection: () => terminal.hasSelection(),
        getSelection: () => terminal.getSelection(),
        paste: (text) => terminal.paste(text),
        clipboard: typeof navigator !== "undefined" ? navigator.clipboard : undefined,
        isDisposed: () => disposed,
      }),
    );

    const measure = () => {
      try {
        fitAddon.fit();
      } catch {
        // Ignore fit when hidden / zero-sized.
      }
      const cols = Math.max(2, Math.min(500, terminal.cols || 80));
      const rows = Math.max(1, Math.min(200, terminal.rows || 24));
      return { cols, rows };
    };
    const initial = measure();
    lastSizeRef.current = initial;

    // Serialize writes in strict order so fast typing never overflows gateway concurrency limits.
    let pendingWrite = "";
    let writing = false;
    const flushWrites = () => {
      if (disposed || writing || !pendingWrite) return;
      const id = sessionIdRef.current;
      if (!id) {
        pendingWrite = "";
        return;
      }
      const chunk = pendingWrite.slice(0, 16 * 1024);
      pendingWrite = pendingWrite.slice(chunk.length);
      writing = true;
      void api
        .writeTerminal?.({ id, data: chunk })
        .catch(() => {})
        .finally(() => {
          writing = false;
          if (!disposed && pendingWrite) flushWrites();
        });
    };

    const dataDisposable = terminal.onData((data) => {
      if (disposed || !sessionIdRef.current || !data) return;
      pendingWrite += data;
      flushWrites();
    });

    const output = createTerminalOutputRouter();
    output.beginOpen();
    const apply = (action: TerminalOutputAction | null) => {
      if (!action) return;
      if (action.kind === "write") {
        terminal.write(action.data);
        return;
      }
      sessionIdRef.current = null;
      pendingWrite = "";
      setPhase((current) => ({
        state: "exited",
        cwd: current.state === "running" ? current.cwd : "",
        displayCwd: current.state === "running" ? current.displayCwd : "",
        shell: current.state === "running" ? current.shell : "",
        code: action.code,
        signal: action.signal,
      }));
    };
    const unsubscribeEvents = api.onTerminalEvent((event) => {
      if (!disposed) apply(output.handle(event));
    });

    const stopAppearance = observeAppearance(document.documentElement, () => {
      if (!disposed) {
        terminal.options.theme = readTerminalTheme(container);
        terminal.options.fontFamily = readMonoFont();
      }
    });

    void api
      .openTerminal({ target, cols: initial.cols, rows: initial.rows })
      .then((info) => {
        if (disposed) {
          void api.closeTerminal?.({ id: info.id }).catch(() => {});
          return;
        }
        sessionIdRef.current = info.id;
        const early = output.opened(info.id);
        setPhase({
          state: "running",
          cwd: info.cwd,
          displayCwd: info.displayCwd ?? abbreviateTerminalPath(info.cwd),
          shell: info.shell,
        });
        for (const action of early) apply(action);
        // A shell that exited while the open was pending has nothing left to resize.
        if (!sessionIdRef.current) return;
        const fitted = measure();
        if (fitted.cols !== initial.cols || fitted.rows !== initial.rows) {
          lastSizeRef.current = fitted;
          void api
            .resizeTerminal?.({ id: info.id, cols: fitted.cols, rows: fitted.rows })
            .catch(() => {});
        }
      })
      .catch((cause) => {
        output.failed();
        if (disposed) return;
        setPhase({
          state: "error",
          message: errorMessage(cause),
        });
      });

    const focusOnPointerDown = () => {
      if (!disposed) terminal.focus();
    };
    container.addEventListener("mousedown", focusOnPointerDown);

    return () => {
      disposed = true;
      pendingWrite = "";
      container.removeEventListener("mousedown", focusOnPointerDown);
      stopAppearance();
      unsubscribeEvents();
      output.close();
      dataDisposable.dispose();
      const id = sessionIdRef.current;
      sessionIdRef.current = null;
      if (id) void api.closeTerminal?.({ id }).catch(() => {});
      terminal.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [api, generation]);

  useLayoutEffect(() => {
    const container = hostRef.current;
    if (!visible || !container) return;
    let frame = 0;
    const settled = createTrailing<{ cols: number; rows: number }>(({ cols, rows }) => {
      if (cols === lastSizeRef.current.cols && rows === lastSizeRef.current.rows) return;
      lastSizeRef.current = { cols, rows };
      const id = sessionIdRef.current;
      if (id) void api.resizeTerminal?.({ id, cols, rows }).catch(() => {});
    }, PTY_RESIZE_DELAY_MS);
    const syncSize = () => {
      const terminal = termRef.current;
      const fitAddon = fitRef.current;
      if (!terminal || !fitAddon) return;
      const rect = container.getBoundingClientRect();
      if (rect.width < 16 || rect.height < 16) return;
      try {
        fitAddon.fit();
      } catch {
        return;
      }
      // The view fits on every frame; the shell hears only the size it settles on.
      settled.push({
        cols: Math.max(2, Math.min(500, terminal.cols || 80)),
        rows: Math.max(1, Math.min(200, terminal.rows || 24)),
      });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(syncSize);
    };
    // Fit now, so a terminal that becomes visible is first painted at its real size.
    syncSize();
    const observer = new ResizeObserver(schedule);
    observer.observe(container);
    return () => {
      cancelAnimationFrame(frame);
      settled.cancel();
      observer.disconnect();
    };
  }, [visible, api]);

  const cwd = phase.state === "running" || phase.state === "exited" ? phase.cwd : "";
  const displayCwd = phase.state === "running" || phase.state === "exited" ? phase.displayCwd : "";
  const statusText =
    phase.state === "connecting"
      ? "Starting…"
      : phase.state === "exited"
        ? phase.signal
          ? `Exited (${phase.signal})`
          : `Exited (${phase.code ?? 0})`
        : phase.state === "error"
          ? phase.message
          : "";

  return (
    <section className="terminal-panel" aria-label={`Terminal for ${label}`}>
      <header className="terminal-header">
        <span className="terminal-cwd" title={cwd || label}>
          {displayCwd || label}
        </span>
        {statusText && (
          <span
            className={`terminal-status${phase.state === "error" ? " is-error" : ""}`}
            role={phase.state === "error" ? "alert" : "status"}
          >
            {statusText}
          </span>
        )}
        {phase.state !== "connecting" && phase.state !== "running" && (
          <button
            type="button"
            className="icon-button terminal-restart"
            aria-label="Restart terminal"
            onClick={() => setGeneration((value) => value + 1)}
          >
            <Icon name="renew" />
          </button>
        )}
      </header>
      <div ref={hostRef} className="terminal-viewport" data-terminal-state={phase.state} />
    </section>
  );
}
