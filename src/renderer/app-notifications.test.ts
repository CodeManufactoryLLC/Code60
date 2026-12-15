import { describe, expect, it, vi } from "vitest";
import type { DetailFrame, DetailRequest } from "../bridge/index.js";
import {
  REPEAT_QUIET_MS,
  RepeatedFailures,
  useBackgroundFailure,
  withNotification,
} from "./app-notifications.js";
import { startDetailStream } from "./detail-stream.js";
import type { ToastMessage } from "./overlays.js";

// The hook keeps one gate for the component's life; outside React, run its factories directly.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (create: () => unknown) => create(),
  useCallback: (callback: unknown) => callback,
}));

const request = (): DetailRequest => ({
  subscriptionId: crypto.randomUUID(),
  scope: { kind: "project", projectId: crypto.randomUUID(), databaseEpoch: 1 },
});

describe("repeated background failures (#615)", () => {
  it("toasts a detail read that fails on every resubscription once, even after it is dismissed", async () => {
    let toasts: ToastMessage[] = [];
    let failed = 0;
    let shown = 0;
    const failures = new RepeatedFailures();
    const fail = (message: string) => {
      failed++;
      if (!failures.report(message)) return;
      shown++;
      toasts = withNotification(toasts, { id: shown, text: message, tone: "error" });
    };
    const api = {
      onDetails: () => () => {},
      subscribeDetails: async () => {},
      readDetails: async (): Promise<DetailFrame> => {
        throw new Error("Response is too large.");
      },
      unsubscribeDetails: async () => {},
    };
    for (let attempt = 0; attempt < 5; attempt++) {
      const stop = startDetailStream(api, request(), () => {}, fail);
      // Once the read has failed, dismiss whatever it showed.
      await vi.waitFor(() => expect(failed).toBe(attempt + 1));
      stop();
      toasts = [];
    }
    expect(shown).toBe(1);
  });

  it("reports a new message at once and the same one again only after it stays away", () => {
    const failures = new RepeatedFailures();
    expect(failures.report("Response is too large.", 0)).toBe(true);
    expect(failures.report("Response is too large.", 1_000)).toBe(false);
    expect(failures.report("Another failure.", 1_000)).toBe(true);
    // Still recurring: every repeat moves the quiet period on.
    expect(failures.report("Response is too large.", REPEAT_QUIET_MS)).toBe(false);
    expect(failures.report("Response is too large.", 2 * REPEAT_QUIET_MS + 1)).toBe(true);
  });

  it("passes a background failure to the app once while it recurs", () => {
    const fail = vi.fn();
    const report = useBackgroundFailure(fail);
    report("Response is too large.");
    report("Response is too large.");
    expect(fail).toHaveBeenCalledOnce();
    expect(fail).toHaveBeenCalledWith("Response is too large.");
  });
});
