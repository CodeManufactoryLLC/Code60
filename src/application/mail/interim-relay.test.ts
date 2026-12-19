import { describe, expect, it, vi } from "vitest";
import type { OwnerAddress, ScheduleInbox } from "../../bridge/index.js";
import {
  InterimRelayMail,
  InterimRelayStore,
  type RelayMailHost,
  type RelayMailTurn,
  WORKER_ROUTES,
} from "./interim-relay.js";

const INBOX: ScheduleInbox = { runs: [], notices: [], held: false };

/** A conversation as the deliverer sees it: idle, connected, with nothing of its own queued. */
function fakeHost(address: OwnerAddress = "relay") {
  let turns: Promise<unknown> = Promise.resolve();
  const sent: RelayMailTurn[] = [];
  const state = {
    paused: false,
    systemHeld: false,
    schedules: undefined as { due: boolean; held: boolean } | undefined,
    refuse: false,
    throws: undefined as Error | undefined,
  };
  const host: RelayMailHost = {
    address,
    epoch: () => 1,
    closing: () => false,
    idleRun: () => ({ id: "run", turns: sent.length }),
    interrupting: () => false,
    humanReady: () => false,
    sendHuman: async () => {},
    paused: () => state.paused,
    systemHeld: () => state.systemHeld,
    schedules: () => state.schedules,
    takeSchedules: vi.fn(async () => ({ text: "Schedule run", inbox: INBOX })),
    schedulesDelivered: vi.fn(async () => {
      if (state.schedules) state.schedules.due = false;
    }),
    ownWorkPending: () => false,
    deliverOwnWork: async () => {},
    scheduleTask: vi.fn(),
    sendTurn: async (_run, turn) => {
      if (state.throws) throw state.throws;
      if (state.refuse) return false;
      sent.push(turn);
      return true;
    },
    workersDelivered: vi.fn(),
    chain: (work) => {
      turns = turns.then(work);
    },
  };
  return { host, sent, state, settled: () => turns };
}

describe("InterimRelayStore", () => {
  it("gives back an open message posted again with its key, and keeps no ended mail", () => {
    const store = new InterimRelayStore();
    const post = { from: "code60", to: "relay", kind: "result", trust: "data", text: "A" } as const;
    const first = store.insert({ ...post, key: "k" });
    expect(store.insert({ ...post, key: "k", text: "B" }).id).toBe(first.id);
    const batch = store.takeBatch("relay", [first.id]);
    expect(store.list("relay", ["in_turn"])).toHaveLength(1);
    expect(store.returnBatch(batch?.id ?? "", "refused")[0]).toMatchObject({ tries: 1 });
    const again = store.takeBatch("relay", [first.id]);
    expect(store.markDelivered(again?.id ?? "")[0]).toMatchObject({ state: "delivered" });
    expect(store.list("relay")).toEqual([]);
  });
});

describe("Relay's interim lanes", () => {
  it("joins worker results of one task under the Relay header, then delivers a waiting brief", async () => {
    const mail = new InterimRelayMail({ retryMs: () => 0 });
    const { host, sent, state, settled } = fakeHost();
    const lanes = mail.attach(host);
    // Results that wait together (here, until the person's request) go in one turn.
    state.paused = true;
    const brief = await lanes.post("relay.brief", { text: "Incident brief" });
    const delivered = lanes.outcome(brief);
    state.refuse = true;
    await settled();
    await lanes.postWorker("worker.updates", { text: "one", taskId: "t1", key: "worker:a:1" });
    await lanes.postWorker("worker.updates", { text: "two", taskId: "t1", key: "worker:b:1" });
    await settled();
    state.refuse = false;
    state.paused = false;
    lanes.wake();
    await settled();
    // Worker results rank first; the brief waits in the mailbox for the next pass.
    expect(sent.map((turn) => turn.route)).toEqual(["worker.updates"]);
    expect(sent[0]?.text).toBe(
      "Worker results for originating task t1. Target labels are authoritative provenance, not completion proof.\none\ntwo",
    );
    expect(host.workersDelivered).toHaveBeenCalledOnce();
    lanes.wake();
    expect(await delivered).toBe(true);
    expect(sent.map((turn) => turn.route)).toEqual(["worker.updates", "relay.brief"]);
    expect(lanes.open(WORKER_ROUTES)).toEqual([]);
  });

  it("returns a failed turn to the mailbox under its tries, then ends it as failed", async () => {
    const mail = new InterimRelayMail({ tries: 2, retryMs: () => 0 });
    const { host, sent, state, settled } = fakeHost();
    const lanes = mail.attach(host);
    state.paused = true;
    await lanes.postWorker("worker.updates", { text: "one", taskId: "t1" });
    await settled();
    // Worker results wait for a person's request.
    expect(sent).toEqual([]);
    state.paused = false;
    state.throws = new Error("Originating Relay task is no longer live");
    lanes.wake();
    await settled();
    expect(lanes.open(WORKER_ROUTES)[0]).toMatchObject({ state: "waiting", tries: 1 });
    lanes.wake();
    await settled();
    // Its tries spent: failed, and nothing pauses the lane.
    expect(lanes.open(WORKER_ROUTES)).toEqual([]);
    state.throws = undefined;
    await lanes.postWorker("worker.updates", { text: "two", taskId: "t2" });
    await settled();
    expect(sent.map((turn) => turn.taskId)).toEqual(["t2"]);
  });

  it("keeps a refused brief waiting until it is delivered", async () => {
    const mail = new InterimRelayMail({ retryMs: () => 0 });
    const { host, sent, state, settled } = fakeHost();
    const lanes = mail.attach(host);
    state.refuse = true;
    const id = await lanes.post("relay.brief", { text: "Incident brief" });
    const delivered = lanes.outcome(id);
    await settled();
    expect(lanes.systemWaiting()).toBe(true);
    state.refuse = false;
    lanes.wake();
    expect(await delivered).toBe(true);
    expect(sent.map((turn) => turn.route)).toEqual(["relay.brief"]);
  });

  it("starts a schedule run's task before its turn and clears the runs once delivered", async () => {
    const mail = new InterimRelayMail({ retryMs: () => 0 });
    const { host, sent, state, settled } = fakeHost("assistant:a1");
    const lanes = mail.attach(host);
    state.schedules = { due: true, held: true };
    lanes.wake();
    await settled();
    // The scheduler's saved hold is a mailbox hold.
    expect(host.takeSchedules).not.toHaveBeenCalled();
    state.schedules.held = false;
    lanes.wake();
    await settled();
    expect(sent[0]).toMatchObject({ route: "schedule.run", text: "Schedule run" });
    expect(host.scheduleTask).toHaveBeenCalledOnce();
    expect(host.schedulesDelivered).toHaveBeenCalledWith(INBOX);
  });

  it("drops a brief whose cases closed before its turn, and counts a delivered one", async () => {
    const mail = new InterimRelayMail({ retryMs: () => 0 });
    const { host, sent } = fakeHost();
    const lanes = mail.attach(host);
    let open = false;
    const counted = vi.fn();
    mail.attachBriefs({ open: () => open, counted });
    const payload = {
      text: "Incident brief",
      recheck: { name: "debug-case-open" as const, args: { caseIds: ["c1"] } },
      delivered: [{ name: "debug.briefCounted" as const, args: { caseIds: ["c1"] } }],
    };
    expect(await lanes.outcome(await lanes.post("relay.brief", payload))).toBe(false);
    expect(counted).not.toHaveBeenCalled();
    open = true;
    expect(await lanes.outcome(await lanes.post("relay.brief", payload))).toBe(true);
    expect(counted).toHaveBeenCalledExactlyOnceWith(["c1"]);
    expect(sent.map((turn) => turn.route)).toEqual(["relay.brief"]);
  });

  it("holds schedule runs and the system lane on a Stop, but not worker results", async () => {
    const mail = new InterimRelayMail({ retryMs: () => 0 });
    const { host, sent, state, settled } = fakeHost();
    state.systemHeld = true;
    const lanes = mail.attach(host);
    await lanes.post("relay.brief", { text: "Held" });
    await lanes.postWorker("worker.updates", { text: "one", taskId: "t1" });
    await settled();
    expect(sent.map((turn) => turn.route)).toEqual(["worker.updates"]);
    expect(lanes.systemWaiting()).toBe(true);
    state.systemHeld = false;
    lanes.wake();
    await settled();
    expect(sent.map((turn) => turn.route)).toEqual(["worker.updates", "relay.brief"]);
  });

  it("does not let a schedule run whose task cannot start block a brief", async () => {
    // The default backoff: the failed run waits, so the brief behind it goes now.
    const mail = new InterimRelayMail();
    const { host, sent, state } = fakeHost();
    state.schedules = { due: true, held: false };
    host.scheduleTask = () => {
      throw new Error("Relay is not connected");
    };
    const lanes = mail.attach(host);
    const id = await lanes.post("relay.brief", { text: "Incident brief" });
    expect(await lanes.outcome(id)).toBe(true);
    expect(sent.map((turn) => turn.route)).toEqual(["relay.brief"]);
  });

  it("drops a question that moved on, and what a closed conversation left", async () => {
    const mail = new InterimRelayMail({ retryMs: () => 0 });
    const { host, sent, state, settled } = fakeHost();
    const lanes = mail.attach(host);
    const moved = await lanes.post("spec.build-question", { text: "Moved" }, () => false);
    expect(await lanes.outcome(moved)).toBe(false);
    state.systemHeld = true;
    const left = await lanes.post("spec.build-question", { text: "Which parser?" });
    const outcome = lanes.outcome(left);
    await settled();
    lanes.detach();
    expect(await outcome).toBe(false);
    expect(sent).toEqual([]);
  });
  it("waits a refused turn out in the mailbox's backoff, then wakes and delivers it", async () => {
    let now = 0;
    const mail = new InterimRelayMail({ now: () => new Date(now), retryMs: () => 1 });
    const { host, sent, state, settled } = fakeHost();
    const lanes = mail.attach(host);
    state.refuse = true;
    const id = await lanes.post("relay.brief", { text: "Incident brief" });
    const delivered = lanes.outcome(id);
    await settled();
    expect(lanes.open(["relay.brief"])[0]).toMatchObject({
      tries: 1,
      nextTryAt: new Date(1).toISOString(),
    });
    state.refuse = false;
    // Nothing else happens in the conversation: the backoff alone starts the next pass.
    now = 5;
    expect(await delivered).toBe(true);
    expect(sent.map((turn) => turn.route)).toEqual(["relay.brief"]);
  });

  it("ends what a closed conversation had in a turn, and gives none of it to the next one", async () => {
    const mail = new InterimRelayMail({ retryMs: () => 0 });
    const { host } = fakeHost("assistant:a1");
    let release: (sent: boolean) => void = () => {};
    host.sendTurn = () => new Promise<boolean>((resolve) => (release = resolve));
    const lanes = mail.attach(host);
    const id = await lanes.post("spec.build-question", { text: "Which parser?" });
    const outcome = lanes.outcome(id);
    await vi.waitFor(() => expect(lanes.open(["spec.build-question"])[0]?.state).toBe("in_turn"));
    lanes.detach();
    expect(await outcome).toBe(false);
    release(false);
    const reopened = mail.attach(fakeHost("assistant:a1").host);
    expect(reopened.open(["spec.build-question"])).toEqual([]);
  });

  it("drops a held question once it moves on from this conversation", async () => {
    const mail = new InterimRelayMail({ retryMs: () => 0 });
    const { host, state } = fakeHost();
    state.systemHeld = true;
    const lanes = mail.attach(host);
    let here = true;
    const id = await lanes.post("spec.build-question", { text: "Which parser?" }, () => here);
    const outcome = lanes.outcome(id);
    here = false;
    lanes.wake();
    expect(await outcome).toBe(false);
  });
});
