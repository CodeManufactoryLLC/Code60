import { afterEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import type { WebServerStatus } from "../src/bridge/index.js";
import { AccessKeyQR, keyFromQR } from "../src/renderer/access-key-qr.js";
import { Switch as CarbonSwitch } from "../src/renderer/carbon/switch.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { WebServerPage } from "../src/renderer/web-server.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

afterEach(() => {
  harness().unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("clears a failed status read once the poll succeeds, and reports a failed change", async () => {
  vi.useFakeTimers();
  const status = {
    enabled: false,
    canManage: true,
    state: "disabled",
    url: null,
    error: null,
  } as unknown as WebServerStatus;
  let reads = 0;
  const api = {
    webServerStatus: vi.fn(async () => {
      if (reads++ === 0) throw new Error("Connection refused.");
      return status;
    }),
    // A failure with no message of its own falls back to the page's wording.
    setWebServerEnabled: vi.fn(async () => {
      throw {};
    }),
  };
  const tree = () =>
    elements(harness().render(() => WebServerPage({ api: api as never, visible: true })));
  const notices = () =>
    tree()
      .filter((node) => node.type === ErrorNotice)
      .map((node) => node.props.message);

  tree();
  await vi.advanceTimersByTimeAsync(0);
  expect(notices()).toEqual(["Could not check access. Code60 will try again."]);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(api.webServerStatus).toHaveBeenCalledTimes(2);
  expect(notices()).toEqual([]);

  const toggle = tree().find((node) => node.type === CarbonSwitch)?.props as {
    onChange(checked: boolean): void;
  };
  toggle.onChange(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(api.setWebServerEnabled).toHaveBeenCalledWith({ enabled: true });
  expect(notices()).toEqual(["Could not change access settings."]);
});

it("starts a temporary link, keeps keys separate from its URL, then drops the key on stop", async () => {
  vi.useFakeTimers();
  let status: WebServerStatus = {
    enabled: false,
    state: "disabled",
    error: null,
    canManage: true,
    url: null,
    internet: { state: "disabled" },
  };
  const url = "https://test.trycloudflare.com";
  const key = "a".repeat(32);
  const api = {
    webServerStatus: async () => status,
    setInternetAccess: async (input: { enabled: boolean; email?: string }) => {
      expect(input).toEqual(
        status.internet?.state === "listening"
          ? { enabled: false }
          : { enabled: true, email: "owner@example.org", pairByEmail: true },
      );
      status = {
        ...status,
        internet: input.enabled
          ? { state: "listening", url, expiresAt: Date.now() + 120000 }
          : { state: "disabled" },
      };
    },
    createWebServerCode: async (target: string) => {
      expect(target).toBe("internet");
      return { code: key, expiresAt: Date.now() + 120000 };
    },
  };
  const tree = () =>
    elements(harness().render(() => WebServerPage({ api: api as never, visible: true })));
  const click = async (label: string) => {
    const button = tree().find((node) => node.props.children === label);
    if (!button) throw Error("Missing button");
    (button.props.onClick as () => void)();
    await vi.advanceTimersByTimeAsync(0);
  };
  tree();
  await vi.advanceTimersByTimeAsync(0);
  const input = tree().find((node) => node.props.type === "email");
  if (!input) throw Error("Missing input");
  (input.props.onChange as (value: unknown) => void)({ target: { value: "owner@example.org" } });
  const form = tree().find((node) => node.type === "form");
  if (!form) throw Error("Missing link form");
  (form.props.onSubmit as (event: unknown) => void)({ preventDefault: () => {} });
  await vi.advanceTimersByTimeAsync(0);
  await click("Generate access key");
  const output = () => tree().find((n) => n.type === "output")?.props.children;
  expect(output()).toBe("•••• •••• •••• ••••");
  const reveal = tree().find((n) => n.props["aria-label"] === "Show key");
  if (!reveal) throw Error("Missing key control");
  (reveal.props.onClick as () => void)();
  expect(output()).toBe(key);
  expect(
    tree()
      .filter((n) => n.type === "a")
      .map((n) => n.props.href),
  ).toEqual([url]);
  if (status.internet?.state !== "listening") throw Error("Link missing");
  status = { ...status, internet: { ...status.internet, keyAvailable: false } };
  await vi.advanceTimersByTimeAsync(1000);
  expect(output()).toBeUndefined();
  await click("Generate access key");
  expect(output()).toBe("•••• •••• •••• ••••");
  await click("Stop internet access");
  expect(tree().some((n) => n.type === "output")).toBe(false);
  expect(tree().some((n) => n.props.children === "Start secure link")).toBe(true);
});

it("can cancel a link while the start action is waiting on DNS", async () => {
  vi.useFakeTimers();
  const status: WebServerStatus = {
    enabled: false,
    canManage: true,
    state: "disabled",
    url: null,
    error: null,
    internet: { state: "disabled" },
  };
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const api = {
    webServerStatus: async () => ({ ...status }),
    setInternetAccess: async ({ enabled }: { enabled: boolean }) => {
      if (enabled) {
        status.internet = { state: "starting" };
        await waiting;
      } else {
        status.internet = { state: "disabled" };
        release();
      }
    },
  };
  const tree = () =>
    elements(harness().render(() => WebServerPage({ api: api as never, visible: true })));
  tree();
  await vi.advanceTimersByTimeAsync(0);
  const form = tree().find((n) => n.type === "form");
  if (!form) throw Error("Missing form");
  (form.props.onSubmit as (e: unknown) => void)({ preventDefault: () => {} });
  await vi.advanceTimersByTimeAsync(0);
  const cancel = tree().find((n) => n.props.children === "Cancel link setup");
  if (!cancel) throw Error("Missing cancellation");
  (cancel.props.onClick as () => void)();
  await vi.advanceTimersByTimeAsync(0);
  expect(status.internet?.state).toBe("disabled");
  expect(tree().some((n) => n.props.children === "Start secure link")).toBe(true);
  expect(tree().some((n) => n.type === ErrorNotice)).toBe(false);
});

it("separates device and status failures and stops polling after another browser takes control", async () => {
  vi.useFakeTimers();
  const url = "https://test.trycloudflare.com";
  const status: WebServerStatus = {
    enabled: false,
    state: "disabled",
    error: null,
    canManage: true,
    url: null,
    internet: { state: "listening", url, expiresAt: Date.now() + 120000 },
  };
  const api = {
    webServerStatus: vi.fn(async () => status),
    lanDevices: vi
      .fn(async () => ({ devices: [], error: null }))
      .mockRejectedValueOnce(Error("Device list unavailable")),
  };
  const tree = (readOnly = false) =>
    elements(harness().render(() => WebServerPage({ api: api as never, visible: true, readOnly })));
  tree();
  await vi.advanceTimersByTimeAsync(0);
  expect(tree().find((n) => n.type === ErrorNotice)?.props.message).toMatch(/paired devices/);
  expect(tree().some((n) => n.props.href === url)).toBe(true);
  api.webServerStatus.mockRejectedValueOnce(Error("Offline"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(tree().find((n) => n.type === ErrorNotice)?.props.message).toMatch(/check access/);
  expect(tree().some((n) => n.props.href === url || n.props.className === "access-status")).toBe(
    false,
  );
  await vi.advanceTimersByTimeAsync(1000);
  expect(tree().some((n) => n.type === ErrorNotice)).toBe(false);
  expect(tree().some((n) => n.props.href === url)).toBe(true);
  expect(tree(true).some((n) => n.props.href === url || n.type === CarbonSwitch)).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  expect(api.webServerStatus).toHaveBeenCalledTimes(3);
});

it("only shows a separate key QR on request and hides it after a minute or when leaving", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  const code = "ab".repeat(16);
  const tree = () => elements(harness().render(() => AccessKeyQR({ code, disabled: false })));
  const qr = () => tree().find((n) => n.props.className === "access-key-qr");
  const show = () => {
    const button = tree().find((n) => n.props.onClick);
    if (!button) throw Error("No QR button");
    (button.props.onClick as () => void)();
    const value = qr()?.props.value;
    if (typeof value !== "string") throw Error("Missing QR");
    expect(keyFromQR(value)).toBe(code);
    expect(value).not.toContain("://");
  };
  expect(qr()).toBeUndefined();
  show();
  await vi.advanceTimersByTimeAsync(60000);
  expect(qr()).toBeUndefined();
  show();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(qr()).toBeUndefined();
});
