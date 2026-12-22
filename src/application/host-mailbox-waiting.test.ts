import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAILBOX_PREVIEW_CHARACTERS, type MailAddress } from "../bridge/index.js";
import { HostMailbox } from "./host-mailbox.js";
import { HostSnapshots, type HostSnapshotsPorts } from "./host-snapshots.js";
import type { MailPost } from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";

const WORKSTREAM_ID = randomUUID();
const WORKFLOW = `workflow:${randomUUID()}` as const;
const NOW = new Date("2026-12-18T10:00:00.000Z");

type Arguments = ConstructorParameters<typeof HostMailbox>;

const sessions = [
  { run: { id: "run-chat" }, title: "Fix the build", chatGeneration: 1 },
  { run: { id: "run-owner" }, workstream: { id: WORKSTREAM_ID }, title: "", chatGeneration: 2 },
];
/** One open project: a chat that dispatched a worker, and a workstream's Work Owner. */
const project = {
  id: "project-1",
  closed: false,
  state: {
    workspace: { dir: "/work/project" },
    warnings: [],
    batches: new Map(),
    history: [
      { record: { id: "run-worker", firstPrompt: "Build it" } },
      { record: { id: "idle" } },
    ],
    replies: new Map(),
    workerQueues: new Map(),
    conversations: {
      sessions,
      worker: (id: string) => (id === "run-worker" ? { generation: 1 } : undefined),
    },
  },
};
const projects = { all: () => [project], current: project } as unknown as Arguments[1];
const relayChats = [
  { kind: "relay", run: { id: "run-relay" }, workers: ["run-relay-worker"] },
  { kind: "relay", customAgentId: "helper", run: { id: "run-helper" }, workers: [] },
];
const relay = {
  summaries: () => [{ id: "helper", name: "Helper", archived: false }],
  snapshots: () => relayChats,
} as unknown as Arguments[2];

const post = (to: MailAddress, overrides: Partial<MailPost> = {}): MailPost => ({
  from: WORKFLOW,
  to,
  kind: "question",
  trust: "act",
  text: "Which branch?",
  ...overrides,
});

let root: string;
let mailbox: HostMailbox;
let changes: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-mailbox-waiting-"));
  changes = 0;
  mailbox = new HostMailbox(
    {
      HOME: root,
      XDG_STATE_HOME: join(root, "state"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_DATA_HOME: join(root, "data"),
    },
    projects,
    relay,
    { now: () => NOW },
    () => changes++,
  );
});

afterEach(async () => {
  mailbox.close();
  await rm(root, { recursive: true, force: true });
});

// Node.js 22.12 needs a flag for node:sqlite; the desktop app runs on Electron's newer Node.js.
describe.skipIf(!sqliteAvailable())("waiting mail for the person", () => {
  it("counts what waits per conversation and tells the host when that changes", () => {
    expect(mailbox.waiting().size).toBe(0);
    mailbox.start();
    expect(mailbox.waiting().size).toBe(0);
    // Starting tells the host once, so senders that waited for the mailbox look again.
    expect(changes).toBe(1);
    changes = 0;

    mailbox.post(post("relay"));
    const first = mailbox.post(post("chat:run-chat"));
    mailbox.post(post("chat:run-chat", { kind: "notice", text: "Done" }));
    expect(changes).toBe(3);
    expect(Object.fromEntries(mailbox.waiting())).toEqual({ relay: 1, "chat:run-chat": 2 });

    mailbox.settle(first.id);
    expect(changes).toBeGreaterThan(3);
    expect(Object.fromEntries(mailbox.waiting())).toEqual({ relay: 1, "chat:run-chat": 1 });

    mailbox.close();
    expect(mailbox.waiting().size).toBe(0);
  });

  it("reads a mailbox with sender, kind, time, tries and the start of the text", () => {
    mailbox.start();
    expect(mailbox.read("relay")).toEqual([]);
    const sent = mailbox.post(post("relay", { text: `${"é".repeat(250)} end` }));
    mailbox.post(post("relay", { from: "chat:run-chat", kind: "result", text: "Built" }));
    const settled = mailbox.post(post("relay", { text: "Never mind" }));
    mailbox.settle(settled.id);

    expect(mailbox.read("relay")).toEqual([
      {
        id: sent.id,
        sender: "Workflow",
        kind: "question",
        acceptedAt: NOW.toISOString(),
        tries: 0,
        inTurn: false,
        text: "é".repeat(MAILBOX_PREVIEW_CHARACTERS),
      },
      expect.objectContaining({ sender: "Fix the build", kind: "result", text: "Built" }),
    ]);
    expect(mailbox.read("chat:run-chat")).toEqual([]);
  });

  it("puts the count on each chat, Relay, Custom Assistant and worker in the snapshot", () => {
    mailbox.start();
    mailbox.post(post("relay"));
    mailbox.post(post("assistant:helper"));
    mailbox.post(post("assistant:helper"));
    mailbox.post(post("chat:run-owner"));
    mailbox.post(post("worker:run-worker"));
    mailbox.post(post("worker:run-relay-worker"));

    const relayWorkers = {
      runs: [{ record: { id: "run-relay-worker" } }],
      liveIds: [],
      events: [],
    };
    const snapshots = new HostSnapshots({
      mailbox,
      projects: { ...projects, run: (_owner: unknown, read: () => unknown) => read() },
      relay: { ...relay, workerSnapshot: () => relayWorkers },
    } as unknown as HostSnapshotsPorts);

    expect(snapshots.projectSnapshot(false, true).runs).toEqual([
      expect.objectContaining({ mailbox: { waiting: 1 } }),
      expect.not.objectContaining({ mailbox: expect.anything() }),
    ]);
    const waiting = mailbox.waiting();
    expect(waiting.get("chat:run-owner")).toBe(1);
    // Mail to a removed spec's Work Owner is refused, so none is ever counted for one.
    expect(() => mailbox.post(post(`spec:${WORKSTREAM_ID}`))).toThrow("There is no mailbox at");
    expect(mailbox.waiting()).toEqual(waiting);
  });
});
