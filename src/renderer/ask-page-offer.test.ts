import type { EffectCallback } from "react";
import { afterEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  store: undefined as unknown,
  layout: [] as EffectCallback[],
  passive: [] as EffectCallback[],
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useContext: () => hooks.store,
  useRef: (value: unknown) => ({ current: value }),
  useLayoutEffect: (effect: EffectCallback) => {
    hooks.layout.push(effect);
  },
  useEffect: (effect: EffectCallback) => {
    hooks.passive.push(effect);
  },
}));

const { AskStore, useAskPage } = await import("./ask-store.js");

afterEach(() => {
  hooks.layout = [];
  hooks.passive = [];
});

it("offers the shown page before it paints, so the page bar never shows the last page", () => {
  const store = new AskStore();
  hooks.store = store;
  useAskPage({ label: "Project: web", page: { kind: "project", project: "/repo/web" } }, true);
  // A passive effect runs after the first paint, one frame late for the drawer's page bar.
  expect(hooks.passive).toEqual([]);
  const withdraw = hooks.layout.map((effect) => effect());
  expect(store.snapshot().page?.label).toBe("Project: web");
  for (const stop of withdraw) if (typeof stop === "function") stop();
  expect(store.snapshot().page).toBeUndefined();
});
