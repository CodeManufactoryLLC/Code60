import { afterEach, expect, it, vi } from "vitest";
import {
  LINE_OPEN_KEY,
  loadLineOpen,
  parseLineOpen,
  saveLineOpen,
  toggleLineOpen,
} from "./factory-line-open.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reads the stored open stages, and nothing from text it cannot use", () => {
  expect([...parseLineOpen('["ready","done"]')]).toEqual(["ready", "done"]);
  // Stages Code60 no longer has are dropped; the rest stay.
  expect([...parseLineOpen('["ready","gone",7]')]).toEqual(["ready"]);
  for (const stored of [undefined, null, "", "{", '"ready"', '{"ready":true}'])
    expect(parseLineOpen(stored).size).toBe(0);
});

it("opens a closed stage and closes an open one", () => {
  const opened = toggleLineOpen(new Set(), "ready");
  expect([...opened]).toEqual(["ready"]);
  expect([...toggleLineOpen(opened, "done")].sort()).toEqual(["done", "ready"]);
  expect(toggleLineOpen(opened, "ready").size).toBe(0);
  // The set it was given is left as it was.
  expect([...opened]).toEqual(["ready"]);
});

it("remembers the open stages in the browser's storage", () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  expect(loadLineOpen().size).toBe(0);
  saveLineOpen(new Set(["ready", "done"]));
  expect(stored.get(LINE_OPEN_KEY)).toBe('["done","ready"]');
  expect([...loadLineOpen()].sort()).toEqual(["done", "ready"]);
});

it("keeps working where storage is missing or refuses", () => {
  vi.stubGlobal("localStorage", undefined);
  expect(loadLineOpen().size).toBe(0);
  expect(() => saveLineOpen(new Set(["ready"]))).not.toThrow();
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("Storage is off");
    },
    setItem: () => {
      throw new Error("Storage is off");
    },
  });
  expect(loadLineOpen().size).toBe(0);
  expect(() => saveLineOpen(new Set(["ready"]))).not.toThrow();
});
