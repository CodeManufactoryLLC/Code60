import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../src/core/config.js";
import {
  createEventStream,
  EVENT_APPEND_GRACE_MS,
  type EventDelivery,
} from "../../src/core/kernel/index.js";
import { createOrchestrator } from "../../src/core/orchestrator.js";
import type { RunEvent, RunRecord } from "../../src/core/types.js";
import { kernelHarness } from "../support/kernel-harness.js";

interface Sample {
  seq: number;
  text: string;
}

function deferred() {
  let resolve = () => {};
  let reject = (_error: unknown) => {};
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup(lastSeq?: number) {
  const { clock } = kernelHarness();
  const appends: { event: Sample; settle: ReturnType<typeof deferred> }[] = [];
  const delivered: { event: Sample; persisted: boolean }[] = [];
  const failures: unknown[] = [];
  const stream = createEventStream<Sample>({
    clock,
    ...(lastSeq === undefined ? {} : { lastSeq }),
    append(event) {
      const settle = deferred();
      appends.push({ event, settle });
      return settle.promise;
    },
    deliver: (event, delivery) => delivered.push({ event, persisted: delivery.persisted }),
    appendFailed: (error) => failures.push(error),
  });
  const emit = (text: string) => stream.emit((seq) => ({ seq, text }));
  return { clock, appends, delivered, failures, stream, emit };
}

describe("kernel contract: event stream (K8)", () => {
  it("stamps per-run sequence numbers and delivers only after the ledger append, in emit order", async () => {
    const { appends, delivered, stream, emit } = setup();
    expect(emit("a")).toEqual({ seq: 1, text: "a" });
    emit("b");
    emit("c");
    expect(appends.map((entry) => entry.event.seq)).toEqual([1, 2, 3]);
    expect(delivered).toEqual([]);

    // A later append that finishes first never overtakes an earlier event.
    appends[1]?.settle.resolve();
    appends[2]?.settle.resolve();
    await Promise.resolve();
    expect(delivered).toEqual([]);
    appends[0]?.settle.resolve();
    await stream.drained();
    expect(delivered).toEqual([
      { event: { seq: 1, text: "a" }, persisted: true },
      { event: { seq: 2, text: "b" }, persisted: true },
      { event: { seq: 3, text: "c" }, persisted: true },
    ]);
  });

  it("marks the delivery, never the event, when the append fails or outlasts the grace period", async () => {
    const { clock, appends, delivered, failures, stream, emit } = setup();
    emit("lost");
    appends[0]?.settle.reject(new Error("disk full"));
    await stream.drained();
    expect(delivered).toEqual([{ event: { seq: 1, text: "lost" }, persisted: false }]);
    expect((failures[0] as Error).message).toBe("disk full");

    emit("slow");
    emit("behind");
    await clock.advance(EVENT_APPEND_GRACE_MS - 1);
    expect(delivered).toHaveLength(1);
    await clock.advance(1);
    await stream.drained();
    expect(delivered.slice(1)).toEqual([
      { event: { seq: 2, text: "slow" }, persisted: false },
      { event: { seq: 3, text: "behind" }, persisted: false },
    ]);
    // The late append changes nothing that was already delivered.
    appends[1]?.settle.resolve();
    appends[2]?.settle.resolve();
    await Promise.resolve();
    expect(delivered).toHaveLength(3);
    expect(failures).toHaveLength(1);
  });

  it("keeps delivering after a throwing subscriber, reporter or synchronous append", async () => {
    const { clock } = kernelHarness();
    const seen: number[] = [];
    let calls = 0;
    const stream = createEventStream<Sample>({
      clock,
      append() {
        calls += 1;
        if (calls === 1) throw new Error("append threw");
        return Promise.resolve();
      },
      deliver(event) {
        seen.push(event.seq);
        if (event.seq === 1) throw new Error("subscriber failed");
      },
      appendFailed() {
        throw new Error("reporter failed");
      },
    });
    stream.emit((seq) => ({ seq, text: "a" }));
    stream.emit((seq) => ({ seq, text: "b" }));
    await stream.drained();
    expect(seen).toEqual([1, 2]);
  });

  it("delivers an event emitted by a subscriber after the one being delivered", async () => {
    const { clock } = kernelHarness();
    const seen: string[] = [];
    const stream = createEventStream<Sample>({
      clock,
      append: () => Promise.resolve(),
      deliver(event) {
        seen.push(event.text);
        if (event.text === "first") stream.emit((seq) => ({ seq, text: "nested" }));
      },
      appendFailed() {},
    });
    stream.emit((seq) => ({ seq, text: "first" }));
    stream.emit((seq) => ({ seq, text: "second" }));
    await stream.drained();
    // The nested event was emitted during that drain; a second one covers it.
    await stream.drained();
    expect(seen).toEqual(["first", "second", "nested"]);
  });

  it("continues after the last saved sequence number and resolves drained at once when idle", async () => {
    const { appends, stream, emit } = setup(41);
    await stream.drained();
    expect(emit("next").seq).toBe(42);
    const drained = stream.drained();
    // Events emitted after the call do not hold it back.
    emit("later");
    appends[0]?.settle.resolve();
    await drained;
  });
});

describe("kernel contract: run events on the stream", () => {
  const options = {
    mode: "interactive" as const,
    agents: [{ name: "claude", config: { command: ["claude", "acp"] as const } }],
    base: "c0ffee",
    repoDir: "/repo",
    worktreeRoot: "/worktrees",
    turnTimeoutMs: 30_000,
    maxParallel: 1,
    policy: DEFAULT_CONFIG.permissions,
  };

  it("resolves orchestrator methods only after their events were delivered, with saved copies identical", async () => {
    const { agents, git, clock, processes, store } = kernelHarness();
    const orchestrator = await createOrchestrator(
      { agents, git, store, clock, processes, ownerPid: 500 },
      { ...options, prompt: "Do it" },
    );
    const live: { event: RunEvent; delivery: EventDelivery }[] = [];
    orchestrator.onEvent((event, delivery) => live.push({ event, delivery }));
    orchestrator.start();
    const [run] = orchestrator.runs();
    await expect.poll(() => orchestrator.runs()[0]?.status).toBe("idle");
    await orchestrator.reply(run?.id ?? "", "Again");
    expect(live.some(({ event }) => event.type === "prompt" && event.text === "Again")).toBe(true);
    await orchestrator.shutdown();
    await orchestrator.done;

    expect(live.every(({ delivery }) => delivery.persisted)).toBe(true);
    const saved = await store.readEvents(run?.id ?? "");
    // The "queued" event precedes any listener; every later one arrives once, in order.
    expect(saved.map((event) => event.seq)).toEqual(saved.map((_, index) => index + 1));
    expect(live.map(({ event }) => JSON.stringify(event))).toEqual(
      saved.slice(1).map((event) => JSON.stringify(event)),
    );
    expect(live.at(-1)?.event).toMatchObject({ type: "status", status: "finished" });
  });

  it("resumes a cursor read after a restart: a recovered run continues its sequence numbers", async () => {
    const { agents, git, clock, processes, store } = kernelHarness();
    const record: RunRecord = {
      id: "20261102-120000-abcdef",
      agent: "claude",
      status: "interrupted",
      firstPrompt: "Earlier",
      turns: 1,
      base: null,
      branch: null,
      worktree: "/repo",
      ownerPid: 499,
      acpSessionId: "saved-session",
      startedAt: "2026-11-02T12:00:00.000Z",
    };
    await store.save(record);
    // Two events from before sequence numbers existed, then one stamped event.
    const at = "2026-11-02T12:00:00.000Z";
    await store.appendEvent({ runId: record.id, at, type: "status", status: "running" });
    await store.appendEvent({ runId: record.id, at, type: "message", text: "old" });
    await store.appendEvent({ runId: record.id, at, seq: 7, type: "message", text: "stamped" });
    const before = await store.eventsAfter(record.id, 0);
    expect(before.cursor).toBe(7);

    const orchestrator = await createOrchestrator(
      { agents, git, store, clock, processes, ownerPid: 500 },
      { ...options, recovery: record },
    );
    await expect(orchestrator.restore(record.id)).resolves.toEqual({ type: "restored" });
    const after = await store.eventsAfter(record.id, before.cursor);
    expect(after.events.length).toBeGreaterThan(0);
    expect(after.events.map((event) => event.seq)).toEqual(
      after.events.map((_, index) => before.cursor + 1 + index),
    );
    expect(after.cursor).toBe(before.cursor + after.events.length);
    await orchestrator.shutdown();
  });
});
