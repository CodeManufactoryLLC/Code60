import { describe, expect, it } from "vitest";
import { sleep as waitOnClock } from "../../src/core/kernel/index.js";
import { kernelHarness } from "../support/kernel-harness.js";

// The execution kernel contract (KB-ARCH-013). Each phase adds the functions it moves into the
// kernel here, tested only through the kernel's index and the injected fakes.
describe("kernel contract: clock", () => {
  it("sleeps on the injected clock and resolves only once that clock reaches the deadline", async () => {
    const { clock } = kernelHarness();
    let woke = false;
    const sleeping = waitOnClock(clock, 1_000).then(() => {
      woke = true;
    });
    await clock.advance(999);
    expect(woke).toBe(false);
    await clock.advance(1);
    await sleeping;
    expect(woke).toBe(true);
  });
});
