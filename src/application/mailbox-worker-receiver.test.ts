import { describe, expect, it, vi } from "vitest";
import {
  type Orchestrator,
  type PromptSender,
  type RunEvent,
  type RunStatus,
  type RunView,
  SYSTEM,
} from "../core/index.js";
import type { MailReceiver } from "./mailbox.js";
import { workerMailReceiver } from "./mailbox-worker-receiver.js";
import type { MessageQueueState } from "./message-queue.js";
import { type WorkerMailHooks, WorkerMessages } from "./worker-messages.js";

const RUN = "worker-run";
const ADDRESS = `worker:${RUN}` as const;
const MAIL = "--- Mail (1) ---\nfrom relay: the base branch moved";
/** Stands in for the sender the wiring passes: automatic, labelled as mail from its sender. */
const sender: PromptSender = { channel: "update", from: SYSTEM, automatic: true };

function harness() {
  const view = { id: RUN, status: "running", turns: 1, stopping: false } as RunView;
  const orchestrator = {
    runs: () => [view],
    onChange: () => () => {},
    cancelTurn: vi.fn(() => true),
  } as unknown as Orchestrator;
  /** Every turn started, in order: who it was sent as and its text. */
  const turns: { as: "person" | PromptSender; text: string }[] = [];
  const start = (as: "person" | PromptSender, text: string) => {
    if (view.status !== "idle") throw new Error(`run is ${view.status}`);
    turns.push({ as, text });
    view.status = "running";
  };
  const queues = new Map<string, MessageQueueState>();
  const hooks = { turnEnded: vi.fn(), finished: vi.fn() } satisfies WorkerMailHooks;
  let tail: Promise<unknown> = Promise.resolve();
  const messages = new WorkerMessages({
    queues: () => queues,
    exclusive: <T>(_runId: string, operation: () => Promise<T>) => {
      const result = tail.then(operation);
      tail = result.catch(() => {});
      return result;
    },
    orchestrator: (runId) => (runId === RUN ? orchestrator : undefined),
    send: async (_runId, text) => start("person", text),
    sendMail: async (_runId, text, as) => start(as, text),
    mail: () => hooks,
    save: vi.fn(),
    changed: vi.fn(),
    closing: () => false,
  });
  const event = (body: object) =>
    messages.event(RUN, { runId: RUN, at: "2026-12-18T00:00:00Z", ...body } as RunEvent);
  return {
    view,
    orchestrator,
    messages,
    turns,
    hooks,
    receiver: () => workerMailReceiver({ worker: () => messages, sender }, ADDRESS),
    status(status: RunStatus) {
      view.status = status;
      event({ type: "status", status });
    },
    turnEnd: (stopReason = "end_turn") => event({ type: "turnEnd", turn: 1, stopReason }),
  };
}

/** The receiver of a worker that can take mail: neither gone nor unreachable. */
async function open(h: ReturnType<typeof harness>): Promise<MailReceiver> {
  const receiver = await h.receiver();
  if (typeof receiver === "string" || "unreachable" in receiver)
    throw new Error(`Expected a receiver, got ${JSON.stringify(receiver)}`);
  return receiver;
}

describe("worker mail receiver", () => {
  it("delivers mail between turns as an automatic turn, ahead of the human queue", async () => {
    const h = harness();
    await h.messages.reply(RUN, "From the person");
    // In a turn: the mail waits, and nothing is cancelled or steered.
    expect((await open(h)).free()).toBe(false);
    expect(h.turns).toEqual([]);

    // The mailbox looks again when the turn ends, as the wiring's kick does.
    let delivery: ReturnType<MailReceiver["deliver"]> | undefined;
    h.hooks.turnEnded.mockImplementationOnce(() => {
      void open(h).then((receiver) => {
        if (receiver.free()) delivery = receiver.deliver(MAIL);
      });
    });
    h.status("idle");
    expect(h.hooks.turnEnded).toHaveBeenCalledWith(RUN);
    await vi.waitFor(() => expect(h.turns).toHaveLength(1));
    // The mail took the free turn, labelled by its sender and not as the person's message.
    expect(h.turns).toEqual([{ as: sender, text: MAIL }]);
    const turn = await delivery;
    expect(turn?.accepted).toBe(true);
    const ended = vi.fn();
    void turn?.ended.then(ended);
    await Promise.resolve();
    expect(ended).not.toHaveBeenCalled();
    // While the mail's turn runs, the mailbox is held: one batch per turn.
    expect((await open(h)).free()).toBe(false);

    h.turnEnd();
    expect(await turn?.ended).toBe("ended");
    // The person's message follows at the next free turn.
    h.status("idle");
    await vi.waitFor(() => expect(h.turns).toHaveLength(2));
    expect(h.turns[1]).toEqual({ as: "person", text: "From the person" });
    expect(h.orchestrator.cancelTurn).not.toHaveBeenCalled();
  });

  it("never puts mail into a running turn", async () => {
    const h = harness();
    const turn = await (await open(h)).deliver(MAIL);
    expect(turn.accepted).toBe(false);
    expect(await turn.ended).toEqual({ failed: "The worker is not free" });
    expect(h.turns).toEqual([]);
    expect(h.orchestrator.cancelTurn).not.toHaveBeenCalled();
  });

  it("reports a failed turn when the person cancels the turn that carries the mail", async () => {
    const h = harness();
    h.status("idle");
    const turn = await (await open(h)).deliver(MAIL);
    expect(turn.accepted).toBe(true);
    h.turnEnd("cancelled");
    expect(await turn.ended).toEqual({ failed: "The worker's turn was cancelled" });
  });

  it("is unreachable while Stop holds the worker's queue or its owner cannot be used", async () => {
    const h = harness();
    await h.messages.reply(RUN, "Held by Stop");
    h.messages.hold(RUN);
    h.status("idle");
    expect(await h.receiver()).toEqual({
      unreachable: "The person stopped this worker; its messages are held",
    });
    expect(h.turns).toEqual([]);
    const closed = { unreachable: "The project is not open" };
    expect(await workerMailReceiver({ worker: () => closed, sender }, ADDRESS)).toEqual(closed);
  });

  it("is gone once the worker finished, and says so for its mailbox to be closed", async () => {
    const h = harness();
    h.status("idle");
    const turn = await (await open(h)).deliver(MAIL);
    expect(turn.accepted).toBe(true);
    // The worker ends for good in the turn that carried the mail: the mail was not delivered.
    h.status("failed");
    expect(await turn.ended).toEqual({ failed: "The worker finished" });
    expect(h.hooks.finished).toHaveBeenCalledWith(RUN);
    expect(await h.receiver()).toBe("gone");
    // A run no owner has any more is gone as well; a paused one only holds its mail.
    expect(await workerMailReceiver({ worker: () => "gone", sender }, ADDRESS)).toBe("gone");
    expect(await workerMailReceiver({ worker: () => h.messages, sender }, "worker:other")).toBe(
      "gone",
    );
    const paused = harness();
    paused.status("paused");
    expect(paused.hooks.finished).not.toHaveBeenCalled();
    expect((await open(paused)).free()).toBe(false);
  });

  it("serves only worker addresses", async () => {
    const h = harness();
    expect(await workerMailReceiver({ worker: () => h.messages, sender }, "relay")).toBe("unwired");
  });
});
