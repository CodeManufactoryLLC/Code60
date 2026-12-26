// `useStable` across renders: an equal value keeps the reference already handed on, and a
// changed value replaces it.
import { beforeEach, expect, it, vi } from "vitest";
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

const { sameJson, useStable } = await import("../src/renderer/use-stable.js");

let harness: Harness;
beforeEach(() => {
  harness = createHookHarness();
  runtime.current = harness;
});

it("keeps the old reference for an equal value and takes a changed one", () => {
  const render = (value: { ids: number[] }) => harness.render(() => useStable(value, sameJson));
  const first = { ids: [1, 2] };
  expect(render(first)).toBe(first);
  // A new object that serializes alike keeps the reference already handed on.
  expect(render({ ids: [1, 2] })).toBe(first);
  // A changed value replaces it, and is then the one kept.
  const changed = { ids: [1, 3] };
  expect(render(changed)).toBe(changed);
  expect(render({ ids: [1, 3] })).toBe(changed);
});
