import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { titleBarInsets, watchTitleBarArea } from "./title-bar-area.js";

/** The width of the window the tests start from. */
const VIEWPORT = 1200;

function fakeWindow(rect: { x: number; width: number; height: number }, innerWidth: number) {
  const listeners = new Map<string, () => void>();
  const overlay = {
    visible: true,
    rect,
    getTitlebarAreaRect: () => overlay.rect,
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const frames: (() => void)[] = [];
  const host = {
    innerWidth,
    navigator: { windowControlsOverlay: overlay },
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    cancelAnimationFrame: (handle: number) => {
      frames[handle - 1] = () => {};
    },
  };
  /** Runs the frames asked for so far. */
  const paint = () => {
    for (const frame of frames.splice(0)) frame();
  };
  const writes: string[] = [];
  const style = { setProperty: (name: string, value: string) => writes.push(`${name}: ${value}`) };
  return { host, overlay, listeners, writes, style, frames, paint };
}

describe("title bar area", () => {
  it("leaves the window controls free on whichever side they sit", () => {
    const macos = { visible: true, rect: { x: 78, width: 1122, height: 48 } };
    expect(titleBarInsets(macos, 1200)).toEqual({ left: 78, right: 0, height: 48 });
    const windows = { visible: true, rect: { x: 0, width: 1062, height: 48 } };
    expect(titleBarInsets(windows, 1200)).toEqual({ left: 0, right: 138, height: 48 });
  });

  it("takes no space without a visible overlay", () => {
    const none = { left: 0, right: 0, height: 0 };
    expect(titleBarInsets(undefined, 1200)).toEqual(none);
    expect(
      titleBarInsets({ visible: false, rect: { x: 78, width: 900, height: 48 } }, VIEWPORT),
    ).toEqual(none);
  });

  it("writes the insets once and stays quiet while the window resizes", () => {
    const { host, overlay, listeners, writes, style, frames, paint } = fakeWindow(
      { x: 0, width: 1062, height: 48 },
      VIEWPORT,
    );
    watchTitleBarArea(host, style);
    expect(writes).toEqual(["--titlebar-right: 138px", "--titlebar-height: 48px"]);

    for (const width of [1210, 1260, 1400]) {
      // The rectangle arrives before the width: read now, the two would not agree.
      overlay.rect = { x: 0, width: width - 138, height: 48 };
      listeners.get("geometrychange")?.();
      host.innerWidth = width;
      listeners.get("resize")?.();
      expect(frames).toHaveLength(1);
      paint();
    }
    expect(writes).toHaveLength(2);
  });

  it("follows the overlay when it goes away, and stops when told to", () => {
    const { host, overlay, listeners, writes, style, paint } = fakeWindow(
      { x: 78, width: 1122, height: 48 },
      VIEWPORT,
    );
    const stop = watchTitleBarArea(host, style);
    overlay.visible = false;
    listeners.get("geometrychange")?.();
    paint();
    expect(writes.slice(2)).toEqual(["--titlebar-left: 0px", "--titlebar-height: 0px"]);

    overlay.visible = true;
    listeners.get("geometrychange")?.();
    stop();
    paint();
    expect(writes).toHaveLength(4);
    expect(listeners.size).toBe(0);
  });

  it("does nothing in a browser without the overlay", () => {
    const { host, listeners, writes, style } = fakeWindow({ x: 0, width: 0, height: 0 }, VIEWPORT);
    watchTitleBarArea({ ...host, navigator: {} }, style);
    expect(writes).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  it("keeps the resize-driven environment variables out of every style sheet", () => {
    const root = fileURLToPath(new URL(".", import.meta.url));
    const sheets = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) =>
      /\.s?css$/.test(file),
    );
    expect(sheets.length).toBeGreaterThan(10);
    const offenders = sheets.filter((file) =>
      /env\(\s*titlebar-area/.test(readFileSync(join(root, file), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
