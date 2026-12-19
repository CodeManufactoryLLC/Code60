import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailAddress } from "../bridge/index.js";
import { code60Paths } from "../platform/index.js";
import type { AlertInput } from "./alerts.js";
import { HostMailbox } from "./host-mailbox.js";
import { MAILBOX_STORE_ALERT, mailAlertKey } from "./mailbox.js";
import { escalationKey, MAIL_PERSON, type MailPost } from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";

const SPEC_ID = randomUUID();
const SPEC: MailAddress = `spec:${SPEC_ID}`;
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
let opened: string[];

const sessions = [
  { run: { id: "run-chat" }, title: " Fix the build ", chatGeneration: 1 },
  { run: { id: "run-owner" }, spec: { id: SPEC_ID }, title: "", chatGeneration: 2 },
];

/** One open project with a project chat that dispatched a worker, and a spec's Work Owner. */
const projects = {
  all: () => [
    {
      closed: false,
      state: {
        conversations: {
          sessions,
          worker: (id: string) => (id === "run-worker" ? { generation: 1 } : undefined),
          mailFree: () => free,
          // The project's Work Owners: a spec's chat is the session that carries its id.
          specChats: () => ({
            open: async (specId: string) => {
              opened.push(specId);
              return sessions.find((session) => session.spec?.id === specId);
            },
            mail: async (session: unknown, label: string, text: string) => {
              turns.push({ session, label, text });
              return true;
            },
          }),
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
  opened = [];
});

afterEach(async () => {
  for (const mailbox of hosts) mailbox.close();
  await rm(root, { recursive: true, force: true });
});

// Node.js 22.12 needs a flag for node:sqlite; the desktop app runs on Electron's newer Node.js.
describe.skipIf(!sqliteAvailable())("host mailbox", () => {
  it("accepts mail only once started, and only for conversations that exist", () => {
    const mailbox = host();
    expect(() => mailbox.post(post("relay"))).toThrow("The mailbox has not started");
    mailbox.start();
    expect(cleared).toEqual([MAILBOX_STORE_ALERT]);

    for (const address of [
      "relay",
      ASSISTANT,
      CHAT,
      SPEC,
      WORKER,
      RELAY_WORKER,
    ] satisfies MailAddress[])
      expect(mailbox.post(post(address)).state).toBe("waiting");
    for (const address of [
      "assistant:old",
      "assistant:nobody",
      "chat:run-other",
      `spec:${randomUUID()}`,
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
    const toSpec = mailbox.post(post(SPEC));
    await vi.waitFor(() => {
      expect(mailbox.list(CHAT)).toMatchObject([{ id: toChat.id, state: "delivered" }]);
      expect(mailbox.list(SPEC)).toMatchObject([{ id: toSpec.id, state: "delivered" }]);
    });
    // The Work Owner is reached through its spec, the project chat through its run.
    expect(opened).toEqual([SPEC_ID]);
    expect(turns).toEqual([
      { session: sessions[0], label: "Mail from Relay", text: expect.stringContaining(toChat.id) },
      {
        session: sessions[1],
        label: "Mail from Workflow",
        text: expect.stringContaining(toSpec.id),
      },
    ]);
    expect(alerts).toEqual([]);
  });

  it("passes an ended conversation's mail to the next owner in line", async () => {
    const mailbox = host();
    mailbox.start();

    // A Work Owner's mail goes to Relay.
    const toSpec = mailbox.post(post(SPEC));
    await mailbox.closed(SPEC);
    expect(mailbox.list(SPEC)).toMatchObject([{ state: "escalated", escalatedTo: "relay" }]);
    expect(mailbox.list("relay")).toMatchObject([{ key: escalationKey(toSpec.id) }]);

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
    expect(alerts.find((alert) => alert.dedupeKey === mailAlertKey(toSpec.id))).toMatchObject({
      title: "Message not delivered: Work Owner",
      target: { kind: "conversation", id: "run-owner" },
    });

    mailbox.settle(toChat.id);
    expect(cleared).toContain(mailAlertKey(toChat.id));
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
