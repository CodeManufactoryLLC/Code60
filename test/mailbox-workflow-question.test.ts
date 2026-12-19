import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlertInput } from "../src/application/alerts.js";
import { HostMailbox } from "../src/application/host-mailbox.js";
import { mailAlertKey } from "../src/application/mailbox.js";
import {
  postWorkflowQuestion,
  settleWorkflowQuestions,
  workflowQuestionKey,
} from "../src/application/mailbox-questions.js";
import { escalationKey, MAIL_PERSON } from "../src/application/mailbox-store.js";
import { sqliteAvailable } from "../src/application/projects.js";
import {
  MAILBOX_LIMITS,
  type MailAddress,
  type SpecChatBuildQuestion,
} from "../src/bridge/index.js";
import { code60Paths } from "../src/platform/index.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";

// A workflow's waiting question from the post to the person, end to end: the real host mailbox
// over a real store file in a private folder, with fake conversations behind the addresses and a
// held clock. Code60 "restarts" by closing the mailbox and opening a new one on the same file.

const SPEC_ID = randomUUID();
const SPEC: MailAddress = `spec:${SPEC_ID}`;
const WORKFLOW_ID = randomUUID();
const WORKFLOW = `workflow:${WORKFLOW_ID}` as const;
const OPEN = ["waiting", "in_turn"] as const;
/** How a batch marks a message that may have reached its receiver before. */
const REPEAT = "kind question (repeat)";
const RELAY_STOPPED = "Relay is held by Stop";

type Arguments = ConstructorParameters<typeof HostMailbox>;
type Ended = "ended" | { failed: string };
type Turn = { to: string; label?: string; text: string; end: (outcome: Ended) => void };

const wait = { timeout: UNIT_CONDITION_WAIT_MS };

let root: string;
let env: Record<string, string>;
let time: number;
let timers: { at: number; run: () => void }[];
let alerts: AlertInput[];
let cleared: string[];
let hosts: HostMailbox[];
/** Whether the Work Owner's project is loaded; its chat cannot be reached while it is not. */
let loaded: boolean;
/** The turns the Work Owner and Relay were handed; each stays open until the test ends it. */
let turns: Turn[];
let relayState: "free" | "busy" | { unreachable: string };
let pending: Promise<Ended>;

const owner = { run: { id: "run-owner" }, spec: { id: SPEC_ID }, title: "", chatGeneration: 1 };

const turn = (to: string, text: string, label?: string) => {
  let end: (outcome: Ended) => void = () => {};
  const ended = new Promise<Ended>((resolve) => {
    end = resolve;
  });
  turns.push({ to, text, end, ...(label ? { label } : {}) });
  return ended;
};

/** One project whose only chat is the spec's Work Owner. */
const projects = {
  all: () => [
    {
      closed: !loaded,
      state: {
        conversations: {
          sessions: [owner],
          worker: () => undefined,
          // Free whenever no turn of its own is open.
          mailFree: () => true,
          specChats: () => ({
            open: async () => owner,
            mail: async (_session: unknown, label: string, text: string) => {
              pending = turn(SPEC, text, label);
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
    deliverMail: async (text: string) => ({
      accepted: true,
      ended: turn("relay", text),
      automatic: false,
    }),
  }),
} as unknown as Arguments[2];

/** Starts Code60's mailbox on the store file under `root`, as the gateway does at start. */
const start = () => {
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

/** Moves the held clock to the next retry that waits on it, and runs it. */
const retry = async () => {
  await flush();
  const next = [...timers].sort((a, b) => a.at - b.at)[0];
  if (!next) throw new Error("No retry is waiting");
  timers = timers.filter((timer) => timer !== next);
  const waited = next.at - time;
  time = next.at;
  next.run();
  await flush();
  return waited;
};

const question = (questionId: string): SpecChatBuildQuestion => ({
  workflowId: WORKFLOW_ID,
  workflow: "Export build",
  questionId,
  task: "Export",
  question: "Which export format?",
});

/** Every row of the workflow's question, at any holder, that is waiting or in a turn. */
const held = (mailbox: HostMailbox) =>
  ([SPEC, "relay"] satisfies MailAddress[]).flatMap((address) => mailbox.list(address, OPEN));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-mail-e2e-"));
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
  loaded = true;
  turns = [];
  relayState = "free";
  pending = Promise.resolve("ended");
});

afterEach(async () => {
  for (const mailbox of hosts) mailbox.close();
  await rm(root, { recursive: true, force: true });
});

// Node.js 22.12 needs a flag for node:sqlite; the desktop app runs on Electron's newer Node.js.
describe.skipIf(!sqliteAvailable())("a workflow's waiting question, end to end", () => {
  it("is delivered to the Work Owner, and once more as a repeat when Code60 restarts mid-turn", async () => {
    const first = start();
    expect(postWorkflowQuestion(first, { specId: SPEC_ID }, question("q-1"))).toBe(true);
    expect(existsSync(code60Paths(env).mailbox)).toBe(true);

    // The Work Owner's turn carries the question; until that turn ends it is not delivered.
    await vi.waitFor(() => expect(turns).toHaveLength(1), wait);
    expect(turns[0]).toMatchObject({ to: SPEC, label: "Mail from Workflow" });
    expect(turns[0]?.text).toContain("Which export format?");
    expect(turns[0]?.text).toContain('"questionId":"q-1"');
    expect(turns[0]?.text).not.toContain(REPEAT);
    const [row] = first.list(SPEC);
    expect(row).toMatchObject({
      from: WORKFLOW,
      kind: "question",
      trust: "data",
      key: workflowQuestionKey("q-1", SPEC),
      state: "in_turn",
    });

    // Code60 stops while that turn runs: nothing says the Work Owner saw the question.
    first.close();
    expect(() => postWorkflowQuestion(first, { specId: SPEC_ID }, question("q-1"))).toThrow(
      "The mailbox is closed",
    );

    // After the restart the saved question is sent again by itself, marked as a possible repeat.
    const second = start();
    await vi.waitFor(() => expect(turns).toHaveLength(2), wait);
    expect(turns[1]).toMatchObject({ to: SPEC, label: "Mail from Workflow" });
    expect(turns[1]?.text).toContain(REPEAT);
    expect(turns[1]?.text).toContain("Which export format?");
    // The workflow still waits, so its sweep hands the question over again: the same row.
    expect(postWorkflowQuestion(second, { specId: SPEC_ID }, question("q-1"))).toBe(true);
    expect(second.list(SPEC)).toMatchObject([{ id: row?.id, state: "in_turn", tries: 0 }]);

    turns[1]?.end("ended");
    await vi.waitFor(
      () => expect(second.list(SPEC)).toMatchObject([{ id: row?.id, state: "delivered" }]),
      wait,
    );
    expect(turns).toHaveLength(2);

    // The Work Owner answers: the workflow waits on nothing, and its mail is settled.
    expect(settleWorkflowQuestions(second, WORKFLOW_ID, [])).toMatchObject([{ id: row?.id }]);
    expect(second.sent(WORKFLOW)).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("moves from a Work Owner that cannot be reached to Relay, then to the person, across a restart", async () => {
    let mailbox = start();
    // Posted while the Work Owner's project is open, tried after it closed.
    loaded = false;
    expect(postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question("q-2"))).toBe(false);
    loaded = true;
    relayState = "busy";
    // The Work Owner is in a turn of its own that fails to carry the mail: one failed try.
    expect(postWorkflowQuestion(mailbox, { specId: SPEC_ID }, question("q-2"))).toBe(true);
    await vi.waitFor(() => expect(turns).toHaveLength(1), wait);
    loaded = false;
    turns[0]?.end({ failed: "The provider needs sign-in" });
    await vi.waitFor(() => expect(mailbox.list(SPEC)).toMatchObject([{ tries: 1 }]), wait);

    // Each later try finds the project closed; the wait doubles from 5 s, and nobody else holds
    // the question while it is still tried at the Work Owner.
    const waits: number[] = [];
    for (let tries = 1; tries < MAILBOX_LIMITS.tries; tries++) {
      expect(held(mailbox)).toMatchObject([{ to: SPEC, from: WORKFLOW, tries }]);
      waits.push(await retry());
      // Code60 restarts halfway: the tries so far are kept, and the wait goes on from the store.
      if (tries === 3) {
        mailbox.close();
        timers = [];
        mailbox = start();
      }
    }
    expect(waits.slice(0, 3)).toEqual([5_000, 10_000, 20_000]);
    await vi.waitFor(
      () =>
        expect(mailbox.list(SPEC)).toMatchObject([{ state: "escalated", escalatedTo: "relay" }]),
      wait,
    );
    const [original] = mailbox.list(SPEC);
    expect(original).toMatchObject({ tries: MAILBOX_LIMITS.tries });

    // Relay holds it now, and only Relay; the person is not asked yet.
    expect(held(mailbox)).toMatchObject([
      { to: "relay", from: "code60", key: escalationKey(original?.id ?? ""), trust: "data" },
    ]);
    expect(turns).toHaveLength(1);
    expect(alerts).toEqual([]);

    // Relay cannot be reached either: after its tries the question ends in the Inbox, once.
    relayState = { unreachable: RELAY_STOPPED };
    mailbox.kick("relay");
    for (let tries = 1; tries < MAILBOX_LIMITS.tries; tries++) {
      await vi.waitFor(() => expect(mailbox.list("relay")).toMatchObject([{ tries }]), wait);
      expect(alerts).toEqual([]);
      await retry();
    }
    await vi.waitFor(
      () =>
        expect(mailbox.list("relay")).toMatchObject([
          { state: "escalated", escalatedTo: MAIL_PERSON, tries: MAILBOX_LIMITS.tries },
        ]),
      wait,
    );
    expect(held(mailbox)).toEqual([]);
    expect(turns).toHaveLength(1);
    // One alert, about the question the workflow posted and not the notice that passed it on.
    expect(alerts).toEqual([
      {
        dedupeKey: mailAlertKey(original?.id ?? ""),
        source: "mailbox",
        severity: "warning",
        title: "Message not delivered: Work Owner",
        detail: `From Workflow, question. Last try: ${RELAY_STOPPED}`,
        target: { kind: "page", id: "inbox" },
      },
    ]);

    // The person answers in the workflow: the question is settled everywhere, the alert goes.
    expect(settleWorkflowQuestions(mailbox, WORKFLOW_ID, [])).not.toEqual([]);
    expect(mailbox.sent(WORKFLOW)).toEqual([]);
    expect(cleared).toContain(mailAlertKey(original?.id ?? ""));
    expect(timers).toEqual([]);
  });
});
