import { describe, expect, it } from "vitest";
import { clockTime, toNextSecond } from "./factory-line-clock.js";

describe("the second clock", () => {
  it("waits until the next whole second", () => {
    expect(toNextSecond(12_400)).toBe(600);
    expect(toNextSecond(13_000)).toBe(1000);
  });

  it("shows its last tick while ticking, and the time now when stale or stopped", () => {
    expect(clockTime(true, 10_000, 10_500)).toBe(10_000);
    expect(clockTime(true, 10_000, 1_210_000)).toBe(1_210_000);
    expect(clockTime(false, 10_000, 10_500)).toBe(10_500);
  });
});
