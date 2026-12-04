import { expect, it, vi } from "vitest";
import type { OpenRouterKeyState } from "../bridge/index.js";
import {
  createKeyRowModel,
  initialKeyRowView,
  type KeyRowView,
  submitKey,
} from "./openrouter-key-model.js";

type Status = OpenRouterKeyState["status"];

/** A status request the test settles by hand, so "delayed" is an observable state. */
function deferred() {
  let resolve!: (state: OpenRouterKeyState) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<OpenRouterKeyState>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture(answers: Promise<OpenRouterKeyState>[]) {
  const views: KeyRowView[] = [];
  const request = vi.fn(async (_action: unknown) => {
    const next = answers.shift();
    if (!next) throw new Error("Unexpected request");
    return next;
  });
  const model = createKeyRowModel(request, (view) => views.push(view));
  return { model, request, views, latest: () => views.at(-1) ?? initialKeyRowView };
}
const answer = (status: Status) => Promise.resolve({ status });

it("stays loading, with nothing published, until a delayed status request answers", async () => {
  const pending = deferred();
  const { model, views, latest } = fixture([pending.promise]);
  const loading = model.load();
  expect(views).toEqual([]);
  expect(initialKeyRowView.state).toBe("loading");
  pending.resolve({ status: "environment" });
  await loading;
  expect(latest()).toEqual({ state: "environment", pending: false, error: "" });
});

it("reports a failed status request as failed, never as a missing keychain", async () => {
  const pending = deferred();
  const { model, latest } = fixture([pending.promise]);
  const loading = model.load();
  pending.reject(new Error("connection lost"));
  await loading;
  expect(latest().state).toBe("failed");
});

it.each(["loading", "failed", "environment"] as const)(
  "sends no change while the row is %s",
  async (state) => {
    const answers =
      state === "loading"
        ? []
        : [state === "failed" ? Promise.reject(new Error("offline")) : answer("environment")];
    const { model, request } = fixture(answers);
    if (state !== "loading") await model.load();
    const requests = request.mock.calls.length;
    await model.set("replacement", true);
    await model.clear();
    // The backend would refuse these; the row never asks.
    expect(request.mock.calls.length).toBe(requests);
  },
);

it("sets, replaces and removes a key once an editable status is confirmed", async () => {
  const { model, request, latest } = fixture([
    answer("unavailable"),
    answer("temporary"),
    answer("configured"),
    answer("missing"),
  ]);
  await model.load();
  await model.set("first", true);
  expect(latest()).toEqual({ state: "temporary", pending: false, error: "" });
  await model.set("second", false);
  expect(latest().state).toBe("configured");
  await model.clear();
  expect(latest().state).toBe("missing");
  expect(request.mock.calls.map(([action]) => action)).toEqual([
    { action: "status" },
    // Consent to memory-only storage is sent only when the caller gave it.
    { action: "set", key: "first", temporary: true },
    { action: "set", key: "second" },
    { action: "clear" },
  ]);
});

it("shows the backend's refusal, keeps the status and allows a retry", async () => {
  const { model, latest } = fixture([
    answer("missing"),
    Promise.reject(new Error("The OpenRouter key is set in the backend environment.")),
    Promise.reject("not an error object"),
    answer("configured"),
  ]);
  await model.load();
  await model.set("key", false);
  expect(latest()).toEqual({
    state: "missing",
    pending: false,
    error: "The OpenRouter key is set in the backend environment.",
  });
  await model.set("key", false);
  expect(latest().error).toBe("Could not update the OpenRouter key. Retry.");
  await model.set("key", false);
  expect(latest()).toEqual({ state: "configured", pending: false, error: "" });
});

it("ignores a second change while one is pending", async () => {
  const slow = deferred();
  const { model, request, latest } = fixture([answer("missing"), slow.promise]);
  await model.load();
  const first = model.set("one", false);
  expect(latest().pending).toBe(true);
  await model.set("two", false);
  await model.clear();
  expect(request.mock.calls.length).toBe(2);
  slow.resolve({ status: "configured" });
  await first;
  expect(latest()).toEqual({ state: "configured", pending: false, error: "" });
});

it("publishes nothing after disposal and resumes when loaded again", async () => {
  const late = deferred();
  const { model, views } = fixture([late.promise, answer("missing")]);
  const loading = model.load();
  model.dispose();
  late.resolve({ status: "configured" });
  await loading;
  expect(views).toEqual([]);
  // A remount (for example React's development double-mount) loads again and publishes.
  await model.load();
  expect(views.at(-1)?.state).toBe("missing");
});

it("submits trimmed text and ignores blank input", () => {
  const onSet = vi.fn();
  expect(submitKey("   ", true, onSet)).toBe(false);
  expect(onSet).not.toHaveBeenCalled();
  expect(submitKey("  key-text \n", true, onSet)).toBe(true);
  expect(onSet).toHaveBeenCalledWith("key-text", true);
});
