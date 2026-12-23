import { describe, expect, it } from "vitest";
import { HeldNotifications } from "./held-notifications.js";

describe("held notifications", () => {
  it("releases a notification when it is clicked or closed", () => {
    const held = new HeldNotifications<object>(4);
    const shown = {};
    const release = held.hold(shown);
    expect(held.has(shown)).toBe(true);
    release();
    release();
    expect(held.has(shown)).toBe(false);
    expect(held.size).toBe(0);
  });

  it("stays bounded when notifications never report close (#685)", () => {
    const held = new HeldNotifications<object>(3);
    const shown = Array.from({ length: 100 }, () => ({}));
    for (const item of shown) held.hold(item);
    expect(held.size).toBe(3);
    expect(shown.slice(-3).every((item) => held.has(item))).toBe(true);
    expect(held.has(shown[0] as object)).toBe(false);
  });

  it("keeps a held notification newest when it is held again", () => {
    const held = new HeldNotifications<string>(2);
    held.hold("a");
    held.hold("b");
    held.hold("a");
    held.hold("c");
    expect([held.has("a"), held.has("b"), held.has("c")]).toEqual([true, false, true]);
  });

  it("lets a late release of an evicted notification do nothing", () => {
    const held = new HeldNotifications<string>(1);
    const releaseA = held.hold("a");
    held.hold("b");
    releaseA();
    expect(held.has("b")).toBe(true);
    expect(held.size).toBe(1);
  });

  it("refuses a limit below one", () => {
    expect(() => new HeldNotifications(0)).toThrow("The limit must be at least 1.");
  });
});
