import { describe, expect, it, vi } from "vitest";
import type { OwnerAddress } from "../bridge/index.js";
import { type Escalation, escalationSchema, type Reachability } from "../core/index.js";
import {
  attentionItemId,
  type EscalationDelivery,
  type EscalationItem,
  type EscalationRecord,
  EscalationRouter,
  type FactoryEscalationTask,
  factoryEscalationSource,
  type OwnerQueues,
  ownerDelivery,
} from "./escalation-router.js";

const SPEC_ID = "0b6f1c2e-6f4a-4d4e-9a51-0c1a2b3c4d5e";
const SPEC = `spec:${SPEC_ID}` as const;
const WORKFLOW = "wf-1";
const MINUTE = 60_000;

const item = (questionId: string, owner: OwnerAddress | null = SPEC) => ({
  kind: "question" as const,
  itemId: `${WORKFLOW}:${questionId}`,
  owner,
  repository: "/repo",
  question: {
    workflowId: WORKFLOW,
    workflow: "Build",
    questionId,
    task: "Task",
    question: "Which?",
  },
});

const attentionItem = (): EscalationItem => ({
  kind: "attention",
  itemId: `spec:${SPEC_ID}:attention`,
  owner: SPEC,
  repository: "/repo",
  specId: SPEC_ID,
  stage: "Needs attention",
  note: "Push failed.",
});

/** A workflow record held in memory: its open items and the escalations saved on it. */
function harness(deliver: EscalationDelivery, saved: Escalation[] = []) {
  let now = new Date("2026-12-18T10:00:00.000Z");
  const state: { items: EscalationItem[]; saved: Escalation[] } = { items: [], saved };
  const saves: Escalation[][] = [];
  const source = {
    records: (): EscalationRecord[] => [
      { recordId: WORKFLOW, items: state.items, saved: state.saved },
    ],
    save: (_id: string, escalations: readonly Escalation[]) => {
      // What the record writes must still read back (resume after restart).
      for (const entry of escalations) escalationSchema.parse(entry);
      state.saved = structuredClone([...escalations]);
      saves.push(state.saved);
    },
  };
  const router = new EscalationRouter(source, deliver, {
    now: () => now,
    every: () => () => {},
  });
  return {
    router,
    state,
    saves,
    advance: (minutes: number) => {
      now = new Date(now.getTime() + minutes * MINUTE);
    },
  };
}

/** Lets every delivery started so far settle and be recorded: each takes a few microtasks. */
const settled = async () => {
  for (let i = 0; i < 32; i++) await Promise.resolve();
};

describe("EscalationRouter", () => {
  it("hands off only the still-open Needs attention stop from the completed turn", async () => {
    const h = harness(async () => "reachable");
    const itemId = attentionItemId(SPEC_ID, "2026-12-18T10:00:00Z");
    h.state.items = [{ ...attentionItem(), itemId }];
    h.router.start();
    await settled();
    const note = { from: "code60", to: SPEC, key: `note:${itemId}` } as const;
    h.router.ownerTurnEnded({ ...note, key: `note:${SPEC}:attention:1` });
    expect(h.router.holderOf(itemId)?.holder).toBe(SPEC);
    h.router.ownerTurnEnded(note);
    h.router.ownerTurnEnded(note);
    await settled();
    expect(h.state.saved[0]?.history.map((entry) => entry.holder)).toEqual([SPEC, "relay"]);
    h.state.items = [];
    h.router.sweep();
    expect(h.state.saved).toEqual([]);
  });

  it("delivers at most once per holder: Work Owner, then Relay, then the person (REQ-4.1, REQ-4.3)", async () => {
    const deliver = vi.fn<EscalationDelivery>(async () => "reachable");
    const h = harness(deliver);
    h.state.items = [item("q1")];
    h.router.start();
    await settled();
    // Many sweeps and changes while the Work Owner holds it: one delivery.
    for (let i = 0; i < 5; i++) h.router.sweep();
    await settled();
    expect(deliver.mock.calls.map((call) => call[0])).toEqual([SPEC]);
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({ holder: SPEC, delivered: true });
    expect(h.state.saved).toMatchObject([{ holder: SPEC, delivered: true }]);
    // Past the Work Owner's window it moves to Relay, which gets it once.
    h.advance(10);
    h.router.sweep();
    h.router.sweep();
    await settled();
    expect(deliver.mock.calls.map((call) => call[0])).toEqual([SPEC, "relay"]);
    // Past Relay's window it reaches the person, who is never sent anything and never passed.
    h.advance(20);
    h.router.sweep();
    await settled();
    h.advance(600);
    h.router.sweep();
    await settled();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({ holder: null, movesAt: null });
    expect(h.state.saved[0]?.history.map((entry) => entry.why)).toEqual([
      "start",
      "timeout",
      "timeout",
    ]);
    h.router.stop();
  });

  it("moves on at once from an unreachable holder (REQ-4.4)", async () => {
    const results: Record<string, Reachability> = { [SPEC]: "unreachable", relay: "reachable" };
    const deliver = vi.fn<EscalationDelivery>(async (holder) => results[holder] ?? "unreachable");
    const h = harness(deliver);
    h.state.items = [item("q1")];
    h.router.start();
    await settled();
    await settled();
    expect(deliver.mock.calls.map((call) => call[0])).toEqual([SPEC, "relay"]);
    expect(h.state.saved).toMatchObject([
      { holder: "relay", delivered: true, history: [{ why: "start" }, { why: "unreachable" }] },
    ]);
    h.router.stop();
  });

  it("offers a busy holder again and keeps the step's time limit", async () => {
    let result: Reachability = "busy";
    const deliver = vi.fn<EscalationDelivery>(async () => result);
    const h = harness(deliver);
    h.state.items = [item("q1")];
    h.router.start();
    await settled();
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({ holder: SPEC, delivered: false });
    result = "reachable";
    h.router.sweep();
    await settled();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({ holder: SPEC, delivered: true });
    h.router.stop();
  });

  it("drops a settled item and the delivery still waiting for it (REQ-4.5)", async () => {
    let finish: (result: Reachability) => void = () => {};
    let current: (() => boolean) | undefined;
    const deliver = vi.fn<EscalationDelivery>(
      (_holder, _item, isCurrent) =>
        new Promise((resolve) => {
          current = isCurrent;
          finish = resolve;
        }),
    );
    const changes = vi.fn();
    const h = harness(deliver);
    h.router.onChange(changes);
    h.state.items = [item("q1")];
    h.router.start();
    await settled();
    expect(current?.()).toBe(true);
    // Answered while its delivery waits: the waiting delivery is no longer current.
    h.state.items = [];
    h.router.sweep();
    expect(current?.()).toBe(false);
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toBeUndefined();
    expect(h.state.saved).toEqual([]);
    finish("reachable");
    await settled();
    // Nothing is recorded for it afterwards, and no later step ever gets it.
    h.advance(60);
    h.router.sweep();
    await settled();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(h.state.saved).toEqual([]);
    expect(changes).toHaveBeenCalled();
    h.router.stop();
  });

  it("does not let a question still queued at the Work Owner hold up Relay (REQ-4.3)", async () => {
    const waiting: { holder: OwnerAddress; current: () => boolean }[] = [];
    // The Work Owner is in a long turn: its queued question is not sent yet.
    const deliver = vi.fn<EscalationDelivery>((holder, _item, current) => {
      waiting.push({ holder, current });
      return holder === "relay" ? Promise.resolve("reachable") : new Promise(() => {});
    });
    const h = harness(deliver);
    h.state.items = [item("q1")];
    h.router.start();
    await settled();
    expect(h.state.saved).toMatchObject([{ holder: SPEC, delivered: false }]);
    h.advance(10);
    h.router.sweep();
    await settled();
    expect(waiting.map((entry) => entry.holder)).toEqual([SPEC, "relay"]);
    // The Work Owner's copy is no longer current, so it is dropped before it is sent.
    expect(waiting[0]?.current()).toBe(false);
    expect(h.state.saved).toMatchObject([{ holder: "relay", delivered: true }]);
    h.router.stop();
  });

  it("offers a question again after a restart when its turn had not been sent", async () => {
    const first = harness(() => new Promise(() => {}));
    first.state.items = [item("q1")];
    first.router.start();
    await settled();
    first.router.stop();
    const saved = JSON.parse(JSON.stringify(first.state.saved)) as Escalation[];
    expect(saved).toMatchObject([{ holder: SPEC, delivered: false }]);
    const again = vi.fn<EscalationDelivery>(async () => "reachable");
    const second = harness(again, saved);
    second.state.items = [item("q1")];
    second.router.start();
    await settled();
    expect(again.mock.calls.map((call) => call[0])).toEqual([SPEC]);
    second.router.stop();
  });

  it("resumes from the saved holder after a restart, without delivering again", async () => {
    const deliver = vi.fn<EscalationDelivery>(async () => "reachable");
    const first = harness(deliver);
    first.state.items = [item("q1")];
    first.router.start();
    await settled();
    first.advance(10);
    first.router.sweep();
    await settled();
    first.router.stop();
    expect(deliver.mock.calls.map((call) => call[0])).toEqual([SPEC, "relay"]);
    // A new process reads the record back from disk.
    const saved = JSON.parse(JSON.stringify(first.state.saved)) as Escalation[];
    const again = vi.fn<EscalationDelivery>(async () => "reachable");
    const second = harness(again, saved);
    second.state.items = [item("q1")];
    second.router.start();
    await settled();
    expect(again).not.toHaveBeenCalled();
    expect(second.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({
      holder: "relay",
      delivered: true,
      movesAt: saved[0]?.movesAt,
    });
    second.router.stop();
  });

  it("moves an item on at once when its holder is released after delivery (REQ-4.4)", async () => {
    const deliver = vi.fn<EscalationDelivery>(async () => "reachable");
    const h = harness(deliver);
    h.state.items = [item("q1")];
    h.router.start();
    await settled();
    const changes = vi.fn();
    h.router.onChange(changes);
    // Releasing a holder that does not hold the item, or an item that is not open, does nothing.
    h.router.release(`${WORKFLOW}:q1`, "relay");
    h.router.release(`${WORKFLOW}:gone`, SPEC);
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({ holder: SPEC, delivered: true });
    expect(changes).not.toHaveBeenCalled();
    h.router.release(`${WORKFLOW}:q1`, SPEC);
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({ holder: "relay" });
    await settled();
    h.router.release(`${WORKFLOW}:q1`, "relay");
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({ holder: null, movesAt: null });
    expect(h.state.saved[0]?.history.map((entry) => entry.why)).toEqual([
      "start",
      "unreachable",
      "unreachable",
    ]);
    expect(deliver.mock.calls.map((call) => call[0])).toEqual([SPEC, "relay"]);
    h.router.stop();
  });

  it("starts an item with no recorded owner at the person and does nothing before start", async () => {
    const deliver = vi.fn<EscalationDelivery>(async () => "reachable");
    const h = harness(deliver);
    h.state.items = [item("q1", null)];
    h.router.sweep();
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toBeUndefined();
    h.router.start();
    await settled();
    expect(deliver).not.toHaveBeenCalled();
    expect(h.router.holderOf(`${WORKFLOW}:q1`)).toMatchObject({ holder: null });
    expect(h.router.escalationsFor(WORKFLOW)).toHaveLength(1);
    h.router.stop();
  });
});

describe("ownerDelivery", () => {
  const queues = () => {
    let reach: Reachability = "reachable";
    return {
      set: (next: Reachability) => {
        reach = next;
      },
      chat: vi.fn<OwnerQueues["chat"]>(async () => reach),
      conversation: vi.fn<OwnerQueues["conversation"]>(async () => "busy"),
      attention: vi.fn<OwnerQueues["attention"]>(async () => reach),
      relayCase: vi.fn<OwnerQueues["relayCase"]>(() => "unreachable"),
    };
  };

  it("sends each kind of owner a question through its own queue (REQ-7.1)", async () => {
    const q = queues();
    const deliver = ownerDelivery(q);
    const current = () => true;
    await expect(deliver(SPEC, item("q1"), current)).resolves.toBe("reachable");
    expect(q.chat).toHaveBeenLastCalledWith(
      { repository: "/repo", owner: { specId: SPEC.slice(5) } },
      item("q1").question,
      current,
    );
    // A chat that is gone, held, or whose project is not open, cannot be reached (REQ-4.4).
    q.set("unreachable");
    await expect(deliver("chat:run-1", item("q1"), current)).resolves.toBe("unreachable");
    expect(q.chat).toHaveBeenLastCalledWith(
      { repository: "/repo", owner: { chatId: "run-1" } },
      item("q1").question,
      current,
    );
    await expect(deliver("relay", item("q1"), current)).resolves.toBe("busy");
    await deliver("assistant:helper", item("q1"), current);
    expect(q.conversation.mock.calls.map((call) => call[0])).toEqual(["relay", "assistant:helper"]);
  });

  it("sends a Needs attention stop to its Work Owner as the Factory's note, then to Relay's case", async () => {
    const q = queues();
    const deliver = ownerDelivery(q);
    const current = () => true;
    const stop = attentionItem();
    await expect(deliver(SPEC, stop, current)).resolves.toBe("reachable");
    expect(q.attention).toHaveBeenCalledWith(
      "/repo",
      expect.objectContaining({ specId: SPEC_ID, stage: "Needs attention", note: "Push failed." }),
      current,
    );
    await expect(deliver("relay", stop, current)).resolves.toBe("unreachable");
    // Relay's limits are read for that spec's case (REQ-5.2).
    expect(q.relayCase.mock.calls).toEqual([[SPEC_ID]]);
    // Another spec's Work Owner never gets it.
    await expect(deliver("spec:11111111-2222-4333-8444-555555555555", stop, current)).resolves.toBe(
      "unreachable",
    );
    expect(q.attention).toHaveBeenCalledTimes(1);
  });
});

describe("factoryEscalationSource", () => {
  /** Factory tasks held in memory, saved the way the Factory store saves them. */
  const factory = (tasks: FactoryEscalationTask[]) => {
    const saves: (Escalation | undefined)[] = [];
    const source = factoryEscalationSource({
      tasks: () => tasks,
      save: async (_project, taskId, escalation) => {
        saves.push(escalation);
        const task = tasks.find((entry) => entry.taskId === taskId);
        if (!task) return;
        if (escalation) task.escalation = escalationSchema.parse(structuredClone(escalation));
        else delete task.escalation;
      },
    });
    return { source, saves };
  };
  const TASK = "6f1d2c3b-4a5e-4f60-8172-839405a6b7c8";
  const STOPPED = "2026-12-18T09:59:00.000Z";
  const LATER = "2026-12-18T10:30:00.000Z";

  it("starts a stop at the Work Owner, moves it on, resumes it after a restart and settles it", async () => {
    const tasks: FactoryEscalationTask[] = [
      {
        project: "/repo",
        taskId: TASK,
        specId: SPEC_ID,
        attention: { stage: "Needs attention", note: "Push failed.", since: STOPPED },
      },
    ];
    let now = new Date("2026-12-18T10:00:00.000Z");
    const deliver = vi.fn<EscalationDelivery>(async () => "reachable");
    const { source } = factory(tasks);
    const first = new EscalationRouter(source, deliver, { now: () => now, every: () => () => {} });
    first.start();
    await settled();
    const itemId = attentionItemId(SPEC_ID, STOPPED);
    expect(deliver.mock.calls.map((call) => [call[0], call[1].itemId])).toEqual([[SPEC, itemId]]);
    expect(tasks[0]?.escalation).toMatchObject({ itemId, holder: SPEC, delivered: true });
    // Past the Work Owner's window it moves to Relay.
    now = new Date(now.getTime() + 10 * MINUTE);
    first.sweep();
    await settled();
    expect(tasks[0]?.escalation).toMatchObject({ holder: "relay", delivered: true });
    first.stop();
    // A new process resumes at Relay without offering it again.
    const again = vi.fn<EscalationDelivery>(async () => "reachable");
    const restarted = factory(tasks);
    const second = new EscalationRouter(restarted.source, again, {
      now: () => now,
      every: () => () => {},
    });
    second.start();
    await settled();
    expect(again).not.toHaveBeenCalled();
    expect(second.holderOf(itemId)).toMatchObject({ holder: "relay" });
    // Continue moves the spec out of Needs attention: settled, and its escalation is removed.
    delete tasks[0]?.attention;
    second.sweep();
    await settled();
    expect(second.holderOf(itemId)).toBeUndefined();
    expect(tasks[0]?.escalation).toBeUndefined();
    expect(restarted.saves.at(-1)).toBeUndefined();
    now = new Date(now.getTime() + 60 * MINUTE);
    second.sweep();
    await settled();
    expect(again).not.toHaveBeenCalled();
    second.stop();
  });

  it("starts a later stop of the same spec at its Work Owner again, past an unsent delivery", async () => {
    const task: FactoryEscalationTask = {
      project: "/repo",
      taskId: TASK,
      specId: SPEC_ID,
      attention: { stage: "Needs attention", note: "Push failed.", since: STOPPED },
    };
    const offers: { itemId: string; current: () => boolean }[] = [];
    // The Work Owner's first note is never sent (a refused send keeps it queued).
    const deliver = vi.fn<EscalationDelivery>((_holder, routed, current) => {
      offers.push({ itemId: routed.itemId, current });
      return offers.length === 1 ? new Promise(() => {}) : Promise.resolve("reachable");
    });
    const { source } = factory([task]);
    const router = new EscalationRouter(source, deliver, { every: () => () => {} });
    router.start();
    await settled();
    // Continue, then it stops again before any sweep saw it leave.
    task.attention = { stage: "Needs attention", note: "Review failed.", since: LATER };
    router.sweep();
    await settled();
    expect(offers.map((offer) => offer.itemId)).toEqual([
      attentionItemId(SPEC_ID, STOPPED),
      attentionItemId(SPEC_ID, LATER),
    ]);
    // The first stop's queued note is no longer current, so it is never sent.
    expect(offers[0]?.current()).toBe(false);
    expect(task.escalation).toMatchObject({
      itemId: attentionItemId(SPEC_ID, LATER),
      holder: SPEC,
      delivered: true,
    });
    router.stop();
  });

  it("keeps its items while the database cannot be read", async () => {
    let readable = true;
    const tasks: FactoryEscalationTask[] = [
      {
        project: "/repo",
        taskId: TASK,
        specId: SPEC_ID,
        attention: { stage: "S", note: "", since: STOPPED },
      },
    ];
    const source = factoryEscalationSource({
      tasks: () => {
        if (!readable) throw new Error("No database is open.");
        return tasks;
      },
      save: async () => {},
    });
    const router = new EscalationRouter(source, async () => "reachable", {
      every: () => () => {},
    });
    router.start();
    await settled();
    readable = false;
    router.sweep();
    expect(router.holderOf(attentionItemId(SPEC_ID, STOPPED))).toMatchObject({ holder: SPEC });
    router.stop();
  });
});
