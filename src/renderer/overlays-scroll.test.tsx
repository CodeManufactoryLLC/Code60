import type { DependencyList } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { type Command, CommandPalette } from "./overlays.js";

const recorded = vi.hoisted(() => ({
  effects: [] as { effect: () => unknown; dependencies: DependencyList | undefined }[],
  // Every ref points at this stand-in list, so the effect can be run without a DOM.
  list: { querySelector: (_selector: string): unknown => null },
}));

// Calls the palette as a function: only its own hooks run, and the effect's dependencies are kept.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => [initial, () => {}],
  useRef: () => ({ current: recorded.list }),
  useId: () => "palette",
  useEffect: (effect: () => unknown, dependencies?: DependencyList) => {
    recorded.effects.push({ effect, dependencies });
  },
}));

const commands = (): Command[] => [
  { id: "home", label: "Home", group: "Pages", run: () => {} },
  { id: "settings", label: "Settings", group: "Pages", keys: "⌘,", run: () => {} },
];

beforeEach(() => {
  recorded.effects = [];
});

it("does not scroll to the highlighted row again when the app passes fresh command copies", () => {
  CommandPalette({ commands: commands(), onClose: () => {} });
  CommandPalette({ commands: commands(), onClose: () => {} });
  const [first, second] = recorded.effects.map((entry) => entry.dependencies);
  expect(first).toBeDefined();
  expect(second).toHaveLength(first?.length ?? 0);
  // React reruns an effect only when a dependency changes by Object.is.
  expect(second?.every((value, index) => Object.is(value, first?.[index]))).toBe(true);
});

it("scrolls the highlighted row into view", () => {
  const scrollIntoView = vi.fn();
  recorded.list.querySelector = vi.fn(() => ({ scrollIntoView }));
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  try {
    CommandPalette({ commands: commands(), onClose: () => {} });
    recorded.effects[0]?.effect();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(recorded.list.querySelector).toHaveBeenCalledWith('[id="palette-home"]');
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
});
