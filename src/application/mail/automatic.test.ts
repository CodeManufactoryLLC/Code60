import { describe, expect, it, vi } from "vitest";
import type { MailRouteId, OwnerAddress } from "../../bridge/index.js";
import {
  AutomaticMail,
  type AutomaticMailOptions,
  type MailboxPort,
  type PortMailBatch,
  type PortMailPost,
  type PortMailRecord,
  type PortMailState,
} from "./automatic.js";
import { registerWorkerFrames } from "./frames.js";

const SPEC: OwnerAddress = "spec:0b6f7f5e-2c1a-4c1e-9b7a-3f1d2e4c5a6b";
const CHAT: OwnerAddress = "chat:run-1";
const RELAY: OwnerAddress = "relay";

/**
 * A fake of Part 3's mailbox store: rows in acceptance order, one batch per mailbox at a time,
 * open sender keys answered with the open row, and `recover` putting in-turn rows back as
 * possible repeats. Its rows outlive an `AutomaticMail`, as a stored mailbox outlives a restart.
 */
class FakeMailbox implements MailboxPort {
  rows: PortMailRecord[] = [];
  private seq = 0;
  private batches = 0;

  insert(post: PortMailPost): PortMailRecord {
    const open = this.rows.find(
      (row) =>
        post.key !== undefined &&
        row.key === post.key &&
        ["waiting", "in_turn", "delivered"].includes(row.state),
    );
    if (open) return structuredClone(open);
    this.seq += 1;
    const row: PortMailRecord = {
      ...structuredClone(post),
      id: `mail-${this.seq}`,
      acceptedAt: new Date(0).toISOString(),
      seq: this.seq,
      state: "waiting",
      tries: 0,
      repeat: false,
    };
    this.rows.push(row);
    return structuredClone(row);
  }
  list(to: OwnerAddress, states?: readonly PortMailState[]): PortMailRecord[] {
    return this.rows
      .filter((row) => row.to === to && (!states || states.includes(row.state)))
      .map((row) => structuredClone(row));
  }
  takeBatch(to: OwnerAddress, ids: readonly string[]): PortMailBatch | undefined {
    if (this.rows.some((row) => row.to === to && row.state === "in_turn")) return undefined;
    const rows = ids.map((id) => this.rows.find((row) => row.id === id && row.state === "waiting"));
    if (!rows.length || rows.some((row) => !row)) return undefined;
    this.batches += 1;
    const id = `batch-${this.batches}`;
    for (const row of rows as PortMailRecord[]) {
      row.state = "in_turn";
      row.batchId = id;
    }
    return { id, to, rows: (rows as PortMailRecord[]).map((row) => structuredClone(row)) };
  }
  markDelivered(batchId: string): PortMailRecord[] {
    return this.batch(batchId).map((row) => {
      row.state = "delivered";
      delete row.batchId;
      return structuredClone(row);
    });
  }
  returnBatch(batchId: string, _reason: string): PortMailRecord[] {
    return this.batch(batchId).map((row) => {
      row.state = "waiting";
      row.tries += 1;
      delete row.batchId;
      return structuredClone(row);
    });
  }
  settle(target: string | { from: string; key: string }): PortMailRecord[] {
    const row = this.rows.find((row) =>
      typeof target === "string" ? row.id === target : row.key === target.key,
    );
    if (!row) return [];
    row.state = "settled";
    return [structuredClone(row)];
  }
  /** After a restart: in-turn rows wait again, marked as possible repeats. */
  recover(): void {
    for (const row of this.rows)
      if (row.state === "in_turn") {
        row.state = "waiting";
        row.repeat = true;
        delete row.batchId;
      }
  }
  state(id: string): PortMailState | undefined {
    return this.rows.find((row) => row.id === id)?.state;
  }
  private batch(batchId: string): PortMailRecord[] {
    return this.rows.filter((row) => row.batchId === batchId && row.state === "in_turn");
  }
}

function setup(options: AutomaticMailOptions = {}) {
  const port = new FakeMailbox();
  const outcomes: { id: string; outcome: string }[] = [];
  const mail = new AutomaticMail(port, {
    outcome: ({ mail, outcome }) => outcomes.push({ id: mail.id, outcome }),
    ...options,
  });
  return { port, mail, outcomes };
}

/** Delivers every turn the mailbox gives, in order, and returns each turn's route and text. */
async function drain(mail: AutomaticMail, to: OwnerAddress) {
  const turns: { route: MailRouteId; text: string }[] = [];
  for (let turn = await mail.nextTurn(to); turn; turn = await mail.nextTurn(to)) {
    turns.push({ route: turn.route, text: turn.text });
    await mail.finish(turn.batchId, { delivered: true });
  }
  return turns;
}

describe("postAutomatic", () => {
  it("posts with the route's kind and trust, and saves re-checks and effects as data", async () => {
    const { port, mail } = setup();
    const id = await mail.postAutomatic("spec.gate-request", SPEC, {
      text: "write the design",
      recheck: { name: "gate", args: { specId: "s", stage: "design", revision: 2 } },
      delivered: [{ name: "activity.received" }],
    });
    expect(port.rows[0]).toMatchObject({
      id,
      from: "code60",
      to: SPEC,
      kind: "request",
      trust: "act",
      automatic: {
        route: "spec.gate-request",
        recheck: { name: "gate", args: { specId: "s", stage: "design", revision: 2 } },
        delivered: [{ name: "activity.received" }],
      },
    });
    await mail.postAutomatic("relay.brief", RELAY, { text: "brief" });
    expect(port.rows[1]).toMatchObject({ kind: "notice", trust: "data" });
  });

  it("refuses a route that never goes to that kind of conversation, and arguments that are not JSON", async () => {
    const { mail } = setup();
    await expect(mail.postAutomatic("spec.decision", RELAY, { text: "x" })).rejects.toThrow(
      "does not go to relay",
    );
    await expect(mail.postAutomatic("relay.brief", CHAT, { text: "x" })).rejects.toThrow();
    await expect(mail.postAutomatic("worker.updates", CHAT, { text: " " })).rejects.toThrow(
      "no text",
    );
    await expect(
      mail.postAutomatic("plan.accepted", CHAT, {
        text: "x",
        recheck: { name: "plan-accepted", args: { at: new Date() } as never },
      }),
    ).rejects.toThrow("not JSON");
  });

  it("posts once when the same key is posted twice while the first is open", async () => {
    const { port, mail } = setup();
    const first = await mail.postAutomatic("schedule.run", CHAT, { text: "runs", key: "m:1" });
    const second = await mail.postAutomatic("schedule.run", CHAT, { text: "runs", key: "m:1" });
    expect(second).toBe(first);
    expect(port.rows).toHaveLength(1);
  });
});

describe("order and grouping", () => {
  it("keeps a Work Owner's order: decisions, build questions, gate requests, then notes and Relay", async () => {
    const { mail } = setup();
    for (const [route, text] of [
      ["spec.relay-message", "relay"],
      ["spec.factory-note", "note"],
      ["schedule.run", "runs"],
      ["worker.updates", "update"],
      ["spec.gate-request", "gate"],
      ["spec.build-question", "question"],
      ["spec.decision", "decision"],
    ] as const)
      await mail.postAutomatic(route, SPEC, { text, taskId: "t" });
    expect((await drain(mail, SPEC)).map((turn) => turn.route)).toEqual([
      "spec.decision",
      "spec.build-question",
      "spec.gate-request",
      "spec.relay-message",
      "spec.factory-note",
      "worker.updates",
      "schedule.run",
    ]);
  });

  it("keeps Relay's order: plans, feedback, worker results, schedule runs, then the system lane", async () => {
    const { mail } = setup();
    for (const [route, text] of [
      ["relay.brief", "brief"],
      ["spec.build-question", "question"],
      ["schedule.run", "runs"],
      ["worker.updates", "update"],
      ["review.feedback", "feedback"],
      ["plan.accepted", "plan"],
    ] as const)
      await mail.postAutomatic(route, RELAY, { text, taskId: "t" });
    expect((await drain(mail, RELAY)).map((turn) => turn.route)).toEqual([
      "plan.accepted",
      "review.feedback",
      "worker.updates",
      "schedule.run",
      "relay.brief",
      "spec.build-question",
    ]);
  });

  it("goes after a person's queued message", async () => {
    const { mail } = setup();
    await mail.postAutomatic("spec.decision", SPEC, { text: "decision" });
    expect(await mail.nextTurn(SPEC, { personWaiting: true })).toBeUndefined();
    expect((await mail.nextTurn(SPEC))?.route).toBe("spec.decision");
  });

  it("joins worker updates and stalls of one task into one framed turn, and sends the rest alone", async () => {
    const { mail } = setup();
    registerWorkerFrames(mail);
    await mail.postAutomatic("worker.updates", RELAY, { text: "- a", taskId: "t1" });
    await mail.postAutomatic("worker.updates", RELAY, { text: "- b", taskId: "t2" });
    await mail.postAutomatic("worker.stall", RELAY, { text: "- c", taskId: "t1" });
    await mail.postAutomatic("plan.accepted", RELAY, { text: "plan one" });
    await mail.postAutomatic("plan.accepted", RELAY, { text: "plan two" });
    const turns = await drain(mail, RELAY);
    expect(turns.map((turn) => turn.text)).toEqual([
      "plan one",
      "plan two",
      "Worker results for originating task t1. Target labels are authoritative provenance, not completion proof.\n- a\n- c",
      "Worker results for originating task t2. Target labels are authoritative provenance, not completion proof.\n- b",
    ]);
  });

  it("carries at most the route's limit in one turn", async () => {
    const { mail } = setup();
    for (let index = 0; index < 23; index += 1)
      await mail.postAutomatic("worker.updates", CHAT, { text: `- ${index}`, taskId: "t" });
    const first = await mail.nextTurn(CHAT);
    expect(first?.mailIds).toHaveLength(20);
    if (!first) throw new Error("no turn");
    await mail.finish(first.batchId, { delivered: true });
    expect((await mail.nextTurn(CHAT))?.mailIds).toHaveLength(3);
  });

  it("builds the turn's sender from the route table", async () => {
    const { mail } = setup();
    await mail.postAutomatic("worker.updates", CHAT, { text: "- a", taskId: "t1" });
    const turn = await mail.nextTurn(CHAT);
    expect(turn?.sender).toMatchObject({
      channel: "worker-update",
      automatic: true,
      part: { promptId: "worker.updates.project", authority: "data-only" },
      trace: { taskId: "t1" },
    });
  });
});

describe("re-checks", () => {
  it.each([
    ["gate", "spec.gate-request", SPEC],
    ["debug-case-open", "relay.brief", RELAY],
    ["plan-accepted", "plan.accepted", CHAT],
    ["feedback-pending", "review.feedback", CHAT],
  ] as const)(
    "drops a stale message by its %s re-check, recorded as dropped",
    async (name, route, to) => {
      const { port, mail, outcomes } = setup();
      const effect = vi.fn();
      mail.registerEffect("activity.received", effect);
      let holds = true;
      mail.registerRecheck(name, (args) => holds && (args as { id: string }).id === "x");
      const stale = await mail.postAutomatic(route, to, {
        text: "stale",
        recheck: { name, args: { id: "x" } },
        delivered: [{ name: "activity.received" }],
        failed: [{ name: "activity.received" }],
      });
      holds = false;
      expect(await mail.nextTurn(to)).toBeUndefined();
      expect(port.state(stale)).toBe("settled");
      expect(outcomes).toEqual([{ id: stale, outcome: "dropped" }]);
      expect(effect).not.toHaveBeenCalled();
    },
  );

  it("runs the re-check just before the turn, and a throwing re-check counts as stale", async () => {
    const { mail, outcomes } = setup();
    const recheck = vi.fn(() => true);
    mail.registerRecheck("gate", recheck);
    mail.registerRecheck("debug-case-open", () => {
      throw new Error("case store gone");
    });
    await mail.postAutomatic("relay.brief", RELAY, {
      text: "brief",
      recheck: { name: "debug-case-open" },
    });
    await mail.postAutomatic("spec.gate-request", SPEC, {
      text: "gate",
      recheck: { name: "gate" },
    });
    expect(recheck).not.toHaveBeenCalled();
    expect((await mail.nextTurn(SPEC))?.text).toBe("gate");
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(await mail.nextTurn(RELAY)).toBeUndefined();
    expect(outcomes.map((entry) => entry.outcome)).toEqual(["dropped"]);
  });

  it("keeps a message waiting when its re-check is not registered yet", async () => {
    const warn = vi.fn();
    const { port, mail } = setup({ warn });
    const id = await mail.postAutomatic("spec.gate-request", SPEC, {
      text: "gate",
      recheck: { name: "gate" },
    });
    await mail.postAutomatic("spec.factory-note", SPEC, { text: "note" });
    expect((await mail.nextTurn(SPEC))?.text).toBe("note");
    expect(port.state(id)).toBe("waiting");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("No re-check named gate"));
  });

  it("drops a stale member of a joined turn and carries the rest", async () => {
    const { mail } = setup();
    mail.registerRecheck("feedback-pending", (args) => args === "live");
    await mail.postAutomatic("worker.updates", CHAT, { text: "- a", taskId: "t" });
    await mail.postAutomatic("worker.updates", CHAT, {
      text: "- b",
      taskId: "t",
      recheck: { name: "feedback-pending", args: "gone" },
    });
    await mail.postAutomatic("worker.updates", CHAT, { text: "- c", taskId: "t" });
    expect((await mail.nextTurn(CHAT))?.text).toBe("- a\n\n- c");
  });
});

describe("before-turn hooks and effects", () => {
  it("runs effects only once delivery is reported, with their saved arguments", async () => {
    const { mail } = setup();
    const calls: string[] = [];
    mail.registerBeforeTurn("plan.running", (args) => calls.push(`before ${String(args)}`));
    mail.registerEffect("schedules.delivered", (args, { outcome }) =>
      calls.push(`${outcome} ${String(args)}`),
    );
    mail.registerEffect("plan.failed", () => calls.push("failed"));
    await mail.postAutomatic("schedule.run", CHAT, {
      text: "runs",
      before: [{ name: "plan.running", args: "p1" }],
      delivered: [{ name: "schedules.delivered", args: "d1" }],
      failed: [{ name: "plan.failed" }],
    });
    const turn = await mail.nextTurn(CHAT);
    expect(calls).toEqual(["before p1"]);
    if (!turn) throw new Error("no turn");
    await mail.finish(turn.batchId, { delivered: true });
    expect(calls).toEqual(["before p1", "delivered d1"]);
  });

  it("runs failure effects only once every try is used, and none while tries remain", async () => {
    const { port, mail, outcomes } = setup({ tries: 2 });
    const delivered = vi.fn();
    const failed = vi.fn();
    mail.registerEffect("plan.running", delivered);
    mail.registerEffect("plan.failed", failed);
    const id = await mail.postAutomatic("plan.accepted", CHAT, {
      text: "plan",
      delivered: [{ name: "plan.running" }],
      failed: [{ name: "plan.failed", args: { planId: "p" } }],
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const turn = await mail.nextTurn(CHAT);
      if (!turn) throw new Error("no turn");
      if (attempt === 0) expect(failed).not.toHaveBeenCalled();
      await mail.finish(turn.batchId, { delivered: false, reason: "refused" });
    }
    expect(failed).toHaveBeenCalledWith(
      { planId: "p" },
      expect.objectContaining({ outcome: "failed" }),
    );
    expect(delivered).not.toHaveBeenCalled();
    expect(outcomes).toEqual([{ id, outcome: "failed" }]);
    // Spent mail is the mailbox's to escalate; it starts no more turns here.
    expect(await mail.nextTurn(CHAT)).toBeUndefined();
    expect(port.state(id)).toBe("waiting");
  });

  it("returns the batch when a before-turn hook throws, so no turn starts", async () => {
    const warn = vi.fn();
    const { port, mail } = setup({ warn });
    mail.registerBeforeTurn("plan.running", () => {
      throw new Error("plan store busy");
    });
    const id = await mail.postAutomatic("plan.accepted", CHAT, {
      text: "plan",
      before: [{ name: "plan.running" }],
    });
    expect(await mail.nextTurn(CHAT)).toBeUndefined();
    expect(port.rows.find((row) => row.id === id)).toMatchObject({ state: "waiting", tries: 1 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("plan store busy"));
  });

  it("does not start a second turn while one is in progress", async () => {
    const { mail } = setup();
    await mail.postAutomatic("plan.accepted", CHAT, { text: "one" });
    await mail.postAutomatic("plan.accepted", CHAT, { text: "two" });
    const [first, second] = await Promise.all([mail.nextTurn(CHAT), mail.nextTurn(CHAT)]);
    expect(first?.text).toBe("one");
    expect(second).toBeUndefined();
  });
});

describe("holds", () => {
  it("holds a conversation's mail, all of it or only the routes named, until released", async () => {
    const { mail } = setup();
    await mail.postAutomatic("worker.updates", RELAY, { text: "- a", taskId: "t" });
    await mail.postAutomatic("relay.brief", RELAY, { text: "brief" });
    // Relay's worker lanes wait for a person's request; its system lane does not.
    mail.hold(RELAY, "paused", ["worker.updates", "worker.stall", "plan.accepted"]);
    expect((await drain(mail, RELAY)).map((turn) => turn.route)).toEqual(["relay.brief"]);
    mail.hold(RELAY, "stop");
    mail.release(RELAY, "paused");
    expect(await mail.nextTurn(RELAY)).toBeUndefined();
    expect(mail.held(RELAY, "schedule.run")).toBe(true);
    mail.release(RELAY, "stop");
    expect((await drain(mail, RELAY)).map((turn) => turn.route)).toEqual(["worker.updates"]);
  });

  it("holds one conversation without holding another", async () => {
    const { mail } = setup();
    mail.hold(CHAT, "paused");
    await mail.postAutomatic("schedule.run", CHAT, { text: "runs" });
    await mail.postAutomatic("schedule.run", SPEC, { text: "runs" });
    expect(await mail.nextTurn(CHAT)).toBeUndefined();
    expect((await mail.nextTurn(SPEC))?.route).toBe("schedule.run");
  });
});

describe("restart", () => {
  it("delivers mail posted before a restart exactly once, with saved re-checks and effects", async () => {
    const { port, mail } = setup();
    await mail.postAutomatic("spec.gate-request", SPEC, {
      text: "gate",
      recheck: { name: "gate", args: { revision: 1 } },
      delivered: [{ name: "activity.received", args: "gate" }],
    });
    await mail.postAutomatic("spec.decision", SPEC, {
      text: "decision",
      delivered: [{ name: "activity.received", args: "decision" }],
    });
    // The decision's turn was running when Code60 stopped.
    expect((await mail.nextTurn(SPEC))?.route).toBe("spec.decision");
    port.recover();

    const received: string[] = [];
    const restarted = new AutomaticMail(port);
    restarted.registerRecheck("gate", (args) => (args as { revision: number }).revision === 1);
    restarted.registerEffect("activity.received", (args) => received.push(String(args)));
    const first = await restarted.nextTurn(SPEC);
    expect(first).toMatchObject({ route: "spec.decision", repeat: true });
    if (!first) throw new Error("no turn");
    await restarted.finish(first.batchId, { delivered: true });
    expect((await drain(restarted, SPEC)).map((turn) => turn.route)).toEqual(["spec.gate-request"]);
    expect(await restarted.nextTurn(SPEC)).toBeUndefined();
    expect(received).toEqual(["decision", "gate"]);
    expect(port.rows.map((row) => row.state)).toEqual(["delivered", "delivered"]);
  });
});
