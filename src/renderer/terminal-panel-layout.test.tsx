import type { DependencyList } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApplicationClient } from "../bridge/index.js";
import { TerminalPanel } from "./terminal-panel.js";

type Slot = { value?: unknown; dependencies?: DependencyList; cleanup?: unknown };
const state = vi.hoisted(() => ({
  slots: [] as Slot[],
  index: 0,
  container: { width: 0, height: 0 },
  fits: [] as number[],
  frames: [] as (() => void)[],
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    loadAddon(addon: { terminal?: unknown }) {
      addon.terminal = this;
    }
    open() {}
    attachCustomKeyEventHandler() {}
    onData = () => ({ dispose() {} });
    write() {}
    focus() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    terminal: { cols: number } | undefined;
    fit() {
      state.fits.push(state.container.width);
      if (this.terminal && state.container.width) this.terminal.cols = state.container.width / 10;
    }
  },
}));
vi.mock("./keymap.js", () => ({
  isAppShortcut: () => false,
  shortcutPlatform: () => "mac",
  useKeymap: () => ({}),
}));
// Only layout effects run: this is the state the browser paints first.
vi.mock("react", async (original) => {
  const slot = () => {
    const index = state.index++;
    state.slots[index] ??= {};
    return state.slots[index];
  };
  return {
    ...(await original<typeof import("react")>()),
    useState: (initial: unknown) => {
      const value = slot();
      if (!Object.hasOwn(value, "value"))
        value.value = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [value.value, () => {}];
    },
    useRef: (initial: unknown) => {
      const value = slot();
      value.value ??= {
        current:
          initial === null
            ? {
                getBoundingClientRect: () => state.container,
                addEventListener() {},
                removeEventListener() {},
              }
            : initial,
      };
      return value.value;
    },
    useEffect: () => void slot(),
    useLayoutEffect: (effect: () => unknown, dependencies: DependencyList) => {
      const value = slot();
      const before = value.dependencies;
      if (before && dependencies.every((item, index) => Object.is(item, before[index]))) return;
      if (typeof value.cleanup === "function") value.cleanup();
      value.dependencies = dependencies;
      value.cleanup = effect();
    },
  };
});

const api = {
  openTerminal: () => new Promise(() => {}),
  writeTerminal: async () => {},
  resizeTerminal: async () => {},
  closeTerminal: async () => {},
  onTerminalEvent: () => () => {},
} as unknown as ApplicationClient;
const render = (visible: boolean) => {
  state.index = 0;
  TerminalPanel({ api, target: { kind: "relay" }, label: "Relay", visible });
};

beforeEach(() => {
  state.slots = [];
  state.fits = [];
  state.frames = [];
  state.container = { width: 0, height: 0 };
  const root = { dataset: {}, getAttribute: () => null };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => state.frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => vi.unstubAllGlobals());

it("opens the terminal and fits it to its area before the first paint", () => {
  state.container = { width: 640, height: 320 };
  render(true);
  expect(state.fits).toContain(640);
});

it("fits a terminal that becomes visible before it is painted, not a frame later", () => {
  render(false);
  state.container = { width: 900, height: 400 };
  state.fits = [];
  render(true);
  expect(state.fits).toEqual([900]);
});
