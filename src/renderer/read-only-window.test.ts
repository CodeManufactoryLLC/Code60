import { describe, expect, it } from "vitest";
import { READ_ONLY_INTERACTIVE, readOnlyKeyBlocked } from "./read-only-window.js";

const plain = { ctrlKey: false, metaKey: false, altKey: false };

describe("input in a read-only window", () => {
  it("lets focus movement, scrolling, copy and select-all through", () => {
    for (const key of ["Tab", "Shift", "ArrowDown", "PageUp", "Home", "End", "Meta"])
      expect(readOnlyKeyBlocked(key, plain)).toBe(false);
    expect(readOnlyKeyBlocked("c", { ...plain, metaKey: true })).toBe(false);
    expect(readOnlyKeyBlocked("A", { ...plain, ctrlKey: true })).toBe(false);
  });

  it("stops typing, activation keys and other shortcuts", () => {
    for (const key of ["a", "Enter", " ", "Escape", "Backspace", "Delete"])
      expect(readOnlyKeyBlocked(key, plain)).toBe(true);
    expect(readOnlyKeyBlocked("v", { ...plain, metaKey: true })).toBe(true);
    expect(readOnlyKeyBlocked("x", { ...plain, ctrlKey: true })).toBe(true);
    expect(readOnlyKeyBlocked("c", { ctrlKey: true, metaKey: false, altKey: true })).toBe(true);
  });

  it("treats every control that can act as interactive", () => {
    for (const selector of ["button", "a[href]", "input", "textarea", "select", "[role='tab']"])
      expect(READ_ONLY_INTERACTIVE.split(", ")).toContain(selector);
  });
});
