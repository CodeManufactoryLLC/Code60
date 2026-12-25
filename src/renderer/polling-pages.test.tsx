import type { EffectCallback } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApplicationClient } from "../bridge/index.js";

const hooks = vi.hoisted(() => ({
  effects: [] as EffectCallback[],
  setters: [] as ReturnType<typeof vi.fn>[],
  documentVisible: true,
}));
// The pages' effects run by hand, and each state setter is a spy.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback) => hooks.effects.push(effect),
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useState: (value: unknown) => {
    const setter = vi.fn();
    hooks.setters.push(setter);
    return [typeof value === "function" ? value() : value, setter];
  },
}));
vi.mock("./use-document-visible.js", () => ({ useDocumentVisible: () => hooks.documentVisible }));

const { WebServerPage } = await import("./web-server.js");
const { ContainerPreviewPage } = await import("./container-preview.js");

/** The state setter that was handed a value matching `match`, whatever its place in the page. */
const setterGiven = (match: (value: unknown) => boolean) =>
  hooks.setters.find((setter) => setter.mock.calls.some(([value]) => match(value)));
const has = (key: string) => (value: unknown) =>
  typeof value === "object" && value !== null && key in value;

let cleanups: (() => void)[] = [];
function run() {
  for (const effect of hooks.effects) {
    const cleanup = effect();
    if (typeof cleanup === "function") cleanups.push(cleanup);
  }
}
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  hooks.effects = [];
  hooks.setters = [];
  hooks.documentVisible = true;
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const status = { enabled: true, canManage: true, url: "http://192.168.1.2:6060/" };

it("Remote Access parks its poll while the window is hidden and starts again when shown", async () => {
  const webServerStatus = vi.fn(async () => ({ ...status }));
  const lanDevices = vi.fn(async () => ({ devices: [] }));
  WebServerPage({
    api: { webServerStatus, lanDevices } as unknown as ApplicationClient,
    visible: true,
  });
  run();
  await vi.advanceTimersByTimeAsync(0);
  expect(webServerStatus).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(webServerStatus).toHaveBeenCalledTimes(2);
  // The same status and devices again set nothing new.
  const statusSetter = setterGiven(has("canManage"));
  const devicesSetter = setterGiven(has("devices"));
  expect(statusSetter).toHaveBeenCalledOnce();
  expect(devicesSetter).toHaveBeenCalledOnce();
  setHidden(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(webServerStatus).toHaveBeenCalledTimes(2);
  setHidden(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(webServerStatus).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(webServerStatus).toHaveBeenCalledTimes(4);
});

it("Container Preview polls only while the window is shown, and keeps a same reading", async () => {
  const previewPorts = vi.fn(async () => ({ enabled: true, ports: [] }));
  const api = { previewPorts } as unknown as ApplicationClient;
  hooks.documentVisible = false;
  ContainerPreviewPage({ api, visible: true });
  run();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(previewPorts).not.toHaveBeenCalled();
  hooks.effects = [];
  hooks.setters = [];
  hooks.documentVisible = true;
  ContainerPreviewPage({ api, visible: true });
  run();
  await vi.advanceTimersByTimeAsync(0);
  expect(previewPorts).toHaveBeenCalledOnce();
  // The page's state takes an update that keeps a same reading.
  const update = setterGiven((value) => typeof value === "function")?.mock.calls[0]?.[0] as (
    previous: unknown,
  ) => unknown;
  const same = { kind: "ready", ports: [] };
  expect(update(same)).toBe(same);
  expect(update({ kind: "loading" })).toEqual(same);
});
