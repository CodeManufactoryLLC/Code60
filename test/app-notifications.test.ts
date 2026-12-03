import { afterEach, describe, expect, it, vi } from "vitest";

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

import { useErrorToast, withNotification } from "../src/renderer/app-notifications.js";
import { backendConnectionMessage } from "../src/renderer/browser-client.js";
import type { ToastMessage } from "../src/renderer/overlays.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
afterEach(() => harness().unmount());

const toast = (id: number, text: string, extra: Partial<ToastMessage> = {}): ToastMessage => ({
  id,
  text,
  tone: "error",
  ...extra,
});

describe("withNotification", () => {
  it("keeps the newest three toasts", () => {
    const current = [toast(1, "a"), toast(2, "b"), toast(3, "c")];
    expect(withNotification(current, toast(4, "d")).map((item) => item.id)).toEqual([2, 3, 4]);
  });

  it("does not repeat a plain toast that is still showing", () => {
    const current = [toast(1, "Could not save.")];
    expect(withNotification(current, toast(2, "Could not save."))).toEqual(current);
    // A different tone, or a toast with an action, is a new event.
    expect(
      withNotification(current, toast(2, "Could not save.", { tone: "warning" })),
    ).toHaveLength(2);
    const action = { label: "Retry", run() {} };
    expect(withNotification(current, toast(2, "Could not save.", { action }))).toHaveLength(2);
  });
});

describe("useErrorToast", () => {
  function run(error: string, shownInPlace: boolean) {
    const notify = vi.fn();
    const setError = vi.fn();
    harness().render(() => useErrorToast(error, setError, shownInPlace, notify));
    harness().unmount();
    return { notify, setError };
  }

  it("toasts an app-wide failure and clears it", () => {
    const { notify, setError } = run("Could not open project.", false);
    expect(notify).toHaveBeenCalledWith("Could not open project.", "error");
    expect(setError).toHaveBeenCalledWith("");
  });

  it("leaves the error to a screen that shows it in place", () => {
    const { notify, setError } = run("Could not open project.", true);
    expect(notify).not.toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalled();
  });

  it("clears a lost connection without a toast, since the header reports it", () => {
    const { notify, setError } = run(backendConnectionMessage, false);
    expect(notify).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith("");
  });

  it("does nothing without an error", () => {
    const { notify, setError } = run("", false);
    expect(notify).not.toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalled();
  });
});
