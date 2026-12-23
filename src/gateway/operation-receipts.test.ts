import { describe, expect, it } from "vitest";
import { OperationReceipts } from "./operation-receipts.js";

const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("OperationReceipts", () => {
  it("replays a reused request ID with the same arguments and refuses different ones", async () => {
    const receipts = new OperationReceipts({ receipts: 8, perSession: 4 });
    let runs = 0;
    const first = receipts.start("owner:1", "fp", "s", true, () => ++runs);
    await expect(first).resolves.toBe(1);
    await expect(receipts.replay("owner:1", "fp", true)).resolves.toBe(1);
    expect(() => receipts.replay("owner:1", "other", true)).toThrow(
      "Request ID was reused with different arguments.",
    );
    expect(runs).toBe(1);
  });

  it("never records or replays private progress", async () => {
    const receipts = new OperationReceipts({ receipts: 8, perSession: 4 });
    await receipts.start("owner:1", "fp", "s", false, () => "progress");
    expect(receipts.replay("owner:1", "fp", false)).toBeUndefined();
    expect(receipts.replay("owner:1", "fp", true)).toBeUndefined();
  });

  it("limits pending operations per session and frees the slot when one settles", async () => {
    const receipts = new OperationReceipts({ receipts: 8, perSession: 2 });
    const gate = deferred();
    const a = receipts.start("o:a", "a", "s", true, () => gate.promise);
    receipts.start("o:b", "b", "s", true, () => gate.promise);
    expect(() => receipts.start("o:c", "c", "s", true, () => 0)).toThrow(
      "Too many pending operations.",
    );
    await expect(receipts.start("o:d", "d", "other", true, () => "ok")).resolves.toBe("ok");
    gate.resolve("done");
    await a;
    await Promise.resolve();
    await expect(receipts.start("o:e", "e", "s", true, () => "again")).resolves.toBe("again");
  });

  it("evicts only settled receipts when the history is full", async () => {
    const receipts = new OperationReceipts({ receipts: 2, perSession: 8 });
    const gate = deferred();
    receipts.start("o:1", "1", "s", true, () => gate.promise);
    receipts.start("o:2", "2", "s", true, () => gate.promise);
    expect(() => receipts.start("o:3", "3", "s", true, () => 3)).toThrow(
      "Request history is busy. Wait for pending operations.",
    );
    gate.resolve("done");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(receipts.start("o:3", "3", "s", true, () => 3)).resolves.toBe(3);
    expect(receipts.replay("o:1", "1", true)).toBeUndefined();
    await expect(receipts.replay("o:2", "2", true)).resolves.toBe("done");
  });

  it("records failures too, and forgets an owner's receipts or all of them", async () => {
    const receipts = new OperationReceipts({ receipts: 8, perSession: 8 });
    await expect(
      receipts.start("page-a:1", "fp", "s", true, () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(receipts.replay("page-a:1", "fp", true)).rejects.toThrow("boom");
    await receipts.start("page-b:1", "fp", "s", true, () => "b");
    receipts.forgetOwner("page-a");
    expect(receipts.replay("page-a:1", "fp", true)).toBeUndefined();
    expect(receipts.replay("page-b:1", "fp", true)).toBeDefined();
    receipts.clear();
    expect(receipts.replay("page-b:1", "fp", true)).toBeUndefined();
  });

  it("answers a lost reply from its receipt and fences an unknown ID without running it", async () => {
    const receipts = new OperationReceipts({ receipts: 2, perSession: 4 });
    const gate = deferred();
    receipts.start("o:sent", "fp", "s", true, () => gate.promise);
    const found = receipts.lookup("o:sent");
    if (!found || !("result" in found)) throw new Error("Expected a receipt");
    gate.resolve("done");
    await expect(found.result).resolves.toBe("done");
    expect(receipts.lookup("o:never")).toEqual({ missing: true });
    // A late arrival of the fenced request is refused, never run.
    expect(() => receipts.replay("o:never", "fp", true)).toThrow(
      "Request ID was reused with different arguments.",
    );
    const busy = new OperationReceipts({ receipts: 1, perSession: 4 });
    busy.start("o:a", "a", "s", true, () => new Promise(() => {}));
    expect(busy.lookup("o:b")).toBeUndefined();
  });
});
