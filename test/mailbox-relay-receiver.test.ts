import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApplicationAgents } from "../src/application/application-agents.js";
import { HeldMail } from "../src/application/mail/held-mail.js";
import { Mailbox, type MailReceiver } from "../src/application/mailbox.js";
import { relayMailReceiver, type SystemTurns } from "../src/application/mailbox-relay-receiver.js";
import { type MailAddress, systemActor } from "../src/bridge/index.js";
import { DEFAULT_CONFIG, defaultDeps, type PromptSender } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";
import { attachRelayMailbox } from "./support/relay-mailbox.js";

// The mailbox receiver of Relay and the Custom Assistants, against their real conversations.

let root: string;
let agents: FakeAgents;
let host: ApplicationAgents;
const config = { ...DEFAULT_CONFIG, agents: { claude: DEFAULT_CONFIG.agents.claude! } };
/** Stands in for the sender the wiring passes: automatic, from a named part of Code60. */
const sender: PromptSender = { channel: "update", from: systemActor("line"), automatic: true };
const MAIL = "--- Mail (1) ---\nfrom spec:build: the base branch moved";
/** A turn whose text holds this stays open until the test ends it. */
const HANG = "HANG";
/** Another sender of mail to Relay: a workflow. */
const BUILD = randomUUID();

const wait = { timeout: UNIT_CONDITION_WAIT_MS };
const relaySession = () => agents.sessions[0]!;
const relayRun = () => host.snapshots()[0]!.run!;
const relayIdle = () => vi.waitFor(() => expect(relayRun().status).toBe("idle"), wait);
const receiverOf = (address: MailAddress, systemTurns?: SystemTurns) =>
  relayMailReceiver({ target: (to) => host.mailTarget(to), sender, systemTurns }, address);
/** The receiver of a conversation that can take mail: neither gone nor unreachable. */
async function open(address: MailAddress = "relay"): Promise<MailReceiver> {
  const receiver = await receiverOf(address);
  if (typeof receiver === "string" || "unreachable" in receiver)
    throw new Error(`Expected a receiver, got ${JSON.stringify(receiver)}`);
  return receiver;
}
const send = (text: string) => host.action({ type: "send", id: relayRun().id, text });
/** Calls one of Relay's tools through its gateway, as Relay's session would. */
async function tool(name: string, args: unknown = {}) {
  const server = relaySession().spec?.mcpServers?.find((entry) => entry.name === "code60");
  if (!server || "type" in server) throw new Error("Missing Relay gateway");
  const env = Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value]));
  const response = await fetch(env.CODE60_MCP_GATEWAY_URL!, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.CODE60_MCP_GATEWAY_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ name, arguments: args }),
  });
  const body = (await response.json()) as { error?: string; result?: unknown };
  if (!response.ok) throw new Error(body.error);
  return body.result as Record<string, unknown>;
}

/** Relay and the assistants of one backend process, over the state under `root`. */
async function startHost(before?: () => void, deps = defaultDeps()): Promise<void> {
  agents = new FakeAgents((text) => (text.includes(HANG) ? "hang" : "end_turn"));
  const git = new FakeGit();
  git.repoInfo = async () => {
    throw new Error("not Git");
  };
  host = new ApplicationAgents(
    { ...deps, agents, git, processes: new FakeProcesses() },
    { XDG_STATE_HOME: join(root, "state") },
    vi.fn(),
    { confirm: async () => true },
    undefined,
  );
  host.attachMcpGateway(createMcpGateway);
  // What a test wires before Relay first connects, as the backend attaches its mailbox.
  before?.();
  await host.sync("claude", config);
  await relayIdle();
}

/**
 * Holds every held-mail file read until the returned function is called, so the read can finish
 * after Relay or an assistant first connected.
 */
function gateHeldReads(): () => void {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  vi.spyOn(heldPrototype, "read").mockImplementation(async function (this: HeldMail) {
    await opened;
    return heldRead.call(this);
  });
  return open;
}

/** The real read, taken once: a second spy on the same method would wrap the first. */
const heldPrototype = HeldMail.prototype as unknown as { read(): Promise<void> };
const heldRead = heldPrototype.read;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-mailbox-relay-")));
  await mkdir(join(root, "target"));
  await startHost();
});
afterEach(async () => {
  // A test's refusing mailbox or held read gate must not reach the next test.
  vi.restoreAllMocks();
  await host.shutdown(true);
  await rm(root, { recursive: true, force: true });
});

it("does not acknowledge mail when an earlier turn ends late", async () => {
  await host.shutdown(true);
  const deps = defaultDeps();
  deps.clock = new FakeClock();
  let entered!: () => void;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const append = deps.fs.appendFile;
  deps.fs.appendFile = async (path, data, options) => {
    if (
      path.endsWith("events.jsonl") &&
      data
        .trim()
        .split("\n")
        .some((line) => {
          const event = JSON.parse(line);
          return event.type === "turnEnd" && event.turn === 1;
        })
    ) {
      entered();
      await gate;
    }
    return append(path, data, options);
  };
  await startHost(undefined, deps);
  try {
    await send("Earlier request");
    await held;
    await relayIdle();
    const receiver = await open();
    const delivery = receiver.deliver(`${MAIL} ${HANG}`);
    await vi.waitFor(() => expect(relaySession().prompts).toHaveLength(2), wait);
    release();
    const turn = await delivery;
    expect(turn.accepted).toBe(true);
    const ended = vi.fn();
    void turn.ended.then(ended);
    await Promise.resolve();
    expect(ended).not.toHaveBeenCalled();
    expect(receiver.free()).toBe(false);
    relaySession().endTurn("end_turn");
    expect(await turn.ended).toBe("ended");
    await relayIdle();
    expect((await open()).free()).toBe(true);
    const followUp = await (await open()).deliver(MAIL);
    expect(followUp.accepted).toBe(true);
    expect(await followUp.ended).toBe("ended");
  } finally {
    release();
  }
});

it("delivers Relay's mail between turns, as automatic activity", async () => {
  const turnEnded = vi.fn();
  host.attachMail({ turnEnded });
  await send(`${HANG} first`);
  await vi.waitFor(() => expect(relayRun().status).toBe("running"), wait);
  // Relay tells the mailbox at each idle event of its run, and one from the setup may still
  // arrive after the hook was attached: only calls from here on are about this turn.
  const told = turnEnded.mock.calls.length;
  // In a turn: the mail waits, and the turn is neither cancelled nor steered.
  const busy = await open();
  expect(busy.free()).toBe(false);
  const refused = await busy.deliver(MAIL);
  expect(refused.accepted).toBe(false);
  expect(await refused.ended).toEqual({ failed: "The conversation is not free" });
  expect(relaySession().prompts).toHaveLength(1);
  expect(relaySession().cancels).toBe(0);
  expect(turnEnded).toHaveBeenCalledTimes(told);

  relaySession().endTurn("end_turn");
  await relayIdle();
  await vi.waitFor(() => expect(turnEnded.mock.calls.length).toBeGreaterThan(told), wait);
  expect(turnEnded).toHaveBeenLastCalledWith("relay");

  const receiver = await open();
  expect(receiver.free()).toBe(true);
  const turn = await receiver.deliver(`${MAIL} ${HANG}`);
  expect(turn.accepted).toBe(true);
  expect(relaySession().prompts.map((text) => text.split("\n").at(-1))).toEqual([
    `${HANG} first`,
    `from spec:build: the base branch moved ${HANG}`,
  ]);
  // Delivered only when the turn that carries it is over; one batch per turn until then.
  const ended = vi.fn();
  void turn.ended.then(ended);
  await Promise.resolve();
  expect(ended).not.toHaveBeenCalled();
  expect((await open()).free()).toBe(false);
  relaySession().endTurn("end_turn");
  expect(await turn.ended).toBe("ended");

  // The transcript holds it as automatic activity from its sender, not as the person's message.
  const prompts = host
    .snapshots()[0]!
    .events.flatMap(({ event }) => (event.type === "prompt" ? [event] : []));
  const mail = prompts.find((event) => event.text.includes("--- Mail (1) ---"));
  expect(mail?.origin).toBe("automatic");
  expect(mail?.message?.from).toEqual(sender.from);
  expect(prompts.find((event) => event.text.includes(`${HANG} first`))?.origin).toBeUndefined();
  expect(relaySession().cancels).toBe(0);
});

it("sends a waiting Debugger brief before other mail, and other mail before worker results, from the lasting mailbox", async () => {
  host.attachIncidents({ call: async () => ({ outcome: "ok" }) });
  const mailbox = attachRelayMailbox(host, { XDG_STATE_HOME: join(root, "state") });
  await send("First task");
  await relayIdle();
  const context = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope: context.scope,
    requestId: "first",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: `${HANG} work`,
  });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true), wait);
  await send(`${HANG} second`);
  await vi.waitFor(() => expect(relayRun().status).toBe("running"), wait);
  // In Relay's turn the worker's result and another conversation's mail wait in its mailbox.
  agents.sessions[1]?.endTurn("end_turn");
  await vi.waitFor(
    () => expect(mailbox.read("relay").some((row) => row.kind === "result")).toBe(true),
    wait,
  );
  mailbox.post({
    from: `workflow:${BUILD}`,
    to: "relay",
    kind: "notice",
    trust: "data",
    text: "the base branch moved",
  });
  const before = relaySession().prompts.length;
  relaySession().endTurn("end_turn");
  await vi.waitFor(() => expect(relaySession().prompts).toHaveLength(before + 2), wait);
  expect(relaySession().prompts[before]).toContain("the base branch moved");
  expect(relaySession().prompts[before + 1]).toContain(`originating task ${worker.taskId}`);
  await relayIdle();

  // A brief posted beside other mail goes first, before the mail that was there before it.
  mailbox.post({
    from: `workflow:${BUILD}`,
    to: "relay",
    kind: "notice",
    trust: "data",
    text: "the checks passed",
  });
  expect(await host.briefRelay("Incident brief first")).toBe(true);
  await vi.waitFor(() => expect(relaySession().prompts).toHaveLength(before + 4), wait);
  expect(relaySession().prompts[before + 2]).toContain("Incident brief first");
  expect(relaySession().prompts[before + 3]).toContain("the checks passed");
  await relayIdle();
  await tool("code60_stop_agent", {
    scope: (await tool("code60_get_context")).scope,
    runId: worker.runId,
  });
});

it("holds a worker result a full mailbox refused on disk, and posts it after a restart (#1159)", async () => {
  vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const env = { XDG_STATE_HOME: join(root, "state") };
  const first = attachRelayMailbox(host, env);
  await send("First task");
  await relayIdle();
  const context = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope: context.scope,
    requestId: "full",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: `${HANG} work`,
  });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true), wait);
  // The mailbox is full when the worker's turn ends, and still full when Code60 starts again.
  const full = vi.spyOn(Mailbox.prototype, "post").mockImplementation(() => {
    throw new Error("The mailbox at relay is full");
  });
  agents.sessions[1]?.endTurn("end_turn");
  await vi.waitFor(() => expect(full).toHaveBeenCalled(), wait);
  expect(first.read("relay").some((row) => row.kind === "result")).toBe(false);
  await first.held.saved();
  // Code60 stops, and a new process starts over the same files: the mailbox is attached before
  // Relay first connects, and its file is still being read when Relay connects.
  await host.shutdown(true);
  first.close();
  const read = gateHeldReads();
  let again = first;
  await startHost(() => {
    again = attachRelayMailbox(host, env);
  });
  read();
  await again.held.saved(); // Relay connected and its mailbox started; the result is still held, not dropped.
  expect(again.held.waiting("relay").map((post) => post.text)).toEqual([
    expect.stringContaining(`Worker ${worker.runId} `),
  ]);
  // Once the mailbox takes mail, the next pass posts it, and Relay is sent it.
  full.mockRestore();
  const before = relaySession().prompts.length;
  await send("Second task");
  await vi.waitFor(
    () =>
      expect(relaySession().prompts.slice(before).join("\n")).toContain(`Worker ${worker.runId} `),
    wait,
  );
  expect(again.held.receivers()).toEqual([]);
});

it("keeps an assistant's held worker results through a restart and its first connect (#1159)", async () => {
  vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const env = { XDG_STATE_HOME: join(root, "state") };
  const first = attachRelayMailbox(host, env);
  const { agent } = await host.manage({ type: "create", name: "Helper", instructions: "Help." });
  const address: MailAddress = `assistant:${agent!.id}`;
  // An earlier process held a result of one of the assistant's tasks, the mailbox being full.
  const full = vi.spyOn(Mailbox.prototype, "post").mockImplementation(() => {
    throw new Error("The mailbox is full");
  });
  first.held.hold(address, {
    route: "worker.updates",
    key: "worker.updates:earlier-task:earlier-run:1",
    text: "- Worker earlier-run: idle after turn 1",
  });
  await first.held.saved();
  await host.shutdown(true);
  first.close();
  // The new process attaches its mailbox, still full, and the assistant connects while the file
  // is still being read.
  const read = gateHeldReads();
  let again = first;
  await startHost(() => {
    again = attachRelayMailbox(host, env);
  });
  const receiver = await open(address);
  await vi.waitFor(() => expect(receiver.free()).toBe(true), wait);
  read();
  await again.held.saved();
  expect(again.held.waiting(address).map((post) => post.key)).toEqual([
    "worker.updates:earlier-task:earlier-run:1",
  ]);
  full.mockRestore();
});

it("withdraws an assistant's held worker results when a person pauses it (#1159)", async () => {
  vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const mailbox = attachRelayMailbox(host, { XDG_STATE_HOME: join(root, "state") });
  await mailbox.held.load();
  const { agent } = await host.manage({ type: "create", name: "Helper", instructions: "Help." });
  const address: MailAddress = `assistant:${agent!.id}`;
  const receiver = await open(address);
  await vi.waitFor(() => expect(receiver.free()).toBe(true), wait);
  // A result of its worker waits, held while the mailbox is full; then the person pauses it.
  vi.spyOn(Mailbox.prototype, "post").mockImplementation(() => {
    throw new Error("The mailbox is full");
  });
  mailbox.held.hold(address, {
    route: "worker.updates",
    key: "worker.updates:its-task:its-run:1",
    text: "- Worker its-run: idle after turn 1",
  });
  await host.manage({ type: "pause", id: agent!.id, revision: agent!.revision });
  expect(mailbox.held.waiting(address)).toEqual([]);
  await mailbox.held.saved();
});

it("keeps Relay's waiting worker results through a shutdown, for the next start (#1159)", async () => {
  const env = { XDG_STATE_HOME: join(root, "state") };
  const mailbox = attachRelayMailbox(host, env);
  await send("First task");
  await relayIdle();
  const context = await tool("code60_get_context");
  await tool("code60_dispatch_agent", {
    scope: context.scope,
    requestId: "waiting",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: `${HANG} work`,
  });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true), wait);
  // Relay is in a turn when the worker's result arrives, so the result waits.
  await send(`${HANG} busy`);
  await vi.waitFor(() => expect(relayRun().status).toBe("running"), wait);
  agents.sessions[1]?.endTurn("end_turn");
  const waiting = () => mailbox.read("relay").filter((row) => row.kind === "result");
  await vi.waitFor(() => expect(waiting()).toHaveLength(1), wait);
  await host.shutdown(true);
  expect(waiting()).toHaveLength(1);
});

it("holds a worker result past 256 waiting, with no capacity error (#1159)", async () => {
  vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const mailbox = attachRelayMailbox(host, { XDG_STATE_HOME: join(root, "state") });
  await send("First task");
  await relayIdle();
  const context = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope: context.scope,
    requestId: "many",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: `${HANG} work`,
  });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true), wait);
  // The mailbox is full, and 256 results of an earlier process already wait for Relay.
  vi.spyOn(Mailbox.prototype, "post").mockImplementation(() => {
    throw new Error("The mailbox at relay is full");
  });
  for (let index = 0; index < 256; index += 1)
    mailbox.held.hold("relay", {
      route: "worker.updates",
      key: `worker.updates:earlier:run-${index}:1`,
      text: `- Worker run-${index}`,
    });
  agents.sessions[1]?.endTurn("end_turn");
  await vi.waitFor(() => expect(mailbox.held.waiting("relay")).toHaveLength(257), wait);
  expect(mailbox.held.waiting("relay").at(-1)?.text).toContain(`Worker ${worker.runId} `);
  expect(host.snapshots()[0]?.error ?? null).toBeNull();
});

it("is unreachable while Stop holds Relay, escalation is off or no system turns are left", async () => {
  await send("A request");
  await relayIdle();
  // A person's Cancel holds every automatic turn until their next message.
  await host.action({ type: "cancel", id: relayRun().id });
  expect(await receiverOf("relay")).toEqual({
    unreachable: "The person stopped it; it takes mail again once they write to it",
  });
  const turnEnded = vi.fn();
  host.attachMail({ turnEnded });
  const told = turnEnded.mock.calls.length;
  await send("Carry on");
  // Their message releases it: when its turn ends, the mailbox is told to look again. The run can
  // read idle before that turn starts, so the turn and then the call are waited on.
  await vi.waitFor(() => expect(relaySession().prompts.join("\n")).toContain("Carry on"), wait);
  await relayIdle();
  await vi.waitFor(() => expect(turnEnded.mock.calls.length).toBeGreaterThan(told), wait);
  expect(turnEnded).toHaveBeenLastCalledWith("relay");

  let refused: string | undefined = "Relay escalation is off";
  const systemTurns = { refused: () => refused, used: vi.fn() };
  expect(await receiverOf("relay", systemTurns)).toEqual({ unreachable: refused });
  refused = "No system turns are left today";
  expect(await receiverOf("relay", systemTurns)).toEqual({ unreachable: refused });
  expect(relaySession().prompts.join("\n")).not.toContain(MAIL);
  expect(systemTurns.used).not.toHaveBeenCalled();

  // Allowed again: the mail turn is counted with the other system turns, once.
  refused = undefined;
  const receiver = await receiverOf("relay", systemTurns);
  if (typeof receiver === "string" || !("free" in receiver)) throw new Error("Expected a receiver");
  const turn = await receiver.deliver(MAIL);
  expect(turn.accepted).toBe(true);
  expect(await turn.ended).toBe("ended");
  expect(systemTurns.used).toHaveBeenCalledOnce();

  // Stop disconnects Relay: a failed try, not a lost message.
  await relayIdle();
  await host.action({ type: "stop", id: relayRun().id });
  expect(await receiverOf("relay")).toHaveProperty("unreachable");
});

it("gives back mail whose turn the person cancels", async () => {
  const turn = await (await open()).deliver(`${MAIL} ${HANG}`);
  expect(turn.accepted).toBe(true);
  await host.action({ type: "cancel", id: relayRun().id });
  expect(await turn.ended).toHaveProperty("failed");
});

it("delivers a Custom Assistant's mail, and reports it gone once it is archived", async () => {
  const closed = vi.fn();
  const turnEnded = vi.fn();
  host.attachMail({ closed, turnEnded });
  const { agent } = await host.manage({ type: "create", name: "Helper", instructions: "Help." });
  const address: MailAddress = `assistant:${agent!.id}`;
  // Not open yet: its mailbox opens it in the background, as a run of its schedules does.
  let receiver = await open(address);
  await vi.waitFor(() => expect(receiver.free()).toBe(true), wait);
  const turn = await receiver.deliver(`${MAIL} ${HANG}`);
  expect(turn.accepted).toBe(true);
  const session = agents.sessions[1]!;
  expect(session.prompts).toHaveLength(1);
  expect(session.prompts[0]).toContain(MAIL);
  expect(relaySession().prompts).toEqual([]);
  // Its turn runs: more mail waits for it to end.
  receiver = await open(address);
  expect(receiver.free()).toBe(false);
  session.endTurn("end_turn");
  expect(await turn.ended).toBe("ended");
  await vi.waitFor(() => expect(turnEnded).toHaveBeenCalledWith(address), wait);
  const assistant = host.snapshots().find((chat) => chat.customAgentId === agent!.id);
  const prompt = assistant?.events.flatMap(({ event }) => (event.type === "prompt" ? [event] : []));
  expect(prompt?.map((event) => event.origin)).toEqual(["automatic"]);
  expect(session.cancels).toBe(0);

  // Archived, it ended for good: its mailbox is closed and its waiting mail passed on.
  await host.manage({ type: "archive", id: agent!.id, revision: agent!.revision });
  expect(closed).toHaveBeenCalledWith(address);
  expect(await receiverOf(address)).toBe("gone");
  expect(await receiverOf("assistant:00000000-0000-4000-8000-000000000000")).toBe("gone");
});

it("serves only Relay and Custom Assistant addresses", async () => {
  expect(await receiverOf("worker:some-run")).toBe("unwired");
  expect(await receiverOf("chat:some-run")).toBe("unwired");
});
