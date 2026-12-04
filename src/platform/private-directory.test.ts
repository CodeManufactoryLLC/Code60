import { describe, expect, it } from "vitest";
import { REPLACE_DEADLINE_MS, replaceWithRetry } from "./private-directory.js";

const failure = (code: string) => Object.assign(new Error(code), { code });

/** A clock that only moves when the replace pauses, so the deadline is exact and instant. */
function clocked(outcomes: Array<Error | undefined>) {
  let time = 0;
  const pauses: number[] = [];
  let calls = 0;
  return {
    pauses,
    calls: () => calls,
    options: {
      replace: async () => {
        const outcome = outcomes[Math.min(calls, outcomes.length - 1)];
        calls += 1;
        if (outcome) throw outcome;
      },
      pause: async (ms: number) => {
        pauses.push(ms);
        time += ms;
      },
      now: () => time,
    },
  };
}

describe("replacing a file that another process holds open", () => {
  it("retries a sharing violation until the replace succeeds", async () => {
    const run = clocked([failure("EBUSY"), failure("EPERM"), failure("EACCES"), undefined]);
    await replaceWithRetry("from", "to", run.options);
    expect(run.calls()).toBe(4);
    expect(run.pauses).toEqual([10, 20, 40]);
  });

  it("reports the last error unchanged once the deadline passes", async () => {
    const denied = failure("EPERM");
    const run = clocked([denied]);
    await expect(replaceWithRetry("from", "to", run.options)).rejects.toBe(denied);
    const waited = run.pauses.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeLessThanOrEqual(REPLACE_DEADLINE_MS);
    expect(Math.max(...run.pauses)).toBe(200);
  });

  it("does not retry an error that waiting cannot fix", async () => {
    for (const code of ["ENOENT", "EXDEV", undefined]) {
      const error = code ? failure(code) : new Error("no code");
      const run = clocked([error]);
      await expect(replaceWithRetry("from", "to", run.options)).rejects.toBe(error);
      expect(run.calls()).toBe(1);
      expect(run.pauses).toEqual([]);
    }
  });
});
