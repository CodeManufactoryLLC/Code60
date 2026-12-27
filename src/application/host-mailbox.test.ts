import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailAddress } from "../bridge/index.js";
import { code60Paths, privateDirectory } from "../platform/index.js";
import type { AlertInput } from "./alerts.js";
import { legacyScheduleMailKey, ScheduleHub, scheduleMailKey } from "./conversation-schedules.js";
import { HostMailbox } from "./host-mailbox.js";
import { HeldMail } from "./mail/held-mail.js";
import { MAILBOX_STORE_ALERT, Mailbox, mailAlertKey } from "./mailbox.js";
import { MAIL_PERSON, type MailPost, openMailboxStore } from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";

const SPEC: MailAddress = `spec:${randomUUID()}`;
const OWNER: MailAddress = "chat:run-owner";
const CHAT: MailAddress = "chat:run-chat";
const WORKER: MailAddress = "worker:run-worker";
const RELAY_WORKER: MailAddress = "worker:run-relay-worker";
const ASSISTANT: MailAddress = "assistant:helper";
const WORKFLOW = `workflow:${randomUUID()}` as const;

type Arguments = ConstructorParameters<typeof HostMailbox>;

let root: string;
let env: Record<string, string>;
let alerts: AlertInput[];
let cleared: string[];
let hosts: HostMailbox[];
/** Whether the project's chats are free for mail, and what they were handed. */
let free: boolean;
let turns: { session: unknown; label: string; text: string }[];

const sessions = [
  { run: { id: "run-chat" }, title: " Fix the build ", chatGeneration: 1 },
  { run: { id: "run-owner" }, campaign: { id: randomUUID() }, title: "", chatGeneration: 2 },
];

/** One open project with a project chat that dispatched a worker, and a campaign's Work Owner. */
const projects = {
  all: () => [
    {
      closed: false,
      state: {
        conversations: {
          sessions,
          worker: (id: string) => (id === "run-worker" ? { generation: 1 } : undefined),
          mailFree: () => free,
          sendMail: async (session: unknown, label: string, text: string) => {
            turns.push({ session, label, text });
            return true;
          },
          // The turn that carries the mail ends at once.
          deliverMail: async (_session: unknown, send: () => Promise<boolean>) => ({
            accepted: await send(),
            ended: Promise.resolve("ended"),
          }),
        },
      },
    },
  ],
  run: (_project: unknown, operation: () => unknown) => operation(),
} as unknown as Arguments[1];

const relay = {
  summaries: () => [
    { id: "helper", name: "Helper", archived: false },
    { id: "old", name: "Old", archived: true },
  ],
  snapshots: () => [
    { kind: "relay", workers: ["run-relay-worker"] },
    { kind: "relay", customAgentId: "helper", workers: [] },
  ],
} as unknown as Arguments[2];

const host = () => {
  const mailbox = new HostMailbox(env, projects, relay);
  mailbox.attachAlerts({
    publish: (input) => alerts.push(input),
    clear: (key) => cleared.push(key),
  });
  hosts.push(mailbox);
  return mailbox;
};

const post = (to: MailAddress, overrides: Partial<MailPost> = {}): MailPost => ({
  from: WORKFLOW,
  to,
  kind: "question",
  trust: "act",
  text: "Which branch?",
  ...overrides,
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-host-mailbox-"));
  env = {
    HOME: root,
    XDG_STATE_HOME: join(root, "state"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
  };
  alerts = [];
  cleared = [];
  hosts = [];
  free = false;
  turns = [];
});

afterEach(async () => {
  // A test's refusing mailbox or silenced warnings must not reach the next one.
  vi.restoreAllMocks();
  for (const mailbox of hosts) mailbox.close();
  await rm(root, { recursive: true, force: true });
});

// Node.js 22.12 needs a flag for node:sqlite; the desktop app runs on Electron's newer Node.js.
describe.skipIf(!sqliteAvailable())("host mailbox", () => {
  it("posts the worker results an earlier process held, in order, when it starts (#1159)", async () => {
    // What an earlier process held while its mailbox was full, before it stopped.
    const earlier = new HeldMail(join(dirname(code60Paths(env).mailbox), "held-mail.json"));
    for (const turn of [1, 2, 3])
      earlier.hold(CHAT, {
        route: "worker.updates",
        key: `worker:run-worker:${turn}:idle`,
        text: `turn ${turn}`,
      });
    await earlier.saved();
    const mailbox = host();
    mailbox.start();
    await vi.waitFor(() =>
      expect(mailbox.list(CHAT, ["waiting"]).map((row) => row.key)).toEqual([
        "worker:run-worker:1:idle",
        "worker:run-worker:2:idle",
        "worker:run-worker:3:idle",
      ]),
    );
    expect(mailbox.held.receivers()).toEqual([]);
    await mailbox.held.saved();
    const after = new HeldMail(join(dirname(code60Paths(env).mailbox), "held-mail.json"));
    await after.load();
    expect(after.receivers()).toEqual([]);
  });

  it("drops, with a counted warning, held results a forgotten or closed receiver cannot take (#1159)", async () => {
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const mailbox = host();
    mailbox.start();
    await mailbox.held.load();
    // The mailbox refuses everything, so nothing held can be posted or passed on.
    const refuse = vi.spyOn(Mailbox.prototype, "post").mockImplementation(() => {
      throw new Error("The mailbox is full");
    });
    for (const [to, turn] of [
      [ASSISTANT, 1],
      [ASSISTANT, 2],
      [CHAT, 1],
    ] as const)
      mailbox.held.hold(to, {
        route: "worker.updates",
        key: `worker:run-worker:${turn}:idle`,
        text: `turn ${turn}`,
      });
    await mailbox.forget(ASSISTANT);
    await mailbox.closed(CHAT);
    refuse.mockRestore();
    expect(mailbox.held.receivers()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      `2 held worker results for ${ASSISTANT} could not be posted and were dropped: its conversation was deleted`,
      expect.anything(),
    );
    expect(warn).toHaveBeenCalledWith(
      `1 held worker result for ${CHAT} could not be posted and was dropped: its conversation ended for good`,
      expect.anything(),
    );
    await mailbox.held.saved();
  });

  it("accepts mail only once started, and only for conversations that exist", () => {
    const mailbox = host();
    expect(() => mailbox.post(post("relay"))).toThrow("The mailbox has not started");
    mailbox.start();
    expect(cleared).toEqual([MAILBOX_STORE_ALERT]);

    for (const address of [
      "relay",
      ASSISTANT,
      CHAT,
      OWNER,
      WORKER,
      RELAY_WORKER,
    ] satisfies MailAddress[])
      expect(mailbox.post(post(address)).state).toBe("waiting");
    for (const address of [
      "assistant:old",
      "assistant:nobody",
      "chat:run-other",
      // No mail goes to a removed spec's Work Owner.
      SPEC,
      "worker:run-other",
    ] satisfies MailAddress[])
      expect(() => mailbox.post(post(address))).toThrow(`There is no mailbox at ${address}`);
  });

  it("holds mail without counting a try while its receiver is busy or not served, across a restart", async () => {
    const first = host();
    first.start();
    // The chat is in a turn; Relay, Custom Assistants and workers have no adapter yet.
    const sent = first.post(post(CHAT));
    const others = (["relay", ASSISTANT, WORKER] satisfies MailAddress[]).map((address) =>
      first.post(post(address)),
    );
    first.kick(CHAT);
    first.close();
    expect(() => first.post(post(CHAT))).toThrow("The mailbox is closed");

    const second = host();
    second.start();
    expect(second.list(CHAT)).toMatchObject([{ id: sent.id, state: "waiting", tries: 0 }]);
    for (const other of others)
      expect(second.list(other.to)).toMatchObject([{ id: other.id, state: "waiting", tries: 0 }]);
    expect(turns).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("hands a project chat's and a Work Owner's mail to their chat at a free turn", async () => {
    free = true;
    const mailbox = host();
    mailbox.start();
    const toChat = mailbox.post(post(CHAT, { from: "relay", kind: "request" }));
    const toOwner = mailbox.post(post(OWNER));
    await vi.waitFor(() => {
      expect(mailbox.list(CHAT)).toMatchObject([{ id: toChat.id, state: "delivered" }]);
      expect(mailbox.list(OWNER)).toMatchObject([{ id: toOwner.id, state: "delivered" }]);
    });
    expect(turns).toEqual([
      { session: sessions[0], label: "Mail from Relay", text: expect.stringContaining(toChat.id) },
      {
        session: sessions[1],
        label: "Mail from Workflow",
        text: expect.stringContaining(toOwner.id),
      },
    ]);
    expect(alerts).toEqual([]);
  });

  it("passes an ended conversation's mail to the next owner in line", async () => {
    const mailbox = host();
    mailbox.start();

    // A worker's mail goes to the conversation that dispatched it.
    mailbox.post(post(WORKER));
    mailbox.post(post(RELAY_WORKER));
    await mailbox.closed(WORKER);
    await mailbox.closed(RELAY_WORKER);
    expect(mailbox.list(WORKER)).toMatchObject([{ state: "escalated", escalatedTo: CHAT }]);
    expect(mailbox.list(RELAY_WORKER)).toMatchObject([{ escalatedTo: "relay" }]);
    expect(alerts).toEqual([]);

    // A project chat's, a Custom Assistant's and Relay's go to the person.
    const toChat = mailbox.post(post(CHAT, { from: "relay", kind: "request" }));
    const toAssistant = mailbox.post(post(ASSISTANT));
    await mailbox.closed(CHAT);
    await mailbox.closed(ASSISTANT);
    await mailbox.closed("relay");
    expect(mailbox.list(CHAT, ["waiting"])).toEqual([]);
    expect(mailbox.list("relay").every((row) => row.escalatedTo === MAIL_PERSON)).toBe(true);
    expect(alerts.slice(0, 3)).toEqual([
      // The notice that reached the chat from its worker names the worker's message.
      expect.objectContaining({ title: "Message not delivered: Worker" }),
      {
        dedupeKey: mailAlertKey(toChat.id),
        source: "mailbox",
        severity: "warning",
        title: "Message not delivered: Fix the build",
        detail: "From Relay, request. That conversation has ended.",
        target: { kind: "conversation", id: "run-chat" },
      },
      {
        dedupeKey: mailAlertKey(toAssistant.id),
        source: "mailbox",
        severity: "warning",
        title: "Message not delivered: Helper",
        detail: "From Workflow, question. That conversation has ended.",
        target: { kind: "custom-agent", id: "helper" },
      },
    ]);
    mailbox.settle(toChat.id);
    expect(cleared).toContain(mailAlertKey(toChat.id));
  });

  it("withdraws a message between agents when its Work Owner ends, and tells no one", async () => {
    const mailbox = host();
    mailbox.start();
    const key = "agent-message:m-1:relay";
    const message = mailbox.post(post(OWNER, { from: "code60", kind: "request", key }));
    const other = mailbox.post(post(OWNER, { from: "relay", kind: "request" }));
    await mailbox.closed(OWNER);
    // Its record is offered again when the Work Owner is back; other mail goes to the person.
    expect(mailbox.list(OWNER)).toMatchObject([
      { id: message.id, state: "settled" },
      { id: other.id, state: "escalated", escalatedTo: MAIL_PERSON },
    ]);
    expect(alerts.map((alert) => alert.dedupeKey)).toEqual([mailAlertKey(other.id)]);
  });

  it("drops what an earlier Code60 left waiting for a spec's Work Owner, without an alert", async () => {
    const path = code60Paths(env).mailbox;
    await privateDirectory(dirname(path));
    const before = openMailboxStore(path, { exists: () => true });
    const old = [
      before.insert(post(SPEC, { from: "code60", kind: "request", key: "decision:1" })),
      before.insert(post(SPEC)),
    ];
    before.close();

    free = true;
    const mailbox = host();
    mailbox.start();
    mailbox.kick(SPEC);
    await vi.waitFor(() =>
      expect(mailbox.list(SPEC)).toMatchObject(old.map(({ id }) => ({ id, state: "settled" }))),
    );
    expect(turns).toEqual([]);
    expect(mailbox.list("relay")).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("serves Relay, a Custom Assistant and workers once their receivers are attached", async () => {
    type Hooks = Parameters<Arguments[2]["attachMail"]>[0];
    let hooks: Hooks = {};
    const sent: { to: string; text: string; sender: unknown; scope?: unknown }[] = [];
    let scope: unknown;
    let state: "free" | "busy" = "busy";
    const turn = (to: string) => async (text: string, sender: unknown) => {
      sent.push({ to, text, sender, scope });
      return { accepted: true, ended: Promise.resolve("ended" as const) };
    };
    const queues = (owner: string) => ({
      mailState: () => state,
      deliverMail: (runId: string, text: string, sender: unknown) =>
        turn(`${owner}:${runId}`)(text, sender),
    });
    const agents = {
      ...relay,
      attachMail: (attached: Hooks) => {
        hooks = attached;
      },
      mailTarget: async (address: MailAddress) => ({
        mailState: () => state,
        // Every message waiting goes, oldest first, unless Relay cannot be told.
        mailChoice: (waiting: readonly { id: string }[]) =>
          typeof state === "object" ? state : { ids: waiting.map((row) => row.id) },
        deliverMail: turn(address),
      }),
      workerMail: (runId: string) => (runId === "run-relay-worker" ? queues("relay") : undefined),
    } as unknown as Arguments[2];
    const scoped = {
      ...projects,
      run: (project: unknown, operation: () => unknown) => {
        scope = project;
        try {
          return operation();
        } finally {
          scope = undefined;
        }
      },
    } as unknown as Arguments[1];
    const runs = { workerMessages: queues("project"), workerMail: undefined };
    const mailbox = new HostMailbox(env, scoped, agents);
    hosts.push(mailbox);
    mailbox.attachReceivers(runs as never);
    mailbox.start();
    expect(runs.workerMail).toBe(hooks.worker);

    const addresses = ["relay", ASSISTANT, WORKER, RELAY_WORKER] satisfies MailAddress[];
    for (const address of addresses) mailbox.post(post(address));
    await mailbox.closed("chat:nobody");
    // Each is in a turn: the mail waits, and no try is counted.
    for (const address of addresses)
      expect(mailbox.list(address)).toMatchObject([{ state: "waiting", tries: 0 }]);
    expect(sent).toEqual([]);

    // Each turn's end is told through the hooks, and the waiting mail goes at that free turn.
    state = "free";
    hooks.turnEnded?.("relay");
    hooks.turnEnded?.(ASSISTANT);
    hooks.worker?.turnEnded?.("run-worker");
    hooks.worker?.turnEnded?.("run-relay-worker");
    await vi.waitFor(() => {
      for (const address of addresses)
        expect(mailbox.list(address)).toMatchObject([{ state: "delivered" }]);
    });
    expect(sent.map((entry) => entry.to).sort()).toEqual(
      ["relay", ASSISTANT, "project:run-worker", "relay:run-relay-worker"].sort(),
    );
    // Sent as mail, never as the person; a project worker's in its own project's scope.
    for (const entry of sent)
      expect(entry.sender).toMatchObject({ automatic: true, from: { id: "mailbox" } });
    const project = sent.find((entry) => entry.to === "project:run-worker");
    expect(project?.scope).toMatchObject({ closed: false });
    expect(sent.find((entry) => entry.to === "relay:run-relay-worker")?.scope).toBeUndefined();

    // A finished worker and an archived assistant pass their waiting mail on.
    state = "busy";
    mailbox.post(post(RELAY_WORKER, { text: "Still there?" }));
    mailbox.post(post(ASSISTANT, { text: "Still there?" }));
    hooks.worker?.finished?.("run-relay-worker");
    hooks.closed?.(ASSISTANT);
    await vi.waitFor(() => {
      expect(mailbox.list(RELAY_WORKER).at(-1)).toMatchObject({ escalatedTo: "relay" });
      expect(mailbox.list(ASSISTANT).at(-1)).toMatchObject({ escalatedTo: MAIL_PERSON });
    });
  });

  it("settles a paused or ended schedule's waiting run for a chat, open or not (#1113)", () => {
    const hub = new ScheduleHub();
    const mailbox = new HostMailbox(env, projects, { ...relay, schedules: hub } as Arguments[2]);
    hosts.push(mailbox);
    const PAUSED = "sched-0000abcd";
    // Before the mailbox starts, nothing can be read or settled, and nothing throws.
    expect(() => hub.withdrawn({ kind: "chat", id: "chat-1" }, PAUSED)).not.toThrow();
    mailbox.start();
    const runs = (...ids: string[]) =>
      ids.map((scheduleId) => ({ scheduleId, dueAt: "d", merged: 0 }));
    const schedule = (to: MailAddress, key: string, text = "A schedule run came due.") =>
      mailbox.post(post(to, { from: "code60", key, text }));
    const paused = schedule(CHAT, scheduleMailKey(runs(PAUSED, "sched-1111abcd")));
    const other = schedule(CHAT, scheduleMailKey(runs("sched-1111abcd")));
    // Its text names the paused schedule, as an owner's own brief may: only the key counts.
    const told = schedule(
      CHAT,
      scheduleMailKey(runs("sched-2222abcd")),
      `- Schedule ${PAUSED} "Check" (once), due.\n  Each run: Check.`,
    );
    // An earlier Code60's key names no schedules: the check before delivery looks at it.
    const legacy = schedule(CHAT, legacyScheduleMailKey(runs(PAUSED)));
    const relayRun = schedule("relay", scheduleMailKey(runs(PAUSED)));
    const notSchedule = schedule(OWNER, `feedback:${PAUSED}`);
    const waiting = (to: MailAddress) => mailbox.list(to, ["waiting"]).map((row) => row.id);
    // Relay and the assistants read their runs when their turn starts: only a chat's is settled.
    hub.withdrawn({ kind: "relay" }, PAUSED);
    expect(waiting(CHAT)).toHaveLength(4);
    hub.withdrawn({ kind: "chat", id: "chat-1" }, PAUSED);
    expect(waiting(CHAT)).toEqual([other.id, told.id, legacy.id]);
    expect(mailbox.list(CHAT, ["settled"]).map((row) => row.id)).toEqual([paused.id]);
    expect(waiting("relay")).toEqual([relayRun.id]);
    expect(waiting(OWNER)).toEqual([notSchedule.id]);

    // Open, the chat's own address only, and the other runs that message carried go again.
    const open = hub.for({ kind: "chat", id: "chat-2" });
    let address = OWNER;
    open.address = () => address;
    open.onDue = vi.fn();
    const elsewhere = schedule(CHAT, scheduleMailKey(runs("sched-3333abcd")));
    hub.withdrawn({ kind: "chat", id: "chat-2" }, "sched-3333abcd");
    expect(waiting(CHAT)).toContain(elsewhere.id);
    expect(open.onDue).not.toHaveBeenCalled();
    address = CHAT;
    hub.withdrawn({ kind: "chat", id: "chat-2" }, "sched-3333abcd");
    expect(waiting(CHAT)).not.toContain(elsewhere.id);
    expect(open.onDue).toHaveBeenCalledOnce();
  });

  it("raises one alert and refuses mail when the mailbox file cannot be opened", async () => {
    const path = code60Paths(env).mailbox;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "not a database", { mode: 0o600 });
    const mailbox = host();
    mailbox.start();
    mailbox.start();

    expect(alerts).toMatchObject([
      { dedupeKey: MAILBOX_STORE_ALERT, source: "mailbox", severity: "error" },
    ]);
    expect(() => mailbox.post(post("relay"))).toThrow("The mailbox could not be opened");
    expect(mailbox.list("relay")).toEqual([]);
    await mailbox.closed("relay");
  });
});
