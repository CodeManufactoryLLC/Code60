import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAILBOX_LIMITS, MAILBOX_STORE_FORMAT, type MailAddress } from "../bridge/index.js";
import { privateDirectory } from "../platform/index.js";
import type { AlertInput } from "./alerts.js";
import {
  MAILBOX_PRUNE_EVERY_MS,
  MAILBOX_STORE_ALERT,
  Mailbox,
  type MailboxPorts,
  type MailReceiver,
  type MailReceiverResult,
  mailAlertKey,
} from "./mailbox.js";
import {
  escalationKey,
  MAIL_PERSON,
  MAILBOX_NEWER_MESSAGE,
  type MailboxStore,
  type MailPost,
  MailRefusedError,
  openMailboxStore,
} from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";

const CHAT: MailAddress = "chat:run-1";
const WORKER: MailAddress = "worker:run-9";
const SPEC: MailAddress = `spec:${randomUUID()}`;
const RELAY: MailAddress = "relay";
const WORKFLOW = `workflow:${randomUUID()}` as const;
const START = Date.parse("2026-12-18T10:00:00.000Z");
const SECOND = 1_000;
const DAY = 24 * 60 * 60 * SECOND;

type Outcome = "ended" | "interrupted" | { failed: string };

/** A conversation the test holds: busy when told, and each turn ends only when the test says. */
class FakeReceiver implements MailReceiver {
  busy = false;
  refuse = false;
  /** Ends every turn at once with this outcome. */
  auto: Outcome | undefined;
  readonly turns: { text: string; end(outcome: Outcome): void }[] = [];
  private open = 0;
  /** The most turns that ran at one time. */
  most = 0;

  free(): boolean {
    return !this.busy && this.open === 0;
  }

  async deliver(text: string) {
    if (this.refuse) return { accepted: false, ended: Promise.resolve<Outcome>("ended") };
    this.open++;
    this.most = Math.max(this.most, this.open);
    let finish: (outcome: Outcome) => void = () => {};
    const ended = new Promise<Outcome>((resolve) => {
      finish = resolve;
    });
    const turn = {
      text,
      end: (outcome: Outcome) => {
        this.open--;
        finish(outcome);
      },
    };
    this.turns.push(turn);
    if (this.auto) turn.end(this.auto);
    return { accepted: true, ended };
  }
}

let root: string;
let path: string;
let time: number;
let timers: { at: number; delayMs: number; run: () => void }[];
let known: Set<string>;
let receivers: Map<MailAddress, MailReceiverResult>;
let chain: Map<MailAddress, MailAddress | null>;
let alerts: AlertInput[];
let cleared: string[];
let spent: MailboxPorts["spent"];
let open: { store: MailboxStore; mailbox: Mailbox }[];
/** How often the mailbox looked up a receiver. */
let lookups: number;
/** The addresses whose receiver chooses its own batches. */
let picking: Set<MailAddress>;
/** When set, each receiver lookup waits on it before it answers. */
let lookupGate: Promise<void> | undefined;

const ports = (): MailboxPorts => ({
  receiver: async (address) => {
    lookups++;
    await lookupGate;
    return receivers.get(address) ?? "gone";
  },
  picks: (address) => picking.has(address),
  spent: (message) => spent(message),
  next: (address) => chain.get(address) ?? null,
  alert: (input) => alerts.push(input),
  clearAlert: (key) => cleared.push(key),
  changed: () => {},
  label: (address) => `<${address}>`,
  target: (address) => (address === RELAY ? { kind: "relay" } : undefined),
});

const start = () => {
  const store = openMailboxStore(path, {
    exists: (address) => known.has(address),
    now: () => new Date(time),
  });
  const mailbox = new Mailbox(store, ports(), {
    now: () => new Date(time),
    timers: {
      set: (run, delayMs) => {
        const timer = { at: time + delayMs, delayMs, run };
        timers.push(timer);
        return timer;
      },
      clear: (timer) => {
        timers = timers.filter((entry) => entry !== timer);
      },
    },
  });
  open.push({ store, mailbox });
  mailbox.start();
  return { store, mailbox };
};

/** The timers that wake a mailbox, without the one that removes old mail. */
const wakers = () => timers.filter((timer) => timer.delayMs !== MAILBOX_PRUNE_EVERY_MS);

/** Lets every delivery run as far as it can without a turn ending or the clock moving. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Moves the fake clock, running each timer that comes due on the way. */
const advance = async (ms: number) => {
  const until = time + ms;
  await flush();
  for (;;) {
    const next = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    timers = timers.filter((timer) => timer !== next);
    time = next.at;
    next.run();
    await flush();
  }
  time = until;
  await flush();
};

const post = (overrides: Partial<MailPost> = {}): MailPost => ({
  from: WORKFLOW,
  to: CHAT,
  kind: "question",
  trust: "act",
  text: "Which branch?",
  ...overrides,
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-mailbox-"));
  await privateDirectory(join(root, "private"));
  path = join(root, "private", "mailbox.sqlite");
  time = START;
  timers = [];
  known = new Set([CHAT, WORKER, SPEC, RELAY]);
  receivers = new Map();
  chain = new Map();
  alerts = [];
  cleared = [];
  spent = async () => "default";
  open = [];
  lookups = 0;
  picking = new Set();
  lookupGate = undefined;
});

afterEach(async () => {
  for (const { mailbox } of open) mailbox.close();
  await rm(root, { recursive: true, force: true });
});

// Node.js 22.12 needs a flag for node:sqlite; the desktop app runs on Electron's newer Node.js.
describe.skipIf(!sqliteAvailable())("mailbox", () => {
  it("holds mail while the receiver is in a turn and counts no try for the wait", async () => {
    const chat = new FakeReceiver();
    chat.busy = true;
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const sent = mailbox.post(post());
    await advance(10 * 60 * SECOND);

    expect(chat.turns).toHaveLength(0);
    expect(mailbox.list(CHAT)).toMatchObject([{ id: sent.id, state: "waiting", tries: 0 }]);
    expect(mailbox.tries(sent.id)).toEqual([]);
    expect(wakers()).toEqual([]);

    // The receiver's turn ended: its adapter kicks, and the mail goes out.
    chat.busy = false;
    chat.auto = "ended";
    mailbox.kick(CHAT);
    await mailbox.settled();
    expect(chat.turns).toHaveLength(1);
    expect(mailbox.list(CHAT)).toMatchObject([{ state: "delivered", repeat: false }]);
  });

  it("delivers waiting mail together, 20 to a turn, in the order it was accepted", async () => {
    const chat = new FakeReceiver();
    chat.busy = true;
    chat.auto = "ended";
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const ids = Array.from({ length: 45 }, (_, i) => mailbox.post(post({ text: `m${i}` })).id);
    await flush();
    expect(chat.turns).toHaveLength(0);

    chat.busy = false;
    mailbox.kick(CHAT);
    await mailbox.settled();

    expect(MAILBOX_LIMITS.batch).toBe(20);
    expect(chat.turns.map((turn) => turn.text.split("\n")[0])).toEqual([
      "--- Mail (20) ---",
      "--- Mail (20) ---",
      "--- Mail (5) ---",
    ]);
    const order = chat.turns.flatMap((turn) =>
      [...turn.text.matchAll(/^Message \d+ of \d+: id (\S+),/gm)].map((match) => match[1]),
    );
    expect(order).toEqual(ids);
    expect(chat.most).toBe(1);
    expect(mailbox.list(CHAT).every((row) => row.state === "delivered")).toBe(true);
  });

  it("marks mail delivered only when its turn ends, and sends it once in that turn", async () => {
    const chat = new FakeReceiver();
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const first = mailbox.post(post({ text: "first" }));
    await flush();
    expect(chat.turns).toHaveLength(1);
    expect(mailbox.list(CHAT)).toMatchObject([{ id: first.id, state: "in_turn" }]);

    // Mail that arrives during the turn waits; the turn is not steered and nothing is sent twice.
    const second = mailbox.post(post({ text: "second" }));
    mailbox.kick(CHAT);
    await flush();
    expect(chat.turns).toHaveLength(1);
    expect(mailbox.list(CHAT).map((row) => row.state)).toEqual(["in_turn", "waiting"]);

    chat.turns[0]?.end("ended");
    await flush();
    expect(mailbox.get(first.id)).toMatchObject({ state: "delivered" });
    expect(chat.turns).toHaveLength(2);
    expect(chat.turns[1]?.text).toContain(second.id);
    expect(chat.turns[1]?.text).not.toContain(first.id);
    chat.turns[1]?.end("ended");
    await mailbox.settled();
    expect(mailbox.list(CHAT).map((row) => row.state)).toEqual(["delivered", "delivered"]);
  });

  it("returns a failed turn's mail with the reason and sends it again as a repeat", async () => {
    const chat = new FakeReceiver();
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const sent = mailbox.post(post());
    await flush();
    chat.turns[0]?.end({ failed: "The provider stopped" });
    await flush();

    expect(mailbox.get(sent.id)).toMatchObject({
      state: "waiting",
      tries: 1,
      repeat: true,
      nextTryAt: new Date(START + 5 * SECOND).toISOString(),
    });
    expect(mailbox.tries(sent.id)).toEqual([
      { at: new Date(START).toISOString(), reason: "The provider stopped" },
    ]);
    expect(chat.turns).toHaveLength(1);

    // Not before the wait is over, even when kicked.
    await advance(5 * SECOND - 1);
    mailbox.kick(CHAT);
    await flush();
    expect(chat.turns).toHaveLength(1);

    await advance(1);
    expect(chat.turns).toHaveLength(2);
    expect(chat.turns[0]?.text).toContain(`id ${sent.id}, from ${WORKFLOW}, kind question\n`);
    expect(chat.turns[1]?.text).toContain(
      `id ${sent.id}, from ${WORKFLOW}, kind question (repeat)`,
    );

    // A receiver that does not start the turn is a failed try too.
    chat.turns[1]?.end({ failed: "The turn was cancelled" });
    chat.refuse = true;
    await advance(10 * SECOND);
    expect(mailbox.tries(sent.id).map((entry) => entry.reason)).toEqual([
      "The provider stopped",
      "The turn was cancelled",
      "The receiver did not start the turn",
    ]);
    expect(mailbox.get(sent.id)).toMatchObject({ state: "waiting", tries: 3 });
  });

  it("waits 5 s, then twice as long each time, capped at 5 min", async () => {
    receivers.set(CHAT, { unreachable: "Its project is not open" });
    const { mailbox, store } = start();
    const sent = mailbox.post(post());
    await flush();

    const waits: number[] = [];
    for (let tries = 1; tries < MAILBOX_LIMITS.tries; tries++) {
      const row = mailbox.get(sent.id);
      expect(row).toMatchObject({ state: "waiting", tries });
      const wait = Date.parse(row?.nextTryAt ?? "") - time;
      waits.push(wait / SECOND);
      await advance(wait - 1);
      expect(mailbox.get(sent.id)?.tries).toBe(tries);
      await advance(1);
    }
    expect(waits).toEqual([5, 10, 20, 40, 80]);
    expect(mailbox.tries(sent.id)).toHaveLength(MAILBOX_LIMITS.tries);
    expect(new Set(mailbox.tries(sent.id).map((entry) => entry.reason))).toEqual(
      new Set(["Its project is not open"]),
    );
    // The growth stops at five minutes, however many tries the limit allows.
    expect(MAILBOX_LIMITS).toMatchObject({ firstDelayMs: 5_000, maxDelayMs: 300_000, tries: 6 });
    expect(store.nextTryAt()).toBeUndefined();
  });

  it("passes spent mail along the chain one step at a time, ending in one Inbox alert", async () => {
    chain.set(WORKER, SPEC).set(SPEC, RELAY).set(RELAY, null);
    for (const address of [WORKER, SPEC, RELAY])
      receivers.set(address, { unreachable: `${address} cannot start` });
    const { mailbox } = start();
    const sent = mailbox.post(post({ to: WORKER, from: CHAT, kind: "request", text: "Run it" }));
    const spentAfter = (5 + 10 + 20 + 40 + 80) * SECOND;

    await advance(spentAfter - 1);
    expect(mailbox.get(sent.id)).toMatchObject({ state: "waiting", tries: 5 });
    expect(mailbox.list(SPEC)).toEqual([]);

    // Step one: the worker's dispatcher. Nothing has gone further.
    await advance(1);
    expect(mailbox.get(sent.id)).toMatchObject({
      state: "escalated",
      tries: 6,
      escalatedTo: SPEC,
    });
    const [toSpec] = mailbox.list(SPEC);
    expect(toSpec).toMatchObject({
      from: "code60",
      kind: "notice",
      trust: "data",
      key: escalationKey(sent.id),
    });
    expect(toSpec?.text).toContain(`id ${sent.id}, from ${CHAT}, to ${WORKER}, kind request`);
    expect(toSpec?.text).toContain(`6 tries failed, the last one with: ${WORKER} cannot start`);
    expect(toSpec?.text).toContain("> Run it");
    expect(mailbox.list(RELAY)).toEqual([]);
    expect(alerts).toEqual([]);

    // Step two: Relay, from where the notice stood, still about the message the sender posted.
    await advance(spentAfter);
    const [toRelay] = mailbox.list(RELAY);
    expect(mailbox.get(toSpec?.id ?? "")).toMatchObject({ state: "escalated", escalatedTo: RELAY });
    expect(toRelay).toMatchObject({ from: "code60", key: escalationKey(toSpec?.id ?? "") });
    expect(toRelay?.text).toContain(`id ${sent.id}, from ${CHAT}, to ${WORKER}, kind request`);
    expect(toRelay?.text).toContain(`the last one with: ${SPEC} cannot start`);
    expect(alerts).toEqual([]);

    // Step three: the person. One alert for the one message.
    await advance(spentAfter);
    expect(mailbox.get(toRelay?.id ?? "")).toMatchObject({
      state: "escalated",
      escalatedTo: MAIL_PERSON,
    });
    expect(alerts).toEqual([
      {
        dedupeKey: mailAlertKey(sent.id),
        source: "mailbox",
        severity: "warning",
        title: `Message not delivered: <${WORKER}>`,
        detail: `From <${CHAT}>, request. Last try: ${RELAY} cannot start`,
        target: { kind: "page", id: "inbox" },
      },
    ]);
    await advance(60 * 60 * SECOND);
    expect(alerts).toHaveLength(1);
    expect(wakers()).toEqual([]);
    // Every failed try of every step is on record.
    for (const id of [sent.id, toSpec?.id ?? "", toRelay?.id ?? ""])
      expect(mailbox.tries(id)).toHaveLength(MAILBOX_LIMITS.tries);

    // The sender settles the matter: the message, its notices and its alert are closed.
    const settled = mailbox.settle(sent.id);
    expect(settled.map((row) => row.id)).toEqual([sent.id, toSpec?.id, toRelay?.id]);
    expect(cleared).toContain(mailAlertKey(sent.id));
  });

  it("does not let spent mail hold back the mail behind it", async () => {
    const chat = new FakeReceiver();
    receivers.set(CHAT, { unreachable: "Its provider cannot be used" });
    const { mailbox } = start();
    const stuck = mailbox.post(post({ text: "stuck" }));
    await advance(4 * 60 * SECOND);
    expect(mailbox.get(stuck.id)).toMatchObject({ state: "escalated", escalatedTo: MAIL_PERSON });

    chat.auto = "ended";
    receivers.set(CHAT, chat);
    const later = mailbox.post(post({ text: "later" }));
    await mailbox.settled();
    expect(mailbox.get(later.id)).toMatchObject({ state: "delivered" });
  });

  it("goes on from the next step when an owner in the chain has no mailbox", async () => {
    chain.set(WORKER, SPEC).set(SPEC, RELAY);
    known.delete(SPEC);
    receivers.set(RELAY, { unreachable: "Relay is stopped" });
    const { mailbox } = start();
    const sent = mailbox.post(post({ to: WORKER }));
    await mailbox.closed(WORKER);

    expect(mailbox.get(sent.id)).toMatchObject({ state: "escalated", escalatedTo: RELAY });
    expect(mailbox.list(RELAY)).toMatchObject([{ key: escalationKey(sent.id), state: "waiting" }]);
    expect(alerts).toEqual([]);
  });

  it("passes on a deleted chat's waiting mail, then removes its mailbox for good", async () => {
    const chat = new FakeReceiver();
    chat.busy = true;
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const waiting = mailbox.post(post({ text: "still waiting" }));
    await flush();
    expect(await mailbox.forget(CHAT)).toBe(1);
    expect(mailbox.list(CHAT)).toEqual([]);
    expect(mailbox.get(waiting.id)).toBeUndefined();
    // It was passed on before it went: the person was told, as for any ended conversation.
    expect(alerts.map((alert) => alert.dedupeKey)).toEqual([mailAlertKey(waiting.id)]);
    expect(chat.turns).toHaveLength(0);
  });

  it("passes on the waiting mail of an ended conversation at once", async () => {
    const chat = new FakeReceiver();
    chat.busy = true;
    receivers.set(CHAT, chat);
    receivers.set(WORKER, "gone");
    chain.set(WORKER, CHAT);
    const { mailbox } = start();
    const one = mailbox.post(post({ text: "one" }));
    const two = mailbox.post(post({ text: "two", kind: "notice" }));
    await flush();

    await mailbox.closed(CHAT);
    expect(mailbox.list(CHAT)).toMatchObject([
      { id: one.id, state: "escalated", escalatedTo: MAIL_PERSON, tries: 0 },
      { id: two.id, state: "escalated", escalatedTo: MAIL_PERSON, tries: 0 },
    ]);
    expect(chat.turns).toHaveLength(0);
    expect(alerts.map((alert) => [alert.dedupeKey, alert.detail])).toEqual([
      [mailAlertKey(one.id), `From <${WORKFLOW}>, question. That conversation has ended.`],
      [mailAlertKey(two.id), `From <${WORKFLOW}>, notice. That conversation has ended.`],
    ]);

    // A receiver the port reports as gone is treated the same, without waiting for any try.
    known.add(CHAT);
    const toWorker = mailbox.post(post({ to: WORKER, from: RELAY }));
    await mailbox.settled();
    expect(mailbox.get(toWorker.id)).toMatchObject({ state: "escalated", tries: 0 });
    expect(mailbox.get(toWorker.id)?.escalatedTo).toBe(CHAT);
  });

  it("passes mail on, and sends no turn, when its conversation ends during the receiver lookup", async () => {
    let release: () => void = () => {};
    lookupGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chat = new FakeReceiver();
    chat.auto = "ended";
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const sent = mailbox.post(post({ kind: "notice" }));
    await vi.waitFor(() => expect(lookups).toBe(1));

    const closing = mailbox.closed(CHAT);
    release();
    await closing;
    expect(chat.turns).toHaveLength(0);
    expect(mailbox.get(sent.id)).toMatchObject({ state: "escalated", escalatedTo: MAIL_PERSON });
    expect(alerts.map((alert) => alert.dedupeKey)).toEqual([mailAlertKey(sent.id)]);
  });

  it("lets a turn already carrying mail finish when its conversation ends", async () => {
    const chat = new FakeReceiver();
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const sent = mailbox.post(post({ kind: "notice" }));
    await vi.waitFor(() => expect(chat.turns).toHaveLength(1));

    const closing = mailbox.closed(CHAT);
    chat.turns[0]?.end("ended");
    await closing;
    expect(mailbox.get(sent.id)).toMatchObject({ state: "delivered" });
    expect(alerts).toEqual([]);
  });

  it("delivers mail again, marked as a repeat, when Code60 stopped during its turn", async () => {
    const chat = new FakeReceiver();
    receivers.set(CHAT, chat);
    const before = start();
    const inTurn = before.mailbox.post(post({ text: "in the turn" }));
    await flush();
    const waiting = before.mailbox.post(post({ text: "still waiting" }));
    expect(before.mailbox.list(CHAT).map((row) => row.state)).toEqual(["in_turn", "waiting"]);
    // Code60 stops while the turn runs; the turn's end is never seen.
    before.mailbox.close();
    chat.turns[0]?.end("ended");
    await flush();

    const again = new FakeReceiver();
    again.auto = "ended";
    receivers.set(CHAT, again);
    const after = start();
    await after.mailbox.settled();

    expect(again.turns).toHaveLength(1);
    const lines = again.turns[0]?.text.split("\n").filter((line) => line.startsWith("Message "));
    expect(lines).toEqual([
      `Message 1 of 2: id ${inTurn.id}, from ${WORKFLOW}, kind question (repeat)`,
      `Message 2 of 2: id ${waiting.id}, from ${WORKFLOW}, kind question`,
    ]);
    expect(after.mailbox.list(CHAT)).toMatchObject([
      { id: inTurn.id, state: "delivered", repeat: true, tries: 0 },
      { id: waiting.id, state: "delivered", repeat: false, tries: 0 },
    ]);
    expect(after.mailbox.tries(inTurn.id)).toEqual([]);
  });

  it("counts mail of a turn a person cut short as delivered and never sends it again", async () => {
    const chat = new FakeReceiver();
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const sent = mailbox.post(post());
    await flush();
    chat.turns[0]?.end("interrupted");
    await flush();

    expect(mailbox.get(sent.id)).toMatchObject({ state: "delivered", tries: 0, repeat: false });
    await advance(60 * 60 * SECOND);
    mailbox.kick(CHAT);
    await flush();
    expect(chat.turns).toHaveLength(1);
  });

  it("sends mail again after the start when the shutdown cut its turn short", async () => {
    const chat = new FakeReceiver();
    receivers.set(CHAT, chat);
    const before = start();
    const sent = before.mailbox.post(post());
    await flush();
    before.mailbox.shuttingDown();
    chat.turns[0]?.end("interrupted");
    await flush();
    expect(before.mailbox.get(sent.id)?.state).toBe("in_turn");
    before.mailbox.close();

    const again = new FakeReceiver();
    again.auto = "ended";
    receivers.set(CHAT, again);
    const after = start();
    await after.mailbox.settled();
    expect(again.turns[0]?.text).toContain(
      `id ${sent.id}, from ${WORKFLOW}, kind question (repeat)`,
    );
    expect(after.mailbox.get(sent.id)).toMatchObject({ state: "delivered", tries: 0 });
  });

  it("keeps mail for a conversation no adapter serves yet, counting no try", async () => {
    receivers.set(CHAT, "unwired");
    const { mailbox } = start();
    const sent = mailbox.post(post());
    await advance(60 * 60 * SECOND);
    expect(mailbox.get(sent.id)).toMatchObject({ state: "waiting", tries: 0, repeat: false });
    expect(alerts).toEqual([]);
    expect(wakers()).toEqual([]);
  });

  it("lets a receiver choose its batch, hold it with no try, and take a failed try only for some", async () => {
    picking.add(RELAY);
    const relay = new FakeReceiver();
    relay.busy = true;
    receivers.set(RELAY, relay);
    const { mailbox } = start();
    const first = mailbox.post(post({ to: RELAY, text: "first" }));
    const second = mailbox.post(post({ to: RELAY, text: "second" }));
    await flush();

    // It chooses the later message alone, then holds it back before its turn: no try is counted.
    let held = true;
    receivers.set(RELAY, {
      free: () => true,
      pick: () => [second.id],
      deliver: async (text) =>
        held
          ? { accepted: false, held: true, ended: Promise.resolve<Outcome>({ failed: "held" }) }
          : relay.deliver(text),
    });
    mailbox.kick(RELAY);
    await mailbox.settled();
    expect(mailbox.list(RELAY)).toMatchObject([
      { id: first.id, state: "waiting", tries: 0 },
      { id: second.id, state: "waiting", tries: 0 },
    ]);
    held = false;
    relay.busy = false;
    relay.auto = "ended";
    mailbox.kick(RELAY);
    await mailbox.settled();
    expect(relay.turns.map((turn) => turn.text)).toEqual([expect.stringContaining("second")]);
    expect(relay.turns[0]?.text).not.toContain("first");

    // Unreachable for the first only: it takes the try, and the mailbox wakes for its next one.
    receivers.set(RELAY, { unreachable: "Stopped", ids: [first.id] });
    const third = mailbox.post(post({ to: RELAY, text: "third" }));
    await mailbox.settled();
    expect(mailbox.list(RELAY, ["waiting"])).toMatchObject([
      { id: first.id, tries: 1 },
      { id: third.id, tries: 0 },
    ]);
    expect(wakers()).toHaveLength(1);
  });

  it("looks up a receiver that does not choose its batches only once the head is due", async () => {
    const chat = new FakeReceiver();
    chat.refuse = true;
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    mailbox.post(post({ text: "first" }));
    await mailbox.settled();
    expect(mailbox.list(CHAT)).toMatchObject([{ tries: 1 }]);
    const looked = lookups;
    // Mail posted behind a head in backoff does not open the receiver again before it is due.
    mailbox.post(post({ text: "second" }));
    await mailbox.settled();
    expect(lookups).toBe(looked);
    chat.refuse = false;
    chat.auto = "ended";
    await advance(5 * SECOND);
    await mailbox.settled();
    expect(chat.turns).toHaveLength(1);
    expect(mailbox.list(CHAT, ["delivered"])).toHaveLength(2);
  });

  it("lets a router take spent mail over instead of the default chain", async () => {
    receivers.set(CHAT, { unreachable: "Its project is not open" });
    const asked: string[] = [];
    spent = async (message) => {
      asked.push(message.id);
      return message.itemId ? "handled" : "default";
    };
    const { mailbox } = start();
    const routed = mailbox.post(post({ itemId: "item-1" }));
    await advance(4 * 60 * SECOND);

    expect(asked).toEqual([routed.id]);
    expect(mailbox.get(routed.id)).toMatchObject({ state: "settled", tries: 6 });
    expect(alerts).toEqual([]);
  });

  it("removes week-old finished mail at start, so its sender key can be used again", async () => {
    const chat = new FakeReceiver();
    chat.auto = "ended";
    receivers.set(CHAT, chat);
    const before = start();
    const first = before.mailbox.post(post({ kind: "notice", key: "build", text: "Build one" }));
    await before.mailbox.settled();
    expect(before.mailbox.get(first.id)).toMatchObject({ state: "delivered" });
    before.mailbox.close();

    time += (MAILBOX_LIMITS.keepDays + 1) * DAY;
    const { mailbox } = start();
    await mailbox.settled();
    expect(mailbox.get(first.id)).toBeUndefined();
    const second = mailbox.post(post({ kind: "notice", key: "build", text: "Build two" }));
    expect(second.id).not.toBe(first.id);
    await mailbox.settled();
    expect(chat.turns.map((turn) => turn.text.includes("Build two"))).toEqual([false, true]);
  });

  it("keeps removing old finished mail while Code60 runs, and never waiting or in-turn mail", async () => {
    const chat = new FakeReceiver();
    chat.auto = "ended";
    receivers.set(CHAT, chat);
    // The worker holds one turn open and has more mail waiting behind it.
    const worker = new FakeReceiver();
    receivers.set(WORKER, worker);
    const { mailbox } = start();
    const done = mailbox.post(post({ kind: "notice", key: "build", text: "Build one" }));
    const inTurn = mailbox.post(post({ to: WORKER, text: "in the turn" }));
    await mailbox.settled(CHAT);
    await flush();
    const waiting = mailbox.post(post({ to: WORKER, text: "waiting" }));
    await flush();
    expect(mailbox.get(done.id)).toMatchObject({ state: "delivered" });
    expect(mailbox.get(inTurn.id)).toMatchObject({ state: "in_turn" });

    // No restart and no post: time alone passes.
    await advance((MAILBOX_LIMITS.keepDays + 1) * DAY);
    expect(mailbox.get(done.id)).toBeUndefined();
    expect(mailbox.get(inTurn.id)).toMatchObject({ state: "in_turn" });
    expect(mailbox.get(waiting.id)).toMatchObject({ state: "waiting" });

    const again = mailbox.post(post({ kind: "notice", key: "build", text: "Build two" }));
    expect(again.id).not.toBe(done.id);
    await mailbox.settled(CHAT);
    expect(chat.turns).toHaveLength(2);
  });

  it("keeps at most the newest 1,000 finished messages of a mailbox", async () => {
    const chat = new FakeReceiver();
    chat.auto = "ended";
    receivers.set(CHAT, chat);
    const { mailbox } = start();
    const { batch, keepFinished } = MAILBOX_LIMITS;
    const ids: string[] = [];
    const deliver = async (count: number) => {
      for (let i = 0; i < count; i++)
        ids.push(mailbox.post(post({ kind: "notice", text: `n${ids.length}` })).id);
      await mailbox.settled();
      time += SECOND;
    };

    // Deliver the batch split by pruning, then seed only the intervening history.
    await deliver(batch);
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const raw = new DatabaseSync(path);
    try {
      const insert = raw.prepare(
        "INSERT INTO mail (id, to_addr, from_addr, kind, trust, text, accepted_at, state, finished_at) " +
          "VALUES (?, ?, ?, 'notice', 'act', ?, ?, 'delivered', ?)",
      );
      raw.exec("BEGIN");
      while (ids.length < keepFinished - batch) {
        const id = randomUUID();
        const at = new Date(time).toISOString();
        insert.run(id, CHAT, WORKFLOW, `n${ids.length}`, at, at);
        ids.push(id);
        if (ids.length % batch === 0) time += SECOND;
      }
      raw.exec("COMMIT");
    } finally {
      raw.close();
    }
    await deliver(batch);
    await deliver(5);
    expect(mailbox.list(CHAT, ["delivered"]).map((row) => row.id)).toEqual(ids);
    chat.busy = true;
    const waiting = mailbox.post(post({ text: "still waiting" }));
    await advance(2 * MAILBOX_PRUNE_EVERY_MS);

    const kept = mailbox.list(CHAT, ["delivered"]);
    expect(kept).toHaveLength(MAILBOX_LIMITS.keepFinished);
    expect(kept[0]?.id).toBe(ids[5]);
    expect(kept.map((row) => row.id)).toEqual(ids.slice(5));
    for (const id of ids.slice(0, 5)) expect(mailbox.get(id)).toBeUndefined();
    expect(mailbox.get(waiting.id)).toMatchObject({ state: "waiting" });
  });

  it("refuses mail and raises one alert while the store is from a newer Code60", async () => {
    const first = start();
    first.mailbox.post(post());
    expect(cleared).toEqual([MAILBOX_STORE_ALERT]);
    first.mailbox.close();
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const raw = new DatabaseSync(path);
    raw
      .prepare("UPDATE code60_meta SET value = ? WHERE key = 'mailbox:format'")
      .run(String(MAILBOX_STORE_FORMAT + 1));
    raw.close();

    const { mailbox } = start();
    expect(mailbox.refused).toBe(MAILBOX_NEWER_MESSAGE);
    expect(alerts).toMatchObject([
      { dedupeKey: MAILBOX_STORE_ALERT, source: "mailbox", severity: "error" },
    ]);
    expect(alerts[0]?.detail).toContain(MAILBOX_NEWER_MESSAGE);
    expect(() => mailbox.post(post())).toThrow(MailRefusedError);
    expect(() => mailbox.post(post())).toThrow(MAILBOX_NEWER_MESSAGE);
    mailbox.kick(CHAT);
    await mailbox.closed(CHAT);
    expect(mailbox.list(CHAT)).toEqual([]);
    expect(alerts).toHaveLength(1);
  });
});
