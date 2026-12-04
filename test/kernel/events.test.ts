import { describe, expect, it } from "vitest";
import { createEventStream, type EventDelivery } from "../../src/core/kernel/index.js";

interface TestEvent {
  seq: number;
  text: string;
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness() {
  const appends: { event: TestEvent; settle: ReturnType<typeof deferred> }[] = [];
  const delivered: { event: TestEvent; delivery: EventDelivery }[] = [];
  const errors: { message: string; phase: string }[] = [];
  const stream = createEventStream<TestEvent>({
    append(event) {
      const settle = deferred();
      appends.push({ event, settle });
      return settle.promise;
    },
    deliver: (event, delivery) => delivered.push({ event, delivery }),
    onError: (error, phase) => errors.push({ message: (error as Error).message, phase }),
  });
  const emit = (text: string) => stream.emit((seq) => ({ seq, text }));
  return { stream, emit, appends, delivered, errors };
}

describe("kernel contract: event stream (K8)", () => {
  it("numbers events, starts every append at once, and delivers only after each append in emit order", async () => {
    const { stream, emit, appends, delivered } = harness();
    expect(emit("a")).toEqual({ seq: 1, text: "a" });
    emit("b");
    emit("c");
    // Appends start immediately so the store can batch them.
    expect(appends.map(({ event }) => event.seq)).toEqual([1, 2, 3]);
    // The second append finishing first must not let it overtake the first.
    appends[1]?.settle.resolve();
    await expect.poll(() => delivered.length).toBe(0);
    appends[0]?.settle.resolve();
    await expect.poll(() => delivered.length).toBe(2);
    expect(delivered.map(({ event }) => event.text)).toEqual(["a", "b"]);
    appends[2]?.settle.resolve();
    await stream.drain();
    expect(delivered).toEqual([
      { event: { seq: 1, text: "a" }, delivery: { persisted: true } },
      { event: { seq: 2, text: "b" }, delivery: { persisted: true } },
      { event: { seq: 3, text: "c" }, delivery: { persisted: true } },
    ]);
  });

  it("still delivers an event whose append failed, flagged on the delivery and never in the event", async () => {
    const { stream, emit, appends, delivered, errors } = harness();
    emit("lost");
    emit("kept");
    appends[0]?.settle.reject(new Error("disk full"));
    appends[1]?.settle.resolve();
    await stream.drain();
    expect(delivered).toEqual([
      { event: { seq: 1, text: "lost" }, delivery: { persisted: false } },
      { event: { seq: 2, text: "kept" }, delivery: { persisted: true } },
    ]);
    expect(errors).toEqual([{ message: "disk full", phase: "append" }]);
  });

  it("keeps delivering after a throwing append, deliver or error reporter", async () => {
    const delivered: number[] = [];
    const phases: string[] = [];
    let calls = 0;
    const stream = createEventStream<{ seq: number }>({
      append() {
        calls += 1;
        if (calls === 1) throw new Error("synchronous append failure");
        return Promise.resolve();
      },
      deliver(event) {
        delivered.push(event.seq);
        if (event.seq === 2) throw new Error("subscriber failure");
      },
      onError(_error, phase) {
        phases.push(phase);
        throw new Error("reporter failure");
      },
    });
    stream.emit((seq) => ({ seq }));
    stream.emit((seq) => ({ seq }));
    stream.emit((seq) => ({ seq }));
    await stream.drain();
    expect(delivered).toEqual([1, 2, 3]);
    expect(phases).toEqual(["append", "deliver"]);
  });

  it("drains only what was emitted so far and resumes numbering after the ledger", async () => {
    const { stream, emit, appends, delivered } = harness();
    stream.resume(41);
    emit("first");
    let drained = false;
    const first = stream.drain().then(() => {
      drained = true;
    });
    emit("second");
    appends[0]?.settle.resolve();
    await first;
    expect(drained).toBe(true);
    expect(delivered.map(({ event }) => event.seq)).toEqual([42]);
    // A lower ledger position never rewinds numbering.
    stream.resume(3);
    emit("third");
    expect(appends.map(({ event }) => event.seq)).toEqual([42, 43, 44]);
    appends[1]?.settle.resolve();
    appends[2]?.settle.resolve();
    await stream.drain();
    expect(delivered.map(({ event }) => event.seq)).toEqual([42, 43, 44]);
  });
});
