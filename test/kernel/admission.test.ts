import { describe, expect, it } from "vitest";
import { createAdmission } from "../../src/core/kernel/index.js";

/** An entry whose work ends when `finish` is called. */
function entry(log: string[], name: string, ready = true) {
  let finish: () => void = () => {};
  let fail: (error: Error) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return {
    ready: () => ready,
    run: () => {
      log.push(name);
      return done;
    },
    finish,
    fail,
    done,
  };
}

const settled = async (work: Promise<unknown>) => {
  await work.catch(() => {});
  await Promise.resolve();
};

describe("kernel contract: admission (K6)", () => {
  it("admits nothing before the first pump, then at most the limit, in order", async () => {
    const log: string[] = [];
    const admission = createAdmission(2);
    const [a, b, c] = ["a", "b", "c"].map((name) => entry(log, name));
    for (const item of [a, b, c]) admission.add(item as NonNullable<typeof a>);
    expect(log).toEqual([]);
    admission.pump();
    expect(log).toEqual(["a", "b"]);
    expect([admission.active, admission.waiting]).toEqual([2, 1]);
    a?.finish();
    await settled(a?.done as Promise<void>);
    expect(log).toEqual(["a", "b", "c"]);
    expect([admission.active, admission.waiting]).toEqual([2, 0]);
  });

  it("drops an entry that is not ready without using a place", () => {
    const log: string[] = [];
    const admission = createAdmission(1);
    admission.add(entry(log, "gone", false));
    admission.add(entry(log, "next"));
    admission.pump();
    expect(log).toEqual(["next"]);
    expect(admission.active).toBe(1);
  });

  it("gives the place back when the work fails or throws", async () => {
    const log: string[] = [];
    const admission = createAdmission(1);
    const failing = entry(log, "failing");
    admission.add(failing);
    admission.add({
      ready: () => true,
      run: () => {
        throw new Error("could not start");
      },
    });
    const last = entry(log, "last");
    admission.add(last);
    admission.pump();
    failing.fail(new Error("failed"));
    await settled(failing.done);
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(["failing", "last"]);
  });

  it("withdraws a waiting entry and stops admitting once closed", async () => {
    const log: string[] = [];
    const admission = createAdmission(1);
    const first = entry(log, "first");
    admission.add(first);
    const withdraw = admission.add(entry(log, "withdrawn"));
    admission.add(entry(log, "after-close"));
    admission.pump();
    withdraw();
    expect(admission.waiting).toBe(1);
    admission.close();
    first.finish();
    await settled(first.done);
    expect(log).toEqual(["first"]);
    expect(admission.active).toBe(0);
  });

  it("refuses a limit that is not a positive integer", () => {
    expect(() => createAdmission(0)).toThrow("positive integer");
    expect(() => createAdmission(1.5)).toThrow("positive integer");
  });
});
