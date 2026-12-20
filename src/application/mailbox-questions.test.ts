import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAILBOX_LIMITS, type MailAddress, type SpecChatBuildQuestion } from "../bridge/index.js";
import type { AlertInput } from "./alerts.js";
import { type EscalationItem, EscalationRouter } from "./escalation-router.js";
import { HostMailbox } from "./host-mailbox.js";
import { postAutomatic, specDecisionKey } from "./mail/post.js";
import { mailAlertKey } from "./mailbox.js";
import {
  mailWorkflowQuestion,
  postWorkflowQuestion,
  questionMailItem,
  settleMovedQuestionMail,
  settleWorkflowQuestions,
  workflowQuestionKey,
} from "./mailbox-questions.js";
import { escalationKey, MAIL_PERSON } from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";

const SPEC_ID = randomUUID();
const SPEC: MailAddress = `spec:${SPEC_ID}`;
const CHAT: MailAddress = "chat:run-chat";
const WORKFLOW_ID = randomUUID();
const WORKFLOW = `workflow:${WORKFLOW_ID}` as const;
const OPEN = ["waiting", "in_turn"] as const;
/** How a batch marks a message that may have reached its receiver before. */
const REPEAT = "kind question (repeat)";

type Arguments = ConstructorParameters<typeof HostMailbox>;
type Ended = "ended" | { failed: string };

let root: string;
let env: Record<string, string>;
let time: number;
let timers: { at: number; run: () => void }[];
let alerts: AlertInput[];
let cleared: string[];
let hosts: HostMailbox[];
/** Whether the chats are free for mail, and whether their project is loaded. */
let free: boolean;
let loaded: boolean;
/** The turns the chats and Relay were handed, and how each chat turn ends (held when unset). */
let turns: { to: string; label?: string; text: string; end: (outcome: Ended) => void }[];
let auto: Ended | undefined;
let relayState: "free" | "busy" | { unreachable: string };

const sessions = [
  { run: { id: "run-chat" }, title: "Fix the build", chatGeneration: 1 },
  {
    run: { id: "run-owner" },
    spec: { id: SPEC_ID },
    title: "",
    chatGeneration: 2,
    specDecisions: new Map(),
  },
];

const turn = (to: string, text: string, label?: string) => {
  let end: (outcome: Ended) => void = () => {};
  const ended = new Promise<Ended>((resolve) => {
    end = resolve;
  });
  turns.push({ to, text, end, ...(label ? { label } : {}) });
  if (auto) end(auto);
  return ended;
};

/** One project with a project chat and a spec's Work Owner. */
const projects = {
  all: () => [
    {
      closed: !loaded,
      state: {
        conversations: {
          sessions,
          worker: () => undefined,
          mailFree: () => free,
          specChats: () => ({
            open: async (specId: string) => sessions.find((entry) => entry.spec?.id === specId),
            mail: async (session: (typeof sessions)[number], label: string, text: string) => {
              pending = turn(session.spec ? SPEC : CHAT, text, label);
              return true;
            },
          }),
          deliverMail: async (_session: unknown, send: () => Promise<boolean>) => ({
            accepted: await send(),
            ended: pending,
          }),
        },
      },
    },
  ],
  run: (_project: unknown, operation: () => unknown) => operation(),
} as unknown as Arguments[1];
let pending: Promise<Ended>;

/** Relay as its mailbox reaches it; no assistants and no workers. */
const relay = {
  summaries: () => [],
  snapshots: () => [],
  attachMail: () => {},
  workerMail: () => undefined,
  mailTarget: async () => ({
    mailState: () => relayState,
    // Every message waiting goes, oldest first, unless Relay cannot be told.
    mailChoice: (waiting: readonly { id: string }[]) =>
      typeof relayState === "object" ? relayState : { ids: waiting.map((row) => row.id) },
    deliverMail: async (text: string) => ({ accepted: true, ended: turn("relay", text) }),
  }),
} as unknown as Arguments[2];

const host = () => {
  const mailbox = new HostMailbox(env, projects, relay, {
    now: () => new Date(time),
    timers: {
      set: (run, delayMs) => {
        const timer = { at: time + delayMs, run };
        timers.push(timer);
        return timer;
      },
      clear: (timer) => {
        timers = timers.filter((entry) => entry !== timer);
      },
    },
  });
  mailbox.attachAlerts({
    publish: (input) => alerts.push(input),
    clear: (key) => cleared.push(key),
  });
  mailbox.attachReceivers({ workerMessages: {}, workerMail: undefined } as never);
  hosts.push(mailbox);
  mailbox.start();
  return mailbox;
};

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
};

/** Runs the next retry that is waiting on the clock. */
const retry = async () => {
  await flush();
  const next = [...timers].sort((a, b) => a.at - b.at)[0];
  if (!next) throw new Error("No retry is waiting");
  await advance(next.at - time);
};

const question = (questionId = "q-1"): SpecChatBuildQuestion => ({
  workflowId: WORKFLOW_ID,
  workflow: "Export build",
  questionId,
  task: "Export",
  question: "Which export format?",
});

/** Every holder's rows of the workflow's questions that are waiting or in a turn. */
const held = (mailbox: HostMailbox) =>
  ([SPEC, CHAT, "relay"] satisfies MailAddress[]).flatMap((address) => mailbox.list(address, OPEN));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-mail-questions-"));
  env = {
    HOME: root,
    XDG_STATE_HOME: join(root, "state"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
  };
  time = Date.parse("2026-12-18T10:00:00.000Z");
  timers = [];
  alerts = [];
  cleared = [];
  hosts = [];
  free = true;
  loaded = true;
  turns = [];
  auto = "ended";
  relayState = "free";
  pending = Promise.resolve("ended");
});

afterEach(async () => {
  for (const mailbox of hosts) mailbox.close();
  await rm(root, { recursive: true, force: true });
});

// Node.js 22.12 needs a flag for node:sqlite; the desktop app runs on Electron's newer Node.js.
describe.skipIf(!sqliteAvailable())("a workflow's waiting question through the mailbox", () => {
  it("hands each unresolved review stop to Relay once at turn end and drops answered ones", async () => {
    const mailbox = host();
    auto = undefined;
    let items: EscalationItem[] = [];
    const relay: string[] = [];
    const router = new EscalationRouter(
      {
        records: () => [{ recordId: WORKFLOW_ID, items, saved: [] }],
        save: () => {},
      },
      async (holder, item) => {
        if (holder === "relay") relay.push(item.itemId);
        else if (item.kind === "question")
          postWorkflowQuestion(mailbox, { specId: SPEC_ID }, item.question);
        return "reachable";
      },
      { now: () => new Date(time), every: () => () => {} },
    );
    mailbox.attachDelivered((row) => router.ownerTurnEnded(row));
    router.start();
    for (const id of ["first", "retry", "answered"]) {
      const itemId = `${WORKFLOW_ID}:${id}`;
      items = [
        {
          kind: "question",
          itemId,
          owner: SPEC,
          repository: root,
          question: {
            ...question(id),
            question: "The review did not finish. The reviewer's answer could not be read",
          },
        },
      ];
      router.sweep();
      await vi.waitFor(() => expect(mailbox.list(SPEC, ["in_turn"])).toHaveLength(1));
      expect(router.holderOf(itemId)?.holder).toBe(SPEC);
      if (id === "answered") items = [];
      turns.at(-1)?.end("ended");
      await vi.waitFor(() => expect(mailbox.list(SPEC, OPEN)).toHaveLength(0));
      router.sweep();
      await flush();
      expect(router.holderOf(itemId)?.holder).toBe(id === "answered" ? undefined : "relay");
      items = [];
      router.sweep();
      expect(router.escalationsFor(WORKFLOW_ID)).toEqual([]);
    }
    expect(relay).toEqual([`${WORKFLOW_ID}:first`, `${WORKFLOW_ID}:retry`]);
    expect(alerts).toEqual([]);
    router.stop();
  });

  it("reaches a Work Owner and a project chat once each, as a question shown as data", async () => {
    const mailbox = host();
    // Handed over twice, as a sweep after a restart does: the sender key keeps it to one row.
    for (let pass = 0; pass < 2; pass++) {
      expect(postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question())).toBe(true);
      expect(postWorkflowQuestion(mailbox, { chatId: "run-chat" }, question("q-2"))).toBe(true);
    }
    await vi.waitFor(() => {
      expect(mailbox.list(SPEC)).toMatchObject([{ state: "delivered" }]);
      expect(mailbox.list(CHAT)).toMatchObject([{ state: "delivered" }]);
    });
    expect(mailbox.list(SPEC)).toMatchObject([
      {
        from: WORKFLOW,
        to: SPEC,
        kind: "question",
        trust: "data",
        key: workflowQuestionKey("q-1", SPEC),
        tries: 0,
      },
    ]);
    expect(mailbox.list(CHAT)).toMatchObject([
      { from: WORKFLOW, kind: "question", trust: "data", key: `question:q-2:${CHAT}` },
    ]);
    // Delivered again after it was delivered: still the same row, and no second turn.
    expect(postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question())).toBe(true);
    await flush();
    expect(turns.map((entry) => [entry.to, entry.label])).toEqual([
      [SPEC, "Mail from Workflow"],
      [CHAT, "Mail from Workflow"],
    ]);
    for (const entry of turns) {
      expect(entry.text).toContain("Which export format?");
      expect(entry.text).toContain("code60_answer_workflow");
      expect(entry.text).not.toContain(REPEAT);
    }
    expect(turns[0]?.text).toContain('"questionId":"q-1"');
    expect(alerts).toEqual([]);
  });

  it("has no mailbox to post to while the owner's chat is gone or its project is not open", () => {
    const mailbox = host();
    expect(postWorkflowQuestion(mailbox, { chatId: "run-gone" }, question())).toBe(false);
    expect(postWorkflowQuestion(mailbox, { specId: randomUUID() }, question())).toBe(false);
    loaded = false;
    expect(postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question())).toBe(false);
    expect(mailbox.sent(WORKFLOW)).toEqual([]);
  });

  it("delivers once, marked as a repeat, when Code60 restarts between the post and the turn's end", async () => {
    // The turn that carries the question never ends before Code60 stops.
    auto = undefined;
    const first = host();
    postWorkflowQuestion(first, { specId: SPEC_ID }, question());
    await vi.waitFor(() => expect(first.list(SPEC)).toMatchObject([{ state: "in_turn" }]));
    expect(turns).toHaveLength(1);
    first.close();

    auto = "ended";
    const second = host();
    // The workflow still waits, so the restart's sweep hands the question over again.
    expect(postWorkflowQuestion(second, { specId: SPEC_ID }, question())).toBe(true);
    await vi.waitFor(() => expect(second.list(SPEC)).toMatchObject([{ state: "delivered" }]));
    expect(second.list(SPEC)).toHaveLength(1);
    expect(turns).toHaveLength(2);
    expect(turns[1]?.text).toContain(REPEAT);
    expect(turns[1]?.text).toContain("Which export format?");
  });

  it("delivers once, unmarked, when Code60 restarts while the question still waits", async () => {
    free = false;
    const first = host();
    postWorkflowQuestion(first, { chatId: "run-chat" }, question());
    await flush();
    first.close();

    const second = host();
    postWorkflowQuestion(second, { chatId: "run-chat" }, question());
    await flush();
    expect(turns).toEqual([]);
    free = true;
    second.kick(CHAT);
    await vi.waitFor(() => expect(second.list(CHAT)).toMatchObject([{ state: "delivered" }]));
    expect(turns).toHaveLength(1);
    expect(turns[0]?.text).not.toContain(REPEAT);
  });

  it("settles the question once it is answered or withdrawn, so waiting mail is never sent", async () => {
    free = false;
    const mailbox = host();
    postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question("q-1"));
    postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question("q-2"));
    await flush();

    // The workflow still waits on q-2 only: q-1 was answered.
    expect(settleWorkflowQuestions(mailbox, WORKFLOW_ID, ["q-2"])).toMatchObject([
      { key: workflowQuestionKey("q-1", SPEC), state: "settled" },
    ]);
    expect(settleWorkflowQuestions(mailbox, WORKFLOW_ID, ["q-2"])).toEqual([]);
    free = true;
    mailbox.kick(SPEC);
    await vi.waitFor(() =>
      expect(mailbox.list(SPEC).map((row) => row.state)).toEqual(["settled", "delivered"]),
    );
    expect(turns).toHaveLength(1);
    expect(turns[0]?.text).toContain('"questionId":"q-2"');
    expect(turns[0]?.text).not.toContain('"questionId":"q-1"');
  });

  it("settles every question of a workflow that ended, also one posted before a restart", async () => {
    free = false;
    const first = host();
    postWorkflowQuestion(first, { specId: SPEC_ID }, question("q-1"));
    postWorkflowQuestion(first, { chatId: "run-chat" }, question("q-2"));
    // Another workflow's question is not touched.
    const other = { ...question("q-1"), workflowId: randomUUID() };
    postWorkflowQuestion(first, { chatId: "run-chat" }, other);
    await flush();
    first.close();

    const second = host();
    expect(settleWorkflowQuestions(second, WORKFLOW_ID, [])).toHaveLength(2);
    expect(second.sent(WORKFLOW)).toEqual([]);
    free = true;
    second.kick(SPEC);
    second.kick(CHAT);
    await vi.waitFor(() =>
      expect(second.list(CHAT).map((row) => row.state)).toEqual(["settled", "delivered"]),
    );
    expect(turns.map((entry) => entry.to)).toEqual([CHAT]);
    expect(turns[0]?.text).toContain(other.workflowId);
  });

  it("moves a question whose tries are spent to the next holder, one at a time, and Relay gets it once", async () => {
    const mailbox = host();
    postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question());
    await vi.waitFor(() => expect(mailbox.list(SPEC)).toMatchObject([{ state: "delivered" }]));
    settleWorkflowQuestions(mailbox, WORKFLOW_ID, []);
    turns = [];

    // The Work Owner's project is closed after the question was posted: each try fails.
    // Posted while its project was open, tried after it closed: the first try fails at once.
    relayState = "busy";
    free = false;
    postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question("q-2"));
    await flush();
    loaded = false;
    mailbox.kick(SPEC);
    for (let tries = 1; tries < MAILBOX_LIMITS.tries; tries++) {
      await flush();
      // While it is still tried at the Work Owner, nobody else holds it.
      expect(held(mailbox)).toMatchObject([{ to: SPEC, from: WORKFLOW, tries }]);
      await retry();
    }
    const [original] = mailbox.list(SPEC).slice(-1);
    expect(original).toMatchObject({
      state: "escalated",
      escalatedTo: "relay",
      tries: MAILBOX_LIMITS.tries,
    });
    // Now Relay holds it, and only Relay.
    expect(held(mailbox)).toMatchObject([
      { to: "relay", key: escalationKey(original?.id ?? ""), trust: "data" },
    ]);
    expect(turns).toEqual([]);
    expect(alerts).toEqual([]);

    relayState = "free";
    mailbox.kick("relay");
    await vi.waitFor(() => expect(mailbox.list("relay")).toMatchObject([{ state: "delivered" }]));
    expect(turns.map((entry) => entry.to)).toEqual(["relay"]);
    expect(turns[0]?.text).toContain("Which export format?");
    expect(held(mailbox)).toEqual([]);

    // The answer settles the question wherever it stands, the notice that passed it on too.
    settleWorkflowQuestions(mailbox, WORKFLOW_ID, []);
    expect(mailbox.list("relay")).toMatchObject([{ state: "settled" }]);
    expect(mailbox.sent(WORKFLOW)).toEqual([]);
  });

  it("ends a project chat's unreachable question in the Inbox, and the answer clears the alert", async () => {
    const mailbox = host();
    free = false;
    postWorkflowQuestion(mailbox, { chatId: "run-chat" }, question());
    const [row] = mailbox.list(CHAT);
    await flush();
    loaded = false;
    mailbox.kick(CHAT);
    for (let tries = 1; tries < MAILBOX_LIMITS.tries; tries++) await retry();
    await vi.waitFor(() =>
      expect(mailbox.list(CHAT)).toMatchObject([{ state: "escalated", escalatedTo: MAIL_PERSON }]),
    );
    expect(held(mailbox)).toEqual([]);
    expect(alerts).toMatchObject([{ dedupeKey: mailAlertKey(row?.id ?? ""), source: "mailbox" }]);

    settleWorkflowQuestions(mailbox, WORKFLOW_ID, []);
    expect(cleared).toContain(mailAlertKey(row?.id ?? ""));
  });

  it("keeps a question's mail only at the holder the router names now", async () => {
    free = false;
    const mailbox = host();
    postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question("q-1"));
    postWorkflowQuestion(mailbox, { chatId: "run-chat" }, question("q-2"));
    postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question("q-3"));
    await flush();
    const item = (questionId: string) => ({
      kind: "question" as const,
      itemId: `${WORKFLOW_ID}:${questionId}`,
      question: { questionId },
    });
    const holders: Record<string, string | null> = {
      // Moved on from the Work Owner to Relay, which is not reached by mail.
      [`${WORKFLOW_ID}:q-1`]: "relay",
      [`${WORKFLOW_ID}:q-2`]: CHAT,
    };
    const records = [
      // q-3 is no longer open: answered or withdrawn.
      { recordId: WORKFLOW_ID, items: [item("q-1"), item("q-2"), { kind: "attention" as const }] },
    ];
    const settled = settleMovedQuestionMail(mailbox, records, (itemId) => holders[itemId]);
    expect(settled.map((row) => row.key).sort()).toEqual([
      workflowQuestionKey("q-1", SPEC),
      workflowQuestionKey("q-3", SPEC),
    ]);
    expect(mailbox.sent(WORKFLOW).map((row) => row.key)).toEqual([
      workflowQuestionKey("q-2", CHAT),
    ]);
    // At the person, nothing waits in any mailbox; a second look settles nothing more.
    holders[`${WORKFLOW_ID}:q-2`] = null;
    expect(settleMovedQuestionMail(mailbox, records, (itemId) => holders[itemId])).toHaveLength(1);
    expect(settleMovedQuestionMail(mailbox, records, (itemId) => holders[itemId])).toEqual([]);
  });

  it("releases a pending Work Owner decision if the mailbox closes before delivery", async () => {
    const mailbox = host();
    free = false;
    const id = randomUUID();
    const settle = vi.fn();
    const decisions = sessions[1]!.specDecisions!;
    decisions.set(id, { settle });
    try {
      postAutomatic("spec.decision", SPEC, { text: "Decide", key: specDecisionKey(id) }, mailbox);
      await mailbox.closed(SPEC);
      expect(settle).toHaveBeenCalledWith(undefined);
      expect(held(mailbox)).toEqual([]);
      expect(alerts).toEqual([]);
    } finally {
      decisions.delete(id);
    }
  });

  it("hands a question whose tries are spent back to the router, which moves it on", async () => {
    const mailbox = host();
    const released: unknown[] = [];
    mailbox.attachSpent(async (message) => {
      const item = questionMailItem(message);
      if (!item) return "default";
      released.push(item);
      return "handled";
    });
    free = false;
    postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question("q-1"));
    await flush();
    loaded = false;
    mailbox.kick(SPEC);
    for (let tries = 1; tries < MAILBOX_LIMITS.tries; tries++) await retry();
    await vi.waitFor(() => expect(released).toHaveLength(1));
    expect(released).toEqual([{ itemId: `${WORKFLOW_ID}:q-1`, holder: SPEC }]);
    // The router posts to the next holder itself: the mailbox passes nothing on.
    expect(mailbox.list(SPEC)).toMatchObject([{ state: "settled" }]);
    expect(held(mailbox)).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("names no router item for mail that is not a workflow's question", () => {
    expect(questionMailItem({ from: "relay", to: SPEC, key: "question:q-1:" + SPEC })).toBe(
      undefined,
    );
    expect(questionMailItem({ from: WORKFLOW, to: SPEC, key: "other" })).toBeUndefined();
    expect(
      questionMailItem({ from: WORKFLOW, to: CHAT, key: workflowQuestionKey("q", SPEC) }),
    ).toBe(undefined);
    expect(
      questionMailItem({ from: WORKFLOW, to: SPEC, key: `question::${SPEC}` }),
    ).toBeUndefined();
  });

  it("posts the router's question only to a chat that can take it now", async () => {
    free = false;
    const mailbox = host();
    const owner = { specId: SPEC_ID };
    // Gone, held or in a project that is not open: the question moves on at once.
    await expect(
      mailWorkflowQuestion(Promise.resolve(false), mailbox, owner, question()),
    ).resolves.toBe("unreachable");
    await expect(
      mailWorkflowQuestion(Promise.resolve(undefined), mailbox, owner, question()),
    ).resolves.toBe("unreachable");
    // No longer at this holder: nothing is posted.
    await expect(
      mailWorkflowQuestion(Promise.resolve(true), mailbox, owner, question(), () => false),
    ).resolves.toBe("busy");
    expect(mailbox.list(SPEC)).toEqual([]);
    await expect(
      mailWorkflowQuestion(Promise.resolve(true), mailbox, owner, question()),
    ).resolves.toBe("reachable");
    expect(mailbox.list(SPEC)).toMatchObject([{ from: WORKFLOW, kind: "question" }]);
    // A chat with no mailbox here, or a failure to open it, is unreachable too.
    await expect(
      mailWorkflowQuestion(Promise.resolve(true), mailbox, { chatId: "gone" }, question()),
    ).resolves.toBe("unreachable");
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    await expect(
      mailWorkflowQuestion(Promise.reject(new Error("no project")), mailbox, owner, question()),
    ).resolves.toBe("unreachable");
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
