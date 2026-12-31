import { afterEach, expect, it, vi } from "vitest";
import { appearanceSignature, observeAppearance } from "./table-appearance.js";

class FakeRoot {
  attributes = new Map<string, string>();
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
}

afterEach(() => vi.unstubAllGlobals());

it("ignores the title bar's resize writes and still sees color, scheme and typeface changes", () => {
  const root = new FakeRoot();
  root.attributes.set("data-color-scheme", "dark");
  root.attributes.set("style", "--accent: #0f62fe; --titlebar-left: 0px");
  const before = appearanceSignature(root);
  root.attributes.set("style", "--accent: #0f62fe; --titlebar-left: 80px; --titlebar-height: 28px");
  expect(appearanceSignature(root)).toBe(before);
  root.attributes.set("style", "--accent: #8a3ffc; --titlebar-left: 80px");
  expect(appearanceSignature(root)).not.toBe(before);
  const accent = appearanceSignature(root);
  root.attributes.set("data-color-scheme", "light");
  expect(appearanceSignature(root)).not.toBe(accent);
});

it("watches only the appearance attributes and reports only real changes", () => {
  let mutated: () => void = () => {};
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(callback: () => void) {
        mutated = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  const root = new FakeRoot();
  root.attributes.set("style", "--accent: #0f62fe");
  const changed = vi.fn();
  const stop = observeAppearance(root as unknown as Element, changed);
  expect(observe).toHaveBeenCalledWith(root, {
    attributeFilter: ["data-theme", "data-color-scheme", "data-palette", "data-signals", "style"],
  });
  root.attributes.set("style", "--accent: #0f62fe; --titlebar-right: 12px");
  mutated();
  expect(changed).not.toHaveBeenCalled();
  root.attributes.set("data-palette", "dune");
  mutated();
  expect(changed).toHaveBeenCalledOnce();
  stop();
  expect(disconnect).toHaveBeenCalledOnce();
});
