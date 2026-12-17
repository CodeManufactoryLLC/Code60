import { afterEach, expect, it, vi } from "vitest";
import { SettledReceipts } from "./settled-receipts.js";

const EXPIRY_MS = 300_000;
const LIMIT_MESSAGE = "Receipt limit reached";
const CONFLICT_MESSAGE = "Conflicting request ID";

/** Receipts on a hand-driven clock, so expiry is exercised without waiting. */
function harness<T = string>(limit = 4, expiryMs?: number) {
  const clock = { now: 1_000 };
  const receipts = new SettledReceipts<T>({
    limit,
    ...(expiryMs === undefined ? {} : { expiryMs }),
    limitMessage: LIMIT_MESSAGE,
    now: () => clock.now,
  });
  return { clock, receipts };
}

/** Lets the settle handlers attached by `run` execute. */
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

it("returns the same promise for a repeat while in flight and within the expiry", async () => {
  const { clock, receipts } = harness();
  let finish: (value: string) => void = () => {};
  const start = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
  const first = receipts.run("a", "print", start, CONFLICT_MESSAGE);
  expect(receipts.run("a", "print", start, CONFLICT_MESSAGE)).toBe(first);
  finish("done");
  await expect(first).resolves.toBe("done");
  await settle();
  clock.now += EXPIRY_MS - 1;
  expect(receipts.run("a", "print", start, CONFLICT_MESSAGE)).toBe(first);
  expect(start).toHaveBeenCalledTimes(1);
  receipts.clear();
});

it("refuses a repeat with a different fingerprint without starting it", async () => {
  const { receipts } = harness();
  const start = vi.fn(async () => "done");
  await receipts.run("a", "print", start, CONFLICT_MESSAGE);
  await expect(receipts.run("a", "other", start, CONFLICT_MESSAGE)).rejects.toThrow(
    CONFLICT_MESSAGE,
  );
  expect(start).toHaveBeenCalledTimes(1);
  receipts.clear();
});

it("drops a settled receipt after the default 5 minute expiry and runs a late repeat again", async () => {
  const { clock, receipts } = harness();
  const start = vi.fn(async () => `run ${start.mock.calls.length}`);
  await expect(receipts.run("a", "print", start, CONFLICT_MESSAGE)).resolves.toBe("run 1");
  await settle();
  clock.now += EXPIRY_MS;
  await expect(receipts.run("a", "print", start, CONFLICT_MESSAGE)).resolves.toBe("run 2");
  // The old receipt is gone, so a new fingerprint for that id is no longer a conflict.
  await settle();
  clock.now += EXPIRY_MS;
  await expect(receipts.run("a", "other", start, CONFLICT_MESSAGE)).resolves.toBe("run 3");
  receipts.clear();
});

it("honours a custom expiry", async () => {
  const { clock, receipts } = harness(4, 50);
  const start = vi.fn(async () => "done");
  await receipts.run("a", "print", start, CONFLICT_MESSAGE);
  await settle();
  clock.now += 49;
  await receipts.run("a", "print", start, CONFLICT_MESSAGE);
  expect(start).toHaveBeenCalledTimes(1);
  clock.now += 1;
  await receipts.run("a", "print", start, CONFLICT_MESSAGE);
  expect(start).toHaveBeenCalledTimes(2);
  receipts.clear();
});

it("expires failures like successes, so a stale failure is not returned forever", async () => {
  const { clock, receipts } = harness();
  const start = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new Error("first failed"))
    .mockResolvedValueOnce("recovered");
  const failed = receipts.run("a", "print", start, CONFLICT_MESSAGE);
  await expect(failed).rejects.toThrow("first failed");
  await settle();
  expect(receipts.run("a", "print", start, CONFLICT_MESSAGE)).toBe(failed);
  clock.now += EXPIRY_MS;
  await expect(receipts.run("a", "print", start, CONFLICT_MESSAGE)).resolves.toBe("recovered");
  receipts.clear();
});

it("records a start that throws synchronously as a failed receipt", async () => {
  const { receipts } = harness();
  const start = vi.fn((): Promise<string> => {
    throw new Error("could not start");
  });
  const failed = receipts.run("a", "print", start, CONFLICT_MESSAGE);
  await expect(failed).rejects.toThrow("could not start");
  expect(receipts.run("a", "print", start, CONFLICT_MESSAGE)).toBe(failed);
  expect(start).toHaveBeenCalledTimes(1);
  receipts.clear();
});

it("counts only in-flight and unexpired receipts toward the limit", async () => {
  const limit = 3;
  const { clock, receipts } = harness(limit);
  const start = vi.fn(async () => "done");
  for (let index = 0; index < limit; index += 1)
    await receipts.run(`early-${index}`, "print", start, CONFLICT_MESSAGE);
  await settle();
  // Settled but unexpired receipts still count, and a refused request is not started.
  await expect(receipts.run("refused", "print", start, CONFLICT_MESSAGE)).rejects.toThrow(
    LIMIT_MESSAGE,
  );
  expect(start).toHaveBeenCalledTimes(limit);
  // A repeat of a live receipt is still served at the limit.
  await expect(receipts.run("early-0", "print", start, CONFLICT_MESSAGE)).resolves.toBe("done");
  clock.now += EXPIRY_MS;
  await expect(receipts.run("refused", "print", start, CONFLICT_MESSAGE)).resolves.toBe("done");
  receipts.clear();
});

it("keeps accepting work far past the limit once earlier requests have expired", async () => {
  const limit = 8;
  const { clock, receipts } = harness(limit);
  const start = vi.fn(async () => "done");
  for (let index = 0; index < limit * 20 + 1; index += 1) {
    await receipts.run(`request-${index}`, "print", start, CONFLICT_MESSAGE);
    await settle();
    if (index % limit === limit - 1) clock.now += EXPIRY_MS;
  }
  expect(start).toHaveBeenCalledTimes(limit * 20 + 1);
  receipts.clear();
});

it("never expires an in-flight receipt, however long it runs", async () => {
  const { clock, receipts } = harness(1);
  let finish: (value: string) => void = () => {};
  const start = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
  const first = receipts.run("slow", "print", start, CONFLICT_MESSAGE);
  clock.now += EXPIRY_MS * 10;
  expect(receipts.run("slow", "print", start, CONFLICT_MESSAGE)).toBe(first);
  await expect(receipts.run("other", "print", start, CONFLICT_MESSAGE)).rejects.toThrow(
    LIMIT_MESSAGE,
  );
  // The expiry starts when the result settles, not when the request began.
  finish("done");
  await first;
  await settle();
  clock.now += EXPIRY_MS - 1;
  expect(receipts.run("slow", "print", start, CONFLICT_MESSAGE)).toBe(first);
  expect(start).toHaveBeenCalledTimes(1);
  receipts.clear();
});

it("deletes a settled receipt from its own timer, with no later request needed", async () => {
  vi.useFakeTimers();
  const receipts = new SettledReceipts<string>({ limit: 1, limitMessage: LIMIT_MESSAGE });
  const start = vi.fn(async () => "done");
  await receipts.run("a", "print", start, CONFLICT_MESSAGE);
  await settle();
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(EXPIRY_MS - 1);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
  await expect(receipts.run("b", "print", start, CONFLICT_MESSAGE)).resolves.toBe("done");
  receipts.clear();
});

it("does not keep the process alive for a pending expiry", async () => {
  const unref = vi.fn();
  const timeout = vi.spyOn(globalThis, "setTimeout").mockImplementation((() => ({
    unref,
  })) as unknown as typeof setTimeout);
  try {
    const { receipts } = harness();
    await receipts.run("a", "print", async () => "done", CONFLICT_MESSAGE);
    await settle();
    expect(timeout).toHaveBeenCalledWith(expect.any(Function), EXPIRY_MS);
    expect(unref).toHaveBeenCalledTimes(1);
  } finally {
    timeout.mockRestore();
  }
});

it("clear drops every receipt and cancels the expiry timers", async () => {
  vi.useFakeTimers();
  const { receipts } = harness(2);
  let finish: (value: string) => void = () => {};
  const start = vi.fn(async () => "done");
  await receipts.run("settled", "print", start, CONFLICT_MESSAGE);
  await settle();
  const pending = receipts.run(
    "pending",
    "print",
    () => new Promise<string>((resolve) => (finish = resolve)),
    CONFLICT_MESSAGE,
  );
  expect(vi.getTimerCount()).toBe(1);
  receipts.clear();
  expect(vi.getTimerCount()).toBe(0);
  // Both slots are free again, and a request cleared while in flight leaves nothing behind.
  await receipts.run("settled", "other", start, CONFLICT_MESSAGE);
  await receipts.run("pending", "other", start, CONFLICT_MESSAGE);
  await settle();
  const timers = vi.getTimerCount();
  finish("late");
  await expect(pending).resolves.toBe("late");
  await settle();
  expect(vi.getTimerCount()).toBe(timers);
  receipts.clear();
  expect(vi.getTimerCount()).toBe(0);
});

it("throws refusals synchronously from runOrThrow and still records a sync throw from start", async () => {
  const { receipts } = harness(1);
  const first = receipts.runOrThrow(
    "a",
    "print",
    () => {
      throw new Error("Synthetic start failure");
    },
    CONFLICT_MESSAGE,
  );
  await expect(first).rejects.toThrow("Synthetic start failure");
  expect(receipts.runOrThrow("a", "print", async () => "again", CONFLICT_MESSAGE)).toBe(first);
  expect(() => receipts.runOrThrow("a", "other", async () => "x", CONFLICT_MESSAGE)).toThrow(
    CONFLICT_MESSAGE,
  );
  expect(() => receipts.runOrThrow("b", "print", async () => "x", CONFLICT_MESSAGE)).toThrow(
    LIMIT_MESSAGE,
  );
});

it("delete drops one receipt so its id runs again and its slot is free", async () => {
  const { receipts } = harness(2);
  const start = vi.fn(async () => "done");
  await receipts.run("a", "print", start, CONFLICT_MESSAGE);
  await receipts.run("b", "print", start, CONFLICT_MESSAGE);
  await settle();
  receipts.delete("a");
  receipts.delete("missing");
  await expect(receipts.run("a", "other", start, CONFLICT_MESSAGE)).resolves.toBe("done");
  await receipts.run("b", "print", start, CONFLICT_MESSAGE);
  expect(start).toHaveBeenCalledTimes(3);
});
