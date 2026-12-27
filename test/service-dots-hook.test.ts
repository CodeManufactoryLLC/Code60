// The header's service dots through `useServiceDots`: a tick or push that reads the same keeps the
// array the sidebar's marks already hold, and a real change hands on a new one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHookHarness } from "./support/hook-harness.js";

type Harness = ReturnType<typeof createHookHarness>;
const runtime = vi.hoisted(() => ({ current: undefined as Harness | undefined }));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  const hooks = Object.fromEntries(
    Object.keys(runtime.current.hooks).map((name) => [
      name,
      (...args: unknown[]) => {
        if (!runtime.current) throw new Error("Hook runtime missing");
        const hooks = runtime.current.hooks as unknown as Record<
          string,
          (...a: unknown[]) => unknown
        >;
        return hooks[name]?.(...args);
      },
    ]),
  );
  return { ...actual, ...hooks };
});

const { DOT_REFRESH_MS, useServiceDots } = await import("../src/renderer/service-status.js");
type Api = Parameters<typeof useServiceDots>[0];

// No health or heartbeat support: the dots read what an unreachable backend shows.
const api = {} as Api;
let harness: Harness;
beforeEach(() => {
  // A connected render starts the dots watcher: its timers must never really fire, and it reads
  // whether the page shows.
  vi.useFakeTimers();
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  harness = createHookHarness();
  runtime.current = harness;
});
afterEach(() => {
  harness.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = (enabled: boolean, connected: boolean | undefined) =>
  harness.render(() => useServiceDots(api, enabled, connected));

describe("useServiceDots", () => {
  it("keeps the same array while every dot reads the same, and hands on a new one when one changes", () => {
    const first = render(true, false);
    expect(first.length).toBeGreaterThan(0);
    expect(render(true, false)).toBe(first);
    // Disabled (the start screen) shows no dots: a new, empty array.
    const none = render(false, false);
    expect(none).not.toBe(first);
    expect(none).toEqual([]);
    // Back on, the dots differ from the empty array again.
    const again = render(true, false);
    expect(again).not.toBe(none);
    expect(again).toEqual(first);
  });

  it("hands on a new array when the dot count stays the same but one dot reads differently", () => {
    const unreachable = render(true, false);
    const reachable = render(true, true);
    // The same dots, each one's state or summary now read from the (empty) readings.
    expect(reachable).toHaveLength(unreachable.length);
    expect(reachable).not.toBe(unreachable);
    expect(reachable.map((dot) => dot.id)).toEqual(unreachable.map((dot) => dot.id));
    expect(reachable.some((dot, index) => dot.summary !== unreachable[index]?.summary)).toBe(true);
    expect(render(true, true)).toBe(reachable);
    // A tick works the dots out again; they read the same, so the array stays the one handed on.
    vi.advanceTimersByTime(2 * DOT_REFRESH_MS);
    expect(render(true, true)).toBe(reachable);
  });
});
