import { describe, expect, it } from "vitest";
import { createFanout } from "../../src/core/kernel/index.js";

describe("kernel contract: subscriber fan-out", () => {
  it("delivers to every listener in order even when one throws or rejects, and reports each failure", async () => {
    const errors: unknown[] = [];
    const fanout = createFanout<[number]>((error) => errors.push(error));
    const seen: string[] = [];
    fanout.add((n) => seen.push(`a${n}`));
    fanout.add(() => {
      throw new Error("sync failure");
    });
    fanout.add(async () => {
      throw new Error("async failure");
    });
    fanout.add((n) => seen.push(`d${n}`));

    expect(() => fanout.publish(1)).not.toThrow();
    expect(seen).toEqual(["a1", "d1"]);
    await expect.poll(() => errors.length).toBe(2);
    expect(errors.map((e) => (e as Error).message)).toEqual(["sync failure", "async failure"]);
  });

  it("ignores a failing error reporter and stops delivering to a removed listener", () => {
    const fanout = createFanout<[]>(() => {
      throw new Error("reporter failed");
    });
    let calls = 0;
    const remove = fanout.add(() => {
      calls++;
      remove();
    });
    fanout.add(() => {
      throw new Error("listener failed");
    });
    expect(() => fanout.publish()).not.toThrow();
    fanout.publish();
    expect(calls).toBe(1);
  });
});
