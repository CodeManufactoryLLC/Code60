import { describe, expect, it, vi } from "vitest";
import type { Orchestrator, RunView } from "../core/index.js";
import type { MessageQueueState } from "./message-queue.js";
import { WorkerMessages } from "./worker-messages.js";

function harness() {
  const view = { id: "worker", status: "running", turns: 1, stopping: false } as RunView;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const orchestrator = {
    runs: () => [view],
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    cancelTurn: vi.fn(() => true),
  } as unknown as Orchestrator;
  const sent: string[] = [];
  let failure: Error | undefined;
  const send = vi.fn(async (_runId: string, text: string) => {
    if (failure) throw failure;
    if (view.status !== "idle") throw new Error(`run worker is ${view.status}`);
    sent.push(text);
    view.status = "running";
  });
  const queues = new Map<string, MessageQueueState>();
  const save = vi.fn();
  let tail: Promise<unknown> = Promise.resolve();
  const messages = new WorkerMessages({
    queues: () => queues,
    exclusive: <T>(_runId: string, operation: () => Promise<T>) => {
      const result = tail.then(operation);
      tail = result.catch(() => {});
      return result;
    },
    orchestrator: () => orchestrator,
    send,
    save,
    changed: vi.fn(),
    closing: () => false,
  });
  const idle = () => {
    view.status = "idle";
    changed();
    messages.drain("worker");
  };
  const queued = () => queues.get("worker")?.queue ?? [];
  return {
    view,
    orchestrator,
    messages,
    sent,
    send,
    save,
    idle,
    queued,
    queues,
    fail: (error?: Error) => {
      failure = error;
    },
    settled: () => tail,
  };
}

describe("worker reply queue", () => {
  it("queues replies during a turn and sends one per turn, in order, when the worker is idle", async () => {
    const h = harness();
    await h.messages.reply("worker", "one");
    await h.messages.reply("worker", "two", "queue");
    expect(h.queued().map((item) => [item.text, item.state])).toEqual([
      ["one", "waiting"],
      ["two", "waiting"],
    ]);
    expect(h.sent).toEqual([]);
    expect(h.save).toHaveBeenCalled();
    h.idle();
    await vi.waitFor(() => expect(h.sent).toEqual(["one"]));
    expect(h.queued().map((item) => item.text)).toEqual(["two"]);
    h.idle();
    await vi.waitFor(() => expect(h.sent).toEqual(["one", "two"]));
    expect(h.queues.has("worker")).toBe(false);
    // An idle worker gets a reply straight away.
    h.view.status = "idle";
    await h.messages.reply("worker", "three");
    expect(h.sent).toEqual(["one", "two", "three"]);
  });

  it("holds after Stop, keeps a failed reply at the head, and retries it on resume", async () => {
    const h = harness();
    await h.messages.reply("worker", "one");
    await h.messages.reply("worker", "two");
    h.messages.hold("worker");
    h.idle();
    await h.settled();
    expect(h.sent).toEqual([]);
    expect(h.queued().map((item) => item.state)).toEqual(["held", "held"]);
    h.fail(new Error("Provider disabled"));
    await h.messages.queueAction({ type: "resume-queue", id: "worker" });
    await vi.waitFor(() => expect(h.queued()[0]?.state).toBe("failed"));
    expect(h.queued().map((item) => [item.text, item.state, item.error])).toEqual([
      ["one", "failed", "Provider disabled"],
      ["two", "held", undefined],
    ]);
    h.fail();
    await h.messages.queueAction({ type: "resume-queue", id: "worker" });
    await vi.waitFor(() => expect(h.sent).toEqual(["one"]));
  });

  it("puts a reply back, still waiting, when the orchestrator took the idle turn first", async () => {
    const h = harness();
    await h.messages.reply("worker", "human");
    h.view.status = "idle";
    h.send.mockImplementationOnce(async () => {
      h.view.status = "running";
      throw new Error("run worker is running; you can reply only to an idle run");
    });
    h.messages.drain("worker");
    await h.settled();
    await vi.waitFor(() => expect(h.queued()[0]?.state).toBe("waiting"));
    h.idle();
    await vi.waitFor(() => expect(h.sent).toEqual(["human"]));
  });

  it("edits, removes and clears queued replies", async () => {
    const h = harness();
    for (const text of ["a", "b", "c"]) await h.messages.reply("worker", text);
    const [a, b] = h.queued();
    if (!a || !b) throw new Error("Missing queued replies");
    expect(
      await h.messages.queueAction({ type: "edit-queued", id: "worker", itemId: b.id }),
    ).toMatchObject({ type: "queue-edited", item: { text: "b" } });
    await h.messages.queueAction({ type: "remove-queued", id: "worker", itemId: a.id });
    expect(h.queued().map((item) => item.text)).toEqual(["c"]);
    await expect(
      h.messages.queueAction({ type: "remove-queued", id: "worker", itemId: a.id }),
    ).rejects.toThrow("no longer in the queue");
    await h.messages.queueAction({ type: "clear-queue", id: "worker" });
    expect(h.queues.has("worker")).toBe(false);
  });

  it("Send now cancels the turn, waits for idle, sends, and keeps the queue behind it", async () => {
    const h = harness();
    await h.messages.reply("worker", "later");
    const now = h.messages.reply("worker", "now", "interrupt");
    await vi.waitFor(() => expect(h.orchestrator.cancelTurn).toHaveBeenCalledWith("worker"));
    await expect(h.messages.reply("worker", "also", "interrupt")).rejects.toThrow(
      "Send now is already stopping the current turn",
    );
    h.view.status = "idle";
    h.idle();
    await now;
    expect(h.sent).toEqual(["now"]);
    expect(h.queued().map((item) => [item.text, item.state])).toEqual([["later", "waiting"]]);
    h.idle();
    await vi.waitFor(() => expect(h.sent).toEqual(["now", "later"]));
  });

  it("sends a queued reply now, and fails clearly when the turn never stops", async () => {
    const h = harness();
    await h.messages.reply("worker", "first");
    await h.messages.reply("worker", "urgent");
    const urgent = h.queued()[1];
    if (!urgent) throw new Error("Missing queued reply");
    const now = h.messages.queueAction({
      type: "send-queued-now",
      id: "worker",
      itemId: urgent.id,
    });
    await vi.waitFor(() => expect(h.orchestrator.cancelTurn).toHaveBeenCalled());
    h.idle();
    await now;
    expect(h.sent[0]).toBe("urgent");
    expect(h.queued().map((item) => item.text)).toEqual(["first"]);

    const slow = new WorkerMessages({
      queues: () => new Map(),
      exclusive: (_runId, operation) => operation(),
      orchestrator: () => h.orchestrator,
      send: h.send,
      save: vi.fn(),
      changed: vi.fn(),
      closing: () => false,
      interruptTimeoutMs: 1,
    });
    h.view.status = "running";
    await expect(slow.reply("worker", "never", "interrupt")).rejects.toThrow("did not stop within");
    expect(h.sent).not.toContain("never");
  });
});
