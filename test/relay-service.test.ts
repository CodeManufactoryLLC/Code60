import { randomUUID } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatCheckpoints } from "../src/application/chat-checkpoints.js";
import { ScheduleHub } from "../src/application/conversation-schedules.js";
import type { HostMailbox } from "../src/application/host-mailbox.js";
import { agentMailKey, postAutomatic } from "../src/application/mail/post.js";
import { relayKeys } from "../src/application/mail/relay-mail.js";
import { MemoryService } from "../src/application/memory-service.js";
import { RelayService } from "../src/application/relay-service.js";
import * as storage from "../src/application/relay-storage.js";
import { RelayStore } from "../src/application/relay-store.js";
import {
  CHAT_STATE_EMPTY,
  MAIL_CUT_SHORT_NOTE,
  mailReceiver,
  RELAY_HISTORY_PAGE_SIZE,
} from "../src/bridge/index.js";
import { emptySessionState, mcpToolsForRole, renderIncidentBrief } from "../src/contracts/index.js";
import { agentMessageSender, DEFAULT_CONFIG, defaultDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { privateDirectory } from "../src/platform/index.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses, flush } from "./fakes.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";
import { attachMemoryScheduler } from "./support/memory-scheduler.js";
import { attachRelayMailbox } from "./support/relay-mailbox.js";

// These tests run thousands of agent turns on real private files. The turn flush still runs
// once per turn; only its flushes to the drive do nothing here (see the helper for why).
vi.mock("../src/platform/storage.js", async (original) =>
  (await import("./support/quiet-turn-flush.js")).quietTurnFlush(original),
);

// Native helper launches make real private writes/stream-draining slower than
// POSIX. The Windows log already has passing lifecycle cases taking 4–5 s.

let root: string;
let agents: FakeAgents;
let relay: RelayService;

/**
 * Waits for Relay's turn to end. Burn-in runs this file 20 times on a busy runner, where a turn
 * can take over a second.
 */
const relayIdle = () =>
  vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"), {
    timeout: UNIT_CONDITION_WAIT_MS,
  });
let services: RelayService[];
/** The lasting mailbox each service posts its automatic mail to (`create` attaches it). */
const mailboxes = new Map<RelayService, HostMailbox>();
/** Conversation schedules, kept in a scheduler in memory for the whole test. */
let schedules: ScheduleHub;
let scheduler: ReturnType<typeof attachMemoryScheduler>["scheduler"];
function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Missing test fixture value");
  return value;
}
beforeEach(async () => {
  schedules = new ScheduleHub();
  scheduler = attachMemoryScheduler(schedules).scheduler;
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-relay-service-")));
  agents = new FakeAgents();
  services = [];
  failAppend = undefined;
  relay = create();
  await mkdir(join(root, "target"));
});
/** When set, appends to a run's event file fail with this system error code. */
let failAppend: string | undefined;
function create(
  beforeMkdir?: () => Promise<void>,
  notify: () => void = vi.fn(),
  confirm: (title: string, detail: string) => Promise<boolean> = async () => false,
  memory?: MemoryService,
  deps = defaultDeps(),
) {
  const git = new FakeGit();
  git.repoInfo = async () => {
    throw new Error("not Git");
  };
  const service = new RelayService(
    {
      ...deps,
      fs: {
        ...deps.fs,
        mkdir: async (path, options) => {
          await beforeMkdir?.();
          return deps.fs.mkdir(path, options);
        },
        appendFile: async (path, data, options) => {
          if (failAppend && path.endsWith("events.jsonl"))
            throw Object.assign(new Error(`${failAppend}: private detail, open '${path}'`), {
              code: failAppend,
            });
          return deps.fs.appendFile(path, data, options);
        },
      },
      agents,
      git,
      processes: new FakeProcesses(),
    },
    { XDG_STATE_HOME: join(root, "state") },
    notify,
    { confirm },
    memory,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    schedules,
  );
  service.attachMcpGateway(createMcpGateway);
  services.push(service);
  mailboxes.set(service, attachRelayMailbox(service, { XDG_STATE_HOME: join(root, "state") }));
  return service;
}
afterEach(async () => {
  await Promise.allSettled(services.map((service) => service.shutdown(true)));
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});
async function connect() {
  await relay.sync("claude", {
    ...DEFAULT_CONFIG,
    agents: { claude: required(DEFAULT_CONFIG.agents.claude) },
  });
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"), { timeout: 5000 });
}
it("names the system error when a run record cannot be saved", async () => {
  await connect();
  failAppend = "EMFILE";
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Hello" });
  await vi.waitFor(() =>
    expect(relay.snapshot().error).toBe(
      "Relay run records could not be saved (EMFILE). Retry the connection to start a fresh session.",
    ),
  );
  expect(relay.snapshot().error).not.toContain(root);
});
it("does not advertise a disconnected member from a frozen human task", async () => {
  await relay.sync("claude", {
    ...DEFAULT_CONFIG,
    agents: {
      claude: required(DEFAULT_CONFIG.agents.claude),
      codex: required(DEFAULT_CONFIG.agents.codex),
    },
  });
  await relayIdle();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Observe providers" });
  await relayIdle();
  expect((await tool("code60_get_context")).providers).toEqual(["claude", "codex"]);
  await relay.sync("claude", {
    ...DEFAULT_CONFIG,
    agents: { claude: required(DEFAULT_CONFIG.agents.claude) },
  });
  expect(relay.snapshot().run?.id).toBe(id);
  expect((await tool("code60_get_context")).providers).toEqual(["claude"]);
});
it("denies browser authority during ACP startup and after slow turn cancellation", async () => {
  let release!: () => void;
  agents.startGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // A session captures its script when it is created, so set it before connecting.
  agents.script = () => "hang";
  const connecting = connect();
  try {
    await vi.waitFor(() => expect(agents.specs).toHaveLength(1));
    await expect(tool("code60_browser", { action: "set-mode", mode: "visible" })).rejects.toThrow(
      "active chat request",
    );
  } finally {
    release();
  }
  await connecting;
  agents.sessions[0]!.onCancel = "ignore";
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Use a browser" });
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("running"));
  // The request becomes active once its prompt event is delivered.
  await vi.waitFor(async () =>
    expect(await tool("code60_browser", { action: "status" })).toMatchObject({ mode: "headless" }),
  );
  await relay.action({ type: "cancel", id });
  await expect(tool("code60_browser", { action: "set-mode", mode: "visible" })).rejects.toThrow(
    "active chat request",
  );
});
it("gates browser controls to active requests, isolates modes and resets them on connection restart", async () => {
  // A session captures its script when it is created, so set it before connecting.
  agents.script = () => "hang";
  await connect();
  await expect(tool("code60_browser", { action: "status" })).rejects.toThrow("active chat request");
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Use a visible browser" });
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("running"));
  await vi.waitFor(async () =>
    expect(await tool("code60_browser", { action: "set-mode", mode: "visible" })).toMatchObject({
      mode: "visible",
      connected: false,
    }),
  );
  expect(await tool("code60_browser", { action: "status" })).toMatchObject({ mode: "visible" });
  await relay.action({ type: "cancel", id });
  await relayIdle();
  await expect(tool("code60_browser", { action: "status" })).rejects.toThrow("active chat request");
  await relay.action({ type: "restart", id });
  await relayIdle();
  await relay.action({
    type: "send",
    id: required(relay.snapshot().run).id,
    text: "Report browser mode",
  });
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("running"));
  await vi.waitFor(async () =>
    expect(await tool("code60_browser", { action: "status" })).toMatchObject({
      mode: "headless",
      connected: false,
    }),
  );
});
it("rewinds a zero-edit request, retires its provider, and sends only surviving context after reload", async () => {
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  relay = create(undefined, vi.fn(), confirm);
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Surviving prefix" });
  await relayIdle();
  await relay.action({ type: "send", id, text: "Discarded request marker" });
  await relayIdle();
  const checkpointId = required(relay.snapshot().checkpoint).id;
  const request = { type: "undo-request" as const, id, checkpointId, replacesDraft: true };
  expect(await relay.action(request)).toBeUndefined();
  expect(agents.sessions[0]?.stops).toHaveLength(0);
  expect(await relay.action(request)).toEqual({
    type: "rewound",
    checkpointId,
    text: "Discarded request marker",
  });
  await relayIdle();
  expect(confirm).toHaveBeenLastCalledWith("undo-request", expect.stringContaining("unsent"));
  expect(agents.sessions[0]?.stops.length).toBeGreaterThan(0);
  expect(agents.sessions[1]?.prompts).toHaveLength(0);
  expect(JSON.stringify(relay.snapshot().events)).not.toContain("Discarded request marker");
  const nextId = required(relay.snapshot().run).id;
  expect(nextId).not.toBe(id);
  await relay.action({ type: "send", id: nextId, text: "A fresh follow-up" });
  await vi.waitFor(() => expect(agents.sessions[1]?.prompts).toHaveLength(1));
  expect(agents.sessions[1]?.prompts[0]).toContain("Surviving prefix");
  expect(agents.sessions[1]?.prompts[0]).not.toContain("Discarded request marker");
  await relay.shutdown();
  relay = create();
  await connect();
  await relay.action({
    type: "send",
    id: required(relay.snapshot().run).id,
    text: "After restart",
  });
  await vi.waitFor(() => expect(agents.sessions[2]?.prompts).toHaveLength(1));
  expect(agents.sessions[2]?.prompts[0]).toContain("Surviving prefix");
  expect(agents.sessions[2]?.prompts[0]).not.toContain("Discarded request marker");
});
async function withDelayedFirstPrompt(
  afterStart: (second: Promise<unknown>, release: () => void) => Promise<void>,
  start = (id: string) => relay.action({ type: "send", id, text: "Discarded request marker" }),
) {
  const deps = defaultDeps();
  deps.clock = new FakeClock(); // The append grace cannot expire while the prompt is held.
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
          return event.type === "prompt" && event.turn === 1;
        })
    ) {
      entered();
      await gate;
    }
    return append(path, data, options);
  };
  relay = create(undefined, vi.fn(), async () => true, undefined, deps);
  await relay.sync("claude", DEFAULT_CONFIG);
  await relayIdle();
  const id = required(relay.snapshot().run).id;
  try {
    await relay.action({ type: "send", id, text: "Surviving prefix" });
    await held;
    await relayIdle();
    const prior = internals(relay).turns;
    const second = start(id);
    // The next action entered the turn queue first, but the journal is still empty.
    await prior;
    expect(relay.snapshot().events.some(({ event }) => event.type === "prompt")).toBe(false);
    await afterStart(second, release);
  } finally {
    release();
  }
}

it("carries the last prompt to a new provider when its event is still in transit", async () => {
  await withDelayedFirstPrompt(
    async (switching, release) => {
      release();
      await switching;
    },
    (id) => relay.action({ type: "switch-provider", id, provider: "codex" }),
  );
  const note = relay
    .snapshot()
    .events.map(({ event }) => event)
    .find((event) => event.type === "note" && event.kind === "handoff");
  expect(note).toMatchObject({ detail: expect.stringContaining("Surviving prefix") });
});

it("rejects a follow-up when Relay shuts down while waiting for earlier events", async () => {
  await withDelayedFirstPrompt(async (second, release) => {
    const stopping = relay.shutdown();
    release();
    await Promise.all([expect(second).rejects.toThrow("session is no longer current"), stopping]);
  });
  expect(agents.sessions[0]?.prompts).toHaveLength(1);
  expect(relay.snapshot().run).toBeNull();
});

it("keeps a delayed first prompt through Undo of the next Send and restart", async () => {
  await withDelayedFirstPrompt(async (second, release) => {
    release();
    await second;
  });
  await relayIdle();
  const checkpoint = required(internals(relay).checkpoints.latest);
  expect(checkpoint.turn).toBe(2);
  const undo = {
    type: "undo-request" as const,
    id: required(relay.snapshot().run).id,
    checkpointId: checkpoint.id,
    replacesDraft: false,
  };
  expect(await relay.action(undo)).toMatchObject({
    type: "rewound",
    text: "Discarded request marker",
  });
  const followUp = async (session: number, text: string) => {
    await relayIdle();
    await relay.action({ type: "send", id: required(relay.snapshot().run).id, text });
    const prompts = required(agents.sessions[session]).prompts;
    expect(prompts).toHaveLength(1);
    const prompt = required(prompts[0]);
    expect(prompt).toContain(text);
    expect(prompt).not.toContain("Discarded request marker");
    return prompt.includes("Surviving prefix");
  };
  const immediate = await followUp(1, "A fresh follow-up");
  await relay.shutdown();
  relay = create();
  await connect();
  const restarted = await followUp(2, "After restart");
  const raw = await internals(relay).store.history();
  expect(raw.messages[0]?.text).toBe("Surviving prefix");
  expect({ before: checkpoint.before, immediate, restarted }).toEqual({
    before: required(raw.messages[0]?.sourceEnd),
    immediate: true,
    restarted: true,
  });
});
it("keeps the reply summary of surviving turns after Undo reconnects Relay", async () => {
  agents.script = (_text, session) => {
    session.update({ type: "message", text: "Reply" });
    return "end_turn";
  };
  relay = create(undefined, vi.fn(), async () => true);
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Surviving request" });
  await relayIdle();
  await relay.action({ type: "send", id, text: "Discarded request" });
  await relayIdle();
  await vi.waitFor(() => expect(relay.snapshot().replies?.count).toBe(2));
  const checkpointId = required(relay.snapshot().checkpoint).id;
  await relay.action({ type: "undo-request", id, checkpointId, replacesDraft: false });
  await relayIdle();
  expect(relay.snapshot().replies).toEqual({ count: 1, lastTurn: 1 });
});
it("does not await a worker update queued behind the native Undo confirmation", async () => {
  let accept!: (value: boolean) => void;
  const confirm = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        accept = resolve;
      }),
  );
  relay = create(undefined, vi.fn(), confirm);
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Undo this worker request" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  await tool("code60_dispatch_agent", {
    scope,
    requestId: "queued-update",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Complete before confirmation",
  });
  let result: unknown;
  const undo = relay
    .action({
      type: "undo-request",
      id,
      checkpointId: required(relay.snapshot().checkpoint).id,
      replacesDraft: false,
    })
    .then((value) => {
      result = value;
    });
  await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
  let releaseCleanup = () => {};
  const cleanupGate = new Promise<void>((resolve) => {
    releaseCleanup = resolve;
  });
  // biome-ignore lint/complexity/useLiteralKeys: A regressed queued-delivery drain must not deadlock suite cleanup.
  const running = relay["deliveries"];
  const wrapped: Promise<unknown>[] = [];
  try {
    // The worker's result waits in Relay's mailbox while Undo holds the conversation queue.
    await vi.waitFor(() => expect(queuedUpdates(relay)).toHaveLength(1));
    for (const operation of running) {
      running.delete(operation);
      const entry = Promise.race([operation, cleanupGate]);
      wrapped.push(entry);
    }
    for (const entry of wrapped) running.add(entry);
    accept(true);
    await vi.waitFor(() => expect(result).toMatchObject({ type: "rewound" }), { timeout: 5000 });
  } finally {
    accept(true);
    releaseCleanup();
    await undo;
    for (const entry of wrapped) running.delete(entry);
  }
});
it("rewinds worker memory only for the request's Relay generation", async () => {
  const memory = new MemoryService(
    join(root, "memory"),
    join(root, "models"),
    defaultDeps(),
    () => null,
    false,
  );
  const rewind = vi.spyOn(memory, "rewind");
  relay = create(undefined, vi.fn(), async () => true, memory);
  try {
    await connect();
    let id = required(relay.snapshot().run).id;
    await relay.action({ type: "send", id, text: "Earlier generation" });
    await relayIdle();
    let context = await tool("code60_get_context");
    const old = await tool("code60_dispatch_agent", {
      scope: context.scope,
      requestId: "old-worker",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "Earlier evidence",
    });
    await relay.action({ type: "stop", id });
    await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
    await relayIdle();
    id = required(relay.snapshot().run).id;
    await relay.action({ type: "send", id, text: "Current generation" });
    await relayIdle();
    context = await tool("code60_get_context");
    const current = await tool("code60_dispatch_agent", {
      scope: context.scope,
      requestId: "new-worker",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "Current evidence",
    });
    // Stop ended the earlier generation's worker, so the next dispatch freed it (issue 676).
    expect(relay.execution.list().map((worker) => worker.id)).toEqual([current.runId]);
    await relay.action({
      type: "undo-request",
      id,
      checkpointId: required(relay.snapshot().checkpoint).id,
      replacesDraft: false,
    });
    expect(rewind).toHaveBeenCalledWith(`worker:${current.runId}`, 0);
    expect(rewind).not.toHaveBeenCalledWith(`worker:${old.runId}`, expect.anything());
  } finally {
    await memory.close();
  }
});
it("keeps one memory owner for Relay across connections", async () => {
  const memory = new MemoryService(
    join(root, "memory"),
    join(root, "models"),
    defaultDeps(),
    () => null,
    false,
  );
  const attach = vi.spyOn(memory, "attach");
  relay = create(undefined, vi.fn(), async () => true, memory);
  try {
    await connect();
    await relay.action({ type: "stop", id: required(relay.snapshot().run).id });
    await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
    await relayIdle();
    const sessions = attach.mock.calls.filter((call) => call[1] === "relay");
    expect(sessions).toHaveLength(2);
    // Each connection captures turns under its own key, so Undo stays within it...
    expect(sessions[0]?.[3]).not.toBe(sessions[1]?.[3]);
    // ...while recall follows the Relay itself.
    const conversationId = required(relay.snapshot().conversationId);
    expect(sessions.map((call) => call[5])).toEqual([conversationId, conversationId]);
    // Recall widens only to the live connection's current task targets.
    const [earlier, live] = sessions.map((call) => required(call[4]));
    expect(required(live)()).toEqual([]);
    await relay.action({
      type: "send",
      id: required(relay.snapshot().run).id,
      text: "Use the target",
    });
    await relayIdle();
    const context = await tool("code60_get_context");
    await tool("code60_dispatch_agent", {
      scope: context.scope,
      requestId: "memory-target",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "Inspect the target",
    });
    expect(required(live)().map((target) => target.cwd)).toEqual([join(root, "target")]);
    expect(required(earlier)()).toEqual([]);
  } finally {
    await memory.close();
  }
});
it.each(["removed", "replaced", "symlink"])(
  "refuses a %s workspace on in-process Retry",
  async (kind) => {
    await connect();
    const workspace = required(relay.snapshot().directory);
    await relay.action({ type: "stop", id: required(relay.snapshot().run).id });
    await rename(workspace, `${workspace}-saved`);
    if (kind === "replaced") await mkdir(workspace, { mode: 0o700 });
    if (kind === "symlink") await symlink(join(root, "target"), workspace);
    const launches = agents.specs.length;
    await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
    expect(relay.snapshot().error).toBeTruthy();
    expect(agents.specs).toHaveLength(launches);
    if (kind === "removed") await expect(stat(workspace)).rejects.toMatchObject({ code: "ENOENT" });
  },
);
it("revalidates workspace identity between preparation and agent launch", async () => {
  let replace = false;
  relay = create(async () => {
    if (!replace) return;
    replace = false;
    const workspace = required(relay.snapshot().directory);
    await rename(workspace, `${workspace}-saved`);
    await privateDirectory(workspace);
  });
  await connect();
  await relay.action({ type: "stop", id: required(relay.snapshot().run).id });
  const launches = agents.specs.length;
  replace = true;
  await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("failed"));
  expect(agents.specs).toHaveLength(launches);
});
it.each(["constructor", "__proto__", "toString"])(
  "rejects inherited provider %s before preparation",
  async (provider) => {
    await connect();
    await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Task" });
    await relayIdle();
    const { scope } = await tool("code60_get_context");
    const launches = agents.specs.length;
    await expect(
      tool("code60_dispatch_agent", {
        scope,
        requestId: provider,
        cwd: join(root, "target"),
        workspaceMode: "direct",
        provider,
        prompt: "Must not start",
      }),
    ).rejects.toThrow("Unavailable verified provider");
    expect(relay.execution.list()).toEqual([]);
    expect(agents.specs).toHaveLength(launches);
  },
);
it("keeps observer failures outside accepted prompts, worker dispatch and cleanup", async () => {
  relay = create(undefined, () => {
    throw new Error("Observer failed");
  });
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Start work" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const result = await tool("code60_dispatch_agent", {
    scope,
    requestId: "observer-worker",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Accepted exactly once",
  });
  expect(result.runId).toEqual(expect.any(String));
  expect(relay.workerSnapshot().runs).toHaveLength(1);
  await expect(relay.shutdown(true)).resolves.toBeUndefined();
});
it("advances only the changed target's detail version during worker follow-ups", async () => {
  await mkdir(join(root, "other"));
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Two targets" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  for (const name of ["target", "other"])
    await tool("code60_dispatch_agent", {
      scope,
      requestId: name,
      cwd: join(root, name),
      workspaceMode: "direct",
      prompt: name,
    });
  await vi.waitFor(() => {
    expect(relay.workerSnapshot().runs.every((run) => run.view?.status === "idle")).toBe(true);
    expect(relay.snapshot().updates?.pending).toBe(0);
    expect(relay.snapshot().run?.status).toBe("idle");
  });
  const [a, b] = relay.execution.list();
  if (!a || !b) throw new Error("Missing targets");
  const aVersion = relay.detailVersion(a.target.id);
  const bVersion = relay.detailVersion(b.target.id);
  await relay.workerAction({ type: "reply", id: b.id, text: "Target B follow-up" });
  await vi.waitFor(() =>
    expect(b.orchestrator.runs()[0]).toMatchObject({ status: "idle", turns: 2 }),
  );
  expect(relay.detailVersion(a.target.id)).toBe(aVersion);
  expect(relay.detailVersion(b.target.id)).toBeGreaterThan(bVersion);
});
async function tool(name: string, args: unknown = {}) {
  const spec = agents.specs.findLast((spec) =>
    spec.mcpServers?.some((server) => server.name === "code60"),
  );
  const server = spec?.mcpServers?.find((server) => server.name === "code60");
  if (!server || "type" in server) throw new Error("Missing Relay gateway");
  const env = Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value]));
  const response = await fetch(required(env.CODE60_MCP_GATEWAY_URL), {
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
it("pushes compact worker reply counters without transcript or original-prompt bodies", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Start work" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const result = await tool("code60_dispatch_agent", {
    requestId: "compact-worker",
    scope,
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Original worker prompt ".repeat(1_000),
  });
  await vi.waitFor(() => expect(agents.sessions.at(-1)?.turnActive).toBe(true));
  const worker = required(agents.sessions.at(-1));
  worker.update({ type: "message", text: "😀".repeat(40_000) });
  worker.update({ type: "message", text: "Additional worker chunk" });
  await vi.waitFor(() =>
    expect(relay.workerSnapshot(true)).toMatchObject({
      events: [],
      runs: [{ record: { id: result.runId, firstPrompt: "" }, replies: { count: 1, lastTurn: 1 } }],
    }),
  );
  expect(JSON.stringify(relay.workerSnapshot(true)).length).toBeLessThan(8_000);
  expect(relay.workerSnapshot().runs[0]?.record.firstPrompt).toContain("Original worker prompt");
  expect(
    relay
      .workerSnapshot()
      .events.some(
        ({ event }) => event.type === "message" && event.text === "Additional worker chunk",
      ),
  ).toBe(true);
  const owned = required(relay.execution.list()[0]);
  // Counters and pushed views never read the saved history. Only a worker read does, and only
  // once the live window has dropped events.
  const disk = vi.spyOn(owned.workspace.store, "readEvents");
  await tool("code60_read_agent", { runId: result.runId, limit: 2, tail: true });
  expect(disk).not.toHaveBeenCalled();
  for (let i = 0; i < 600; i++) {
    worker.update({ type: "message", text: `Chunk ${i}` });
    worker.update({ type: "thought", text: `Thought ${i}` });
  }
  // The window fills as the events' ledger appends settle. Wait for the last event's own text: a
  // bare "599" also matches an entry's timestamp (".599Z") before the window is full.
  const page = await vi.waitFor(async () => {
    const read = await tool("code60_read_agent", { runId: result.runId, limit: 2, tail: true });
    expect(JSON.stringify(read.entries)).toContain("Thought 599");
    return read;
  });
  expect(page).toMatchObject({ incomplete: false, nextCursor: null });
  expect(page.entries).toHaveLength(2);
  disk.mockClear();
  relay.workerSnapshot(true);
  relay.workerSnapshot();
  expect(disk).not.toHaveBeenCalled();
});

it("reads a worker's long report whole, though its chunks overflow the live window", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Start work" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const { runId } = await tool("code60_dispatch_agent", {
    requestId: "long-report",
    scope,
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "List every site",
  });
  await vi.waitFor(() => expect(agents.sessions.at(-1)?.turnActive).toBe(true));
  const worker = required(agents.sessions.at(-1));
  // 1,000 chunks, 15,000 characters: twice the live window's events and one entry's text.
  const chunks = Array.from({ length: 1_000 }, (_, i) => `site ${String(i).padStart(9, "0")}\n`);
  for (const text of chunks) worker.update({ type: "message", text });

  type Read = { index: number; type: string; text: string; nextOffset?: number };
  const read = async (args: object) =>
    (await tool("code60_read_agent", { runId, ...args })) as {
      incomplete: boolean;
      entries: Read[];
    };
  const report = async () => {
    const page = await read({ tail: true, limit: 1 });
    let entry = required(page.entries[0]);
    let text = "";
    while (entry.nextOffset !== undefined) {
      text += entry.text.replace(/… \[truncated\]$/, "");
      const rest = await read({ cursor: entry.index, offset: entry.nextOffset });
      entry = required(rest.entries[0]);
    }
    return { incomplete: page.incomplete, text: text + entry.text };
  };
  await vi.waitFor(async () =>
    expect(await report()).toEqual({ incomplete: false, text: chunks.join("") }),
  );

  // With the saved history unreadable, what is left is the end, and the read says so.
  const owned = required(relay.execution.list()[0]);
  vi.spyOn(owned.workspace.store, "readEvents").mockRejectedValue(new Error("damaged"));
  const left = await report();
  expect(left.incomplete).toBe(true);
  expect(chunks.join("").endsWith(left.text)).toBe(true);
  expect(left.text.length).toBeLessThan(chunks.join("").length);
});

it("starts one worker for a repeated dispatch, and refuses its requestId with other arguments", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Start work" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const request = {
    scope,
    requestId: "accepted",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "work",
  };
  const first = await tool("code60_dispatch_agent", request);
  expect(first).toMatchObject({ cwd: request.cwd, workspaceMode: "direct" });
  expect((await tool("code60_dispatch_agent", request)).runId).toBe(first.runId);
  await expect(tool("code60_dispatch_agent", { ...request, prompt: "other work" })).rejects.toThrow(
    "already used with other arguments",
  );
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
  // Relay's own agent and the one worker.
  expect(agents.specs).toHaveLength(2);
});
it("automatically connects idle without a database, prompt, native restore or worker authority", async () => {
  await connect();
  expect(agents.sessions[0]?.prompts).toEqual([]);
  expect(agents.restores).toEqual([]);
  expect(relay.snapshot().title).toBe("Relay");
  expect((await tool("code60_get_context")).scope).toBeNull();
  await expect(tool("code60_dispatch_agent", {})).rejects.toThrow("human request");
});
it("keeps one identity across restarts and injects shared bounded history exactly once after Send", async () => {
  await connect();
  const firstId = relay.snapshot().conversationId;
  const run = required(relay.snapshot().run);
  await relay.action({ type: "send", id: run.id, text: "Original request 😀" });
  await flush(20);
  await relay.shutdown();
  agents = new FakeAgents();
  relay = create();
  await connect();
  expect(relay.snapshot().conversationId).toBe(firstId);
  const history = required(relay.snapshot().history);
  expect(history.serialized).toContain("Original request 😀");
  expect(
    history.messages?.some(
      (message) => message.role === "human" && message.text === "Original request 😀",
    ),
  ).toBe(true);
  expect(history.characters).toBeLessThanOrEqual(64_000);
  expect(agents.sessions[0]?.prompts).toEqual([]);
  expect(agents.restores).toEqual([]);
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "New request" });
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(1));
  expect(agents.sessions[0]?.prompts[0]).toContain(history.serialized);
  await relayIdle();
  await relay.action({
    type: "send",
    id: required(relay.snapshot().run).id,
    text: "Another request",
  });
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(2));
  expect(agents.sessions[0]?.prompts[1]).not.toContain("Original request 😀");
});
it("dispatches to explicit unopened direct targets and enforces scope and ownership", async () => {
  await connect();
  await relay.action({
    type: "send",
    id: required(relay.snapshot().run).id,
    text: "Work in the target",
  });
  // Burn-in runs this file 20 times on a busy runner; the turn can take over a second to end.
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"), {
    timeout: UNIT_CONDITION_WAIT_MS,
  });
  const { scope } = await tool("code60_get_context");
  await expect(
    tool("code60_dispatch_agent", {
      scope,
      requestId: "missing-cwd",
      prompt: "task",
      workspaceMode: "direct",
    }),
  ).rejects.toThrow("Invalid Relay");
  const request = {
    scope,
    requestId: "one",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "task",
  };
  const first = await tool("code60_dispatch_agent", request);
  const repeated = await tool("code60_dispatch_agent", request);
  expect(first.runId).toBe(repeated.runId);
  expect(first).toMatchObject({ cwd: join(root, "target"), directEditing: true });
  await flush(20);
  await expect(tool("code60_stop_agent", { scope: "stale", runId: first.runId })).rejects.toThrow(
    "stale",
  );
  await expect(tool("code60_read_agent", { runId: "unowned" })).rejects.toThrow("does not own");
  await tool("code60_stop_agent", { scope, runId: first.runId });
});
it("exposes retry after a failed connection without looping or sending bootstrap prompts", async () => {
  agents.startError = new Error("Harness unavailable");
  await relay.sync("claude", DEFAULT_CONFIG);
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("failed"));
  expect(agents.specs).toHaveLength(1);
  expect(agents.sessions).toHaveLength(0);
  agents.startError = undefined;
  await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
  await relayIdle();
  expect(agents.specs).toHaveLength(2);
  expect(agents.sessions[0]?.prompts).toEqual([]);
});

it("keeps older tasks live and delivers results with their originating authority", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "First task" });
  await relayIdle();
  const firstContext = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope: firstContext.scope,
    requestId: "first",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Keep working",
  });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
  await relay.action({ type: "send", id, text: "Second task" });
  await relayIdle();
  const secondContext = await tool("code60_get_context");
  expect(secondContext.taskId).not.toBe(worker.taskId);
  expect(secondContext.scope).not.toBe(firstContext.scope);
  agents.sessions[1]?.endTurn("end_turn");
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(3));
  const context = await tool("code60_get_context");
  expect(context.taskId).toBe(worker.taskId);
  expect(agents.sessions[0]?.prompts[2]).toContain(`originating task ${worker.taskId}`);
  await tool("code60_stop_agent", { scope: context.scope, runId: worker.runId });
});

it("tells Relay once when a worker goes quiet in the middle of its turn", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Long task" });
  await relayIdle();
  const context = await tool("code60_get_context");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
  try {
    const worker = await tool("code60_dispatch_agent", {
      scope: context.scope,
      requestId: "quiet",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "Keep working",
    });
    await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
    const stalled = () =>
      relayAgent().prompts.filter((text) => text.includes("with no activity for 10 minutes"));
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(stalled()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await vi.waitFor(() => expect(stalled()).toHaveLength(1));
    expect(stalled()[0]).toContain(`Worker ${worker.runId} (claude [`);
    expect(stalled()[0]).toContain(`originating task ${worker.taskId}`);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(stalled()).toHaveLength(1);
    const after = await tool("code60_get_context");
    await tool("code60_stop_agent", { scope: after.scope, runId: worker.runId });
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a goal's schedule across a restart, and skips it while a worker is busy and nothing ended", async () => {
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Own getting CSV export merged" });
  await relayIdle();
  const { schedule: goal } = (await tool("code60_set_schedule", {
    name: "CSV export",
    brief: "Move CSV export toward merge",
    goal: { statement: "Get CSV export merged", doneWhen: "Its pull request is merged" },
    everyMinutes: 15,
    onlyIfChanged: true,
  })) as { schedule: { scheduleId: string } };
  expect(relay.snapshot().schedules?.map((entry) => entry.scheduleId)).toEqual([goal.scheduleId]);
  await relay.shutdown();

  // Code60 restarts.
  agents.script = (_text, session) => (session.pid === 1001 ? "end_turn" : "hang");
  relay = create();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
  try {
    await connect();
    const session = required(agents.sessions.at(-1));
    const checkIns = () => session.prompts.filter((text) => text.includes("Code60 schedule:"));
    await vi.waitFor(() =>
      expect(relay.snapshot().schedules?.map((entry) => entry.scheduleId)).toEqual([
        goal.scheduleId,
      ]),
    );
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await scheduler.tick();
    // No person has written since the restart; the run starts the turn by itself. No worker is
    // busy, so nothing else could wake the conversation and the run is not skipped.
    await vi.waitFor(() => expect(checkIns()).toHaveLength(1));
    expect(checkIns()[0]).toContain(`Schedule ${goal.scheduleId}`);
    expect(checkIns()[0]).toContain("Get CSV export merged");
    expect(checkIns()[0]).not.toContain("Changed since");
    await relayIdle();

    await relay.action({
      type: "send",
      id: required(relay.snapshot().run).id,
      text: "Start the export",
    });
    await relayIdle();
    const { scope } = await tool("code60_get_context");
    await tool("code60_dispatch_agent", {
      scope,
      requestId: "export",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "Write the export",
    });
    const worker = await vi.waitFor(() => {
      const last = required(agents.sessions.at(-1));
      expect(last).not.toBe(session);
      expect(last.turnActive).toBe(true);
      return last;
    });
    // The worker is still in its turn and nothing ended: the next check-in is skipped.
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await scheduler.tick();
    await vi.waitFor(() => expect(relay.snapshot().schedules?.[0]?.quietSkips).toBe(1));
    expect(checkIns()).toHaveLength(1);
    // Its turn ends, so the one after says what changed.
    worker.endTurn("end_turn");
    await vi.waitFor(() =>
      expect(session.prompts.some((text) => text.includes("Worker results for"))).toBe(true),
    );
    await relayIdle();
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await scheduler.tick();
    await vi.waitFor(() => expect(checkIns()).toHaveLength(2));
    expect(checkIns()[1]).toContain("1 worker turn ended in this conversation");
    await relayIdle();
    // The person ends it from the chat.
    await relay.action({
      type: "end-schedule",
      id: required(relay.snapshot().run).id,
      scheduleId: goal.scheduleId,
    });
    await vi.waitFor(() => expect(relay.snapshot().schedules).toBeUndefined());
  } finally {
    vi.useRealTimers();
  }
});

it("tells Relay once, on its next request, that the person ended a schedule", async () => {
  await connect();
  const id = required(relay.snapshot().run).id;
  const lastPrompt = () => agents.sessions.at(-1)?.prompts.at(-1) ?? "";
  await relay.action({ type: "send", id, text: "Own shipping the docs" });
  await relayIdle();
  const { schedule: goal } = (await tool("code60_set_schedule", {
    name: "Docs site",
    brief: "Move the docs site toward launch",
    goal: { statement: "Ship the docs site", doneWhen: "The docs site is live" },
    everyMinutes: 15,
  })) as { schedule: { scheduleId: string } };

  await relay.action({ type: "end-schedule", id, scheduleId: goal.scheduleId });
  await vi.waitFor(() => expect(relay.snapshot().schedules).toBeUndefined());
  await relay.action({ type: "send", id, text: "What next?" });
  await vi.waitFor(() => expect(lastPrompt()).toContain("What next?"));
  expect(lastPrompt()).toContain("Code60 notice: the user changed these schedules");
  expect(lastPrompt()).toContain(`Schedule ${goal.scheduleId} "Docs site": ended`);
  expect(lastPrompt()).toContain("--- New human request ---\nWhat next?");
  await relayIdle();

  await relay.action({ type: "send", id, text: "And then?" });
  await vi.waitFor(() => expect(lastPrompt()).toContain("And then?"));
  expect(lastPrompt()).not.toContain("Code60 notice");
});

it("qualifies a follow-up worker turn with the human task that sent it", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "First task" });
  await relayIdle();
  const first = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope: first.scope,
    requestId: "worker",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "First turn",
  });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
  // Schedules that run only if something changed ask whether a worker turn can still end.
  expect(schedules.workersBusy({ kind: "relay" })).toBe(true);
  agents.sessions[1]?.endTurn("end_turn");
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(2));
  expect(schedules.workersBusy({ kind: "relay" })).toBe(false);
  await relayIdle();
  await relay.action({ type: "send", id, text: "Second task with follow-up work" });
  await relayIdle();
  const second = await tool("code60_get_context");
  expect(second.taskId).not.toBe(first.taskId);
  const followup = await tool("code60_send_agent", {
    scope: second.scope,
    runId: worker.runId,
    prompt: "Second turn",
  });
  expect(followup.taskId).toBe(second.taskId);
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
  agents.sessions[1]?.endTurn("end_turn");
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(4));
  expect(agents.sessions[0]?.prompts[3]).toContain(`originating task ${second.taskId}`);
  expect((await tool("code60_get_context")).taskId).toBe(second.taskId);
});
it("does not pause automation when a scheduled result delivery finds an already drained inbox", async () => {
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Start work" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  await tool("code60_dispatch_agent", {
    scope,
    requestId: "drained",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Finish one turn",
  });
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(2));
  await relayIdle();
  await new Promise<void>((resolve) => setTimeout(resolve, 150));
  expect(relay.snapshot().updates?.pending).toBe(0);
  expect(relay.snapshot().updates?.paused).toBe(false);
  expect(relay.snapshot().error).toBeNull();
});
it("refreshes verified providers without reconnecting and freezes each task's provider config", async () => {
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "First task" });
  await relayIdle();
  await relay.sync("claude", DEFAULT_CONFIG);
  expect(agents.specs).toHaveLength(1);
  let context = await tool("code60_get_context");
  await expect(
    tool("code60_dispatch_agent", {
      scope: context.scope,
      requestId: "new-provider-old-task",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "task",
      provider: "codex",
    }),
  ).rejects.toThrow("Unavailable verified provider");
  await relay.action({ type: "send", id, text: "Use the updated provider configuration" });
  await relayIdle();
  context = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope: context.scope,
    requestId: "new-provider-new-task",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "task",
    provider: "codex",
  });
  expect(worker.provider).toBe("codex");
  if (typeof worker.runId !== "string") throw new Error("Dispatch must return a run ID");
  const workerId = worker.runId;
  // A newly constructed session is also inactive while native preparation is
  // pending. Wait for the first completed prompt, not that pre-launch state.
  await vi.waitFor(() => expect(agents.sessions[1]?.prompts).toHaveLength(1), { timeout: 5000 });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(false));
  await relay.action({ type: "cancel", id });
  await relay.sync("claude", {
    ...DEFAULT_CONFIG,
    agents: { claude: required(DEFAULT_CONFIG.agents.claude) },
  });
  context = await tool("code60_get_context");
  await expect(
    tool("code60_send_agent", {
      scope: context.scope,
      runId: workerId,
      prompt: "Must not continue a disabled provider",
    }),
  ).rejects.toThrow("Unavailable verified provider");
  await expect(
    relay.workerAction({ type: "reply", id: workerId, text: "Must not continue" }),
  ).rejects.toThrow("Unavailable verified provider");
  expect(agents.sessions[1]?.prompts).toHaveLength(1);
});

it("stops old workers before retrying a fresh idle connection", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Start a worker" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  await tool("code60_dispatch_agent", {
    scope,
    requestId: "old-worker",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Keep working",
  });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
  await relay.action({ type: "restart", id });
  await relayIdle();
  expect(agents.sessions[1]?.stops.length).toBeGreaterThan(0);
  expect(agents.sessions[2]?.prompts).toEqual([]);
  expect(relay.snapshot().workers).toEqual([]);
  expect((await tool("code60_get_context")).scope).toBeNull();
});

it("exposes target-qualified worker snapshots and human controls without project state", async () => {
  await connect();
  await relay.action({
    type: "send",
    id: required(relay.snapshot().run).id,
    text: "Start a worker",
  });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope,
    requestId: "human-controls",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Worker task",
  });
  const id = worker.runId as string;
  await vi.waitFor(() => expect(relay.workerSnapshot().runs[0]?.view?.status).toBe("idle"));
  expect(relay.workerSnapshot().runs[0]?.relay).toMatchObject({
    cwd: join(root, "target"),
    workspaceMode: "direct",
    taskId: worker.taskId,
  });
  expect(relay.handlesWorkerAction({ type: "reply", id, text: "Human follow-up" })).toBe(true);
  await relay.workerAction({ type: "reply", id, text: "Human follow-up" });
  await vi.waitFor(() => expect(agents.sessions[1]?.prompts).toHaveLength(2));
  await vi.waitFor(async () =>
    expect(await relay.workerAction({ type: "events", id })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "prompt", text: "Human follow-up" }),
      ]),
    ),
  );
  await expect(relay.workerAction({ type: "discard", id })).rejects.toThrow("project-local");
  await relay.workerAction({ type: "stop", id });
  expect(relay.workerSnapshot().liveIds).not.toContain(id);
});

it("pages through bounded opaque cursors without replacing first-Send history or granting authority", async () => {
  const store = await RelayStore.open(join(root, "state", "code60", "relay"));
  try {
    await store.append({
      id: randomUUID(),
      role: "human",
      at: new Date().toISOString(),
      text: "😀文".repeat(100_000),
    });
  } finally {
    await store.close();
  }
  await connect();
  const id = required(relay.snapshot().run).id;
  const initial = required(relay.snapshot().history);
  const cursor = required(initial.cursor);
  expect(cursor).toMatch(/^[a-f0-9-]{36}$/);
  await relay.action({ type: "history", id, before: cursor });
  expect(relay.snapshot().history?.cursor).not.toBe(cursor);
  expect(agents.sessions[0]?.prompts).toEqual([]);
  expect((await tool("code60_get_context")).scope).toBeNull();
  await expect(relay.action({ type: "history", id, before: randomUUID() })).rejects.toThrow(
    "expired",
  );
  await relay.action({ type: "send", id, text: "A new explicit request" });
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(1));
  expect(agents.sessions[0]?.prompts[0]).toContain(initial.serialized);
});

it("scrolls back through the saved conversation before the live one, page by page, without repeats", async () => {
  const store = await RelayStore.open(join(root, "state", "code60", "relay"));
  const saved = Array.from({ length: 120 }, (_, index) => `Saved ${index}`);
  try {
    for (const text of saved)
      await store.append({
        id: randomUUID(),
        role: "human",
        at: new Date().toISOString(),
        text,
      });
  } finally {
    await store.close();
  }
  await connect();
  const conversationId = required(relay.snapshot().conversationId);
  const run = required(relay.snapshot().run);
  await relay.action({ type: "send", id: run.id, text: "Live request" });
  await relayIdle();
  await flush(20);

  const pages = [];
  let before: string | null = null;
  do {
    const page = await relay.readHistoryPage({ conversationId, before });
    expect(page.messages.length).toBeLessThanOrEqual(RELAY_HISTORY_PAGE_SIZE);
    expect(page).toMatchObject({ incomplete: false, damaged: false });
    pages.unshift(page);
    before = page.cursor;
  } while (before);
  expect(pages).toHaveLength(Math.ceil(saved.length / RELAY_HISTORY_PAGE_SIZE));
  // The live request is already on screen as an event, so pages end just before it.
  expect(pages.flatMap((page) => page.messages.map((message) => message.text))).toEqual(saved);
  expect(agents.sessions[0]?.prompts).toHaveLength(1);

  await expect(relay.readHistoryPage({ conversationId, before: randomUUID() })).rejects.toThrow(
    "expired",
  );
  await expect(
    relay.readHistoryPage({ conversationId: randomUUID(), before: null }),
  ).rejects.toThrow("unavailable");

  // After a restart the live request is saved history too, and nothing is shown twice.
  await relay.shutdown();
  agents = new FakeAgents();
  relay = create();
  await connect();
  const latest = await relay.readHistoryPage({ conversationId, before: null });
  expect(latest.messages.map((message) => message.text).slice(-2)).toEqual([
    "Saved 119",
    "Live request",
  ]);
  expect(agents.sessions[0]?.prompts).toEqual([]);
});

it("saves thousands of streaming chunks without failing or cancelling the conversation", async () => {
  const expected = Array.from({ length: 3000 }, (_, index) => `chunk ${index} 😀\n`).join("");
  agents.script = (_text, session) => {
    for (let index = 0; index < 3000; index++)
      session.update({ type: "message", text: `chunk ${index} 😀\n` });
    return "end_turn";
  };
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Stream" });
  await relayIdle();
  // Run events reach Relay only once they are saved, in order, so the run can be idle before its
  // last chunks arrive. The turn's end comes after every chunk.
  await vi.waitFor(() =>
    expect(relay.snapshot().events.some(({ event }) => event.type === "turnEnd")).toBe(true),
  );
  const live = relay.snapshot().events;
  expect(live.some(({ event }) => event.type === "prompt" && event.text === "Stream")).toBe(true);
  expect(live.flatMap(({ event }) => (event.type === "message" ? [event.text] : [])).join("")).toBe(
    expected,
  );
  await relay.shutdown();
  const store = await RelayStore.open(join(root, "state", "code60", "relay"));
  try {
    const history = await store.history();
    expect(history.incomplete).toBe(false);
    expect(history.messages.at(-1)?.text).toBe(expected);
  } finally {
    await store.close();
  }
  expect(relay.snapshot().error).toBeNull();
  expect(agents.sessions[0]?.cancels).toBe(0);
});

it("retains earlier Relay turns while tiny fragments arrive within the character budget", async () => {
  agents.script = (_text, session) => {
    for (let index = 0; index < 700; index++) session.update({ type: "message", text: "😀" });
    return "end_turn";
  };
  await connect();
  const id = required(relay.snapshot().run).id;
  for (const text of ["First request", "Second request"]) {
    await relay.action({ type: "send", id, text });
    await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"), { timeout: 5000 });
  }
  // Relay reads as idle before its last events' ledger appends settle, so wait for the text itself.
  const events = () => relay.snapshot().events;
  await vi.waitFor(
    () =>
      expect(
        events()
          .flatMap(({ event }) => (event.type === "message" ? [event.text] : []))
          .join(""),
      ).toBe("😀".repeat(1400)),
    { timeout: UNIT_CONDITION_WAIT_MS },
  );
  expect(events().flatMap(({ event }) => (event.type === "prompt" ? [event.text] : []))).toEqual([
    "First request",
    "Second request",
  ]);
});

it("evicts only above one million serialized characters and resets the budget on reconnect", async () => {
  await connect();
  const session = required(agents.sessions[0]);
  session.update({ type: "thought", text: "" });
  // Events reach the snapshot once their ledger append settles.
  const thoughts = () => relay.snapshot().events.filter(({ event }) => event.type === "thought");
  await vi.waitFor(() => expect(thoughts()).toHaveLength(1));
  const sample = required(relay.snapshot().events.at(-1));
  const next = { ...sample, revision: sample.revision + 1 };
  const text = "x".repeat(1_000_000 - JSON.stringify(next).length);
  session.update({ type: "thought", text });
  await vi.waitFor(() => expect(relay.snapshot().events.at(-1)?.event).toMatchObject({ text }));
  const full = relay.snapshot().events;
  expect(full).toHaveLength(1);
  expect(JSON.stringify(full[0]).length).toBe(1_000_000);
  expect(full[0]?.event).toMatchObject({ type: "thought", text });
  session.update({ type: "thought", text: "New tail" });
  await vi.waitFor(() =>
    expect(relay.snapshot().events.map(({ event }) => event)).toEqual([
      expect.objectContaining({ type: "thought", text: "New tail" }),
    ]),
  );
  session.update({ type: "thought", text: "😀".repeat(500_001) });
  await vi.waitFor(() => expect(relay.snapshot().events).toEqual([]));
  session.update({ type: "thought", text: '"\\\n😀' });
  await vi.waitFor(() =>
    expect(relay.snapshot().events.map(({ event }) => event)).toEqual([
      expect.objectContaining({ type: "thought", text: '"\\\n😀' }),
    ]),
  );
  const reconnectedText = "r".repeat(950_000);
  session.update({ type: "thought", text: reconnectedText });
  await relay.action({ type: "stop", id: required(relay.snapshot().run).id });
  await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
  await relayIdle();
  required(agents.sessions.at(-1)).update({ type: "thought", text: reconnectedText });
  await vi.waitFor(() =>
    expect(
      relay
        .snapshot()
        .events.some(({ event }) => event.type === "thought" && event.text === reconnectedText),
    ).toBe(true),
  );
});

it("checkpoints live requests when history permissions change without weakening journal reads", async () => {
  await connect();
  const id = required(relay.snapshot().run).id;
  const journal = join(root, "state", "code60", "relay", "history.frames");
  await chmod(journal, 0o400);
  try {
    await relay.action({ type: "send", id, text: "Continue with unavailable history" });
    await vi.waitFor(() => expect(relay.snapshot().historySaving).toBe("unavailable"));
    await relayIdle();
    await relay.action({ type: "send", id, text: "Another checkpointed request" });
    await vi.waitFor(() => expect(relay.snapshot().run?.turns).toBe(2));
    expect(relay.snapshot().checkpoint).toBeDefined();
    expect(relay.snapshot().error).toBeNull();
  } finally {
    await chmod(journal, 0o600);
  }
});

it.each(["write", "sync"] as const)(
  "keeps Send and worker delivery operational after a %s failure and saves again after Retry",
  async (stage) => {
    await connect();
    const append = vi.spyOn(RelayStore.prototype, "appendBatch");
    if (stage === "write") append.mockRejectedValueOnce(new Error("Transient write failure"));
    else {
      const original = storage.relayFile;
      vi.spyOn(storage, "relayFile").mockImplementationOnce(async (...args) => {
        const handle = await original(...args);
        vi.spyOn(handle, "sync").mockRejectedValueOnce(
          Object.assign(new Error("sync failed"), { code: "EIO" }),
        );
        return handle;
      });
    }
    await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "First" });
    await vi.waitFor(() => expect(relay.snapshot().historySaving).toBe("unavailable"));
    expect(relay.snapshot().error).toBeNull();
    await relayIdle();
    await relay.action({
      type: "send",
      id: required(relay.snapshot().run).id,
      text: "Still chatting",
    });
    await relayIdle();
    const { scope } = await tool("code60_get_context");
    await tool("code60_dispatch_agent", {
      scope,
      requestId: "history-failure-worker",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "Worker remains operational",
    });
    await vi.waitFor(() => expect(agents.sessions[0]?.prompts.length).toBeGreaterThan(2));
    expect(append).toHaveBeenCalledTimes(1);
    await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
    await relayIdle();
    expect(relay.snapshot().historySaving).toBe("available");
    expect(relay.snapshot().history?.incomplete).toBe(true);
    expect(agents.sessions.at(-1)?.prompts).toEqual([]);
    await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Second" });
    await relayIdle();
    await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
    expect(relay.snapshot().history?.serialized).toContain("Second");
    if (stage === "sync")
      expect(
        relay.snapshot().history?.messages?.filter((message) => message.text === "First"),
      ).toHaveLength(1);
    expect(relay.snapshot().error).toBeNull();
  },
);

it("preserves a damaged journal and rejects connection before launching an agent", async () => {
  const path = join(root, "state", "code60", "relay");
  const store = await RelayStore.open(path);
  await store.close();
  await appendFile(join(path, "history.frames"), "unfinished");
  await relay.sync("claude", DEFAULT_CONFIG);
  expect(relay.snapshot().error).toContain("damaged");
  expect(agents.specs).toHaveLength(0);
  expect(await readFile(join(path, "history.frames"), "utf8")).toBe("unfinished");
});

it("reads original excerpt sources through bounded opaque cursors without prompts or authority", async () => {
  const store = await RelayStore.open(join(root, "state", "code60", "relay"));
  const original = "  Begin\n" + "😀文\n".repeat(40_000) + "end\t\n";
  try {
    await store.append({
      id: randomUUID(),
      role: "assistant",
      at: new Date().toISOString(),
      text: original,
    });
  } finally {
    await store.close();
  }
  await connect();
  const conversationId = required(relay.snapshot().conversationId);
  for (let page = 0; page < 2; page++) {
    const message = required(relay.snapshot().history?.messages?.[0]);
    expect(message.partial).toBe(true);
    const source = required(message.source);
    await expect(relay.readMessage({ conversationId: randomUUID(), source })).rejects.toThrow(
      "expired",
    );
    await expect(
      relay.readMessage({ conversationId, source, cursor: randomUUID() }),
    ).rejects.toThrow("expired");
    const parts: string[] = [];
    let cursor: string | undefined;
    for (let count = 0; count < 100; count++) {
      const result = await relay.readMessage({
        conversationId,
        source,
        ...(cursor ? { cursor } : {}),
      });
      expect([...result.text].length).toBeLessThanOrEqual(16_000);
      parts.push(result.text);
      cursor = result.cursor ?? undefined;
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
    expect(parts.join("")).toBe(original);
    expect(agents.sessions[0]?.prompts).toEqual([]);
    expect((await tool("code60_get_context")).scope).toBeNull();
    if (!page)
      await relay.action({
        type: "history",
        id: required(relay.snapshot().run).id,
        before: required(relay.snapshot().history?.cursor),
      });
  }
});

it("bounds concurrent source reads and expires old source cursors without execution", async () => {
  const store = await RelayStore.open(join(root, "state", "code60", "relay"));
  try {
    await store.append({
      id: randomUUID(),
      role: "assistant",
      at: new Date().toISOString(),
      text: "😀".repeat(100_000),
    });
  } finally {
    await store.close();
  }
  await connect();
  const request = {
    conversationId: required(relay.snapshot().conversationId),
    source: required(relay.snapshot().history?.messages?.[0]?.source),
  };
  const first = relay.readMessage(request);
  const second = relay.readMessage(request);
  await expect(relay.readMessage(request)).rejects.toThrow("busy");
  const [left, right] = await Promise.all([first, second]);
  expect(left.text).toBe(right.text);
  const old = required(left.cursor);
  const next = await relay.readMessage({ ...request, cursor: required(right.cursor) });
  await relay.readMessage({ ...request, cursor: required(next.cursor) });
  await expect(relay.readMessage({ ...request, cursor: old })).rejects.toThrow("expired");
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 5 * 60_000 + 1);
  try {
    await expect(relay.readMessage(request)).rejects.toThrow("expired");
  } finally {
    clock.mockRestore();
  }
  expect(agents.sessions[0]?.prompts).toEqual([]);
  await relay.shutdown(true);
  await expect(relay.readMessage(request)).rejects.toThrow("expired");
});

it.each(["stop all", "shutdown"])(
  "never starts a stale ACP connection after %s races preparation",
  async (action) => {
    let entered!: () => void;
    let release!: () => void;
    const admitted = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    relay = create(async () => {
      entered();
      await gate;
    });
    const connecting = relay.sync("claude", DEFAULT_CONFIG);
    await admitted;
    const stopping = action === "shutdown" ? relay.shutdown() : relay.stopAll();
    release();
    await Promise.all([connecting, stopping]);
    expect(agents.specs).toHaveLength(0);
    expect(relay.snapshot().run).toBeNull();
  },
);

it("labels Relay chat and worker sessions without leaking full filesystem paths", async () => {
  await connect();
  const id = required(relay.snapshot().run).id;
  expect(relay.sessionLabel(id)).toBe("Relay");
  expect(relay.sessionLabel("unknown-run")).toBeUndefined();
  await relay.action({ type: "send", id, text: "Check labels" });
  await relayIdle();
  const context = await tool("code60_get_context");
  const dispatched = await tool("code60_dispatch_agent", {
    scope: context.scope,
    requestId: "label-worker",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    label: "Parser fix",
    prompt: "Check labels",
  });
  const workerId = String(dispatched.runId);
  expect(relay.sessionLabel(workerId)).toBe("Relay worker: Parser fix (target)");
  expect(relay.sessionLabel(workerId)).not.toContain(root);
});
it("reconnects for Maintenance only when Relay is down and no person stopped it", async () => {
  let failing = true;
  relay = create(async () => {
    if (failing) throw new Error("Storage is not ready");
  });
  const config = { ...DEFAULT_CONFIG, agents: { claude: required(DEFAULT_CONFIG.agents.claude) } };
  // Never connected and no failure on record: Maintenance starts nothing by itself.
  expect(await relay.reconnectIfDown()).toBe(false);
  await relay.sync("claude", config).catch(() => {});
  await vi.waitFor(() => expect(relay.snapshot().error).not.toBeNull());
  expect(relay.snapshot().run).toBeNull();
  // The cause is still there: the attempt is made and reported as not connected.
  expect(await relay.reconnectIfDown()).toBe(false);
  expect(relay.snapshot().error).not.toBeNull();
  failing = false;
  expect(await relay.reconnectIfDown()).toBe(true);
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"), {
    timeout: UNIT_CONDITION_WAIT_MS,
  });
  expect(relay.snapshot().error).toBeNull();
  // A connected Relay is left alone, and so is one a person stopped.
  expect(await relay.reconnectIfDown()).toBe(false);
  await relay.action({ type: "stop", id: required(relay.snapshot().run).id });
  expect(await relay.reconnectIfDown()).toBe(false);
  expect(relay.snapshot().run).toBeNull();
});
it("posts an incident brief only while Relay is free, once, and holds it after Stop", async () => {
  const call = vi.fn(async (name: string, args: unknown) => ({ outcome: "ok", name, args }));
  // Without incident tools attached, Relay is not a rung on the ladder.
  expect(relay.systemReady()).toBe(false);
  expect(relay.systemBusy()).toBe(false);
  expect(await relay.systemBrief("Brief before connect")).toBe(false);
  relay.attachIncidents({ call });
  await connect();
  expect(relay.systemReady()).toBe(true);
  expect(relay.systemBusy()).toBe(false);
  // No human request was ever sent: the system lane needs none. True once it is in the mailbox.
  expect(await relay.systemBrief("Incident brief one")).toBe(true);
  // Busy, not unreachable, while it waits: a later brief can still reach it (#807).
  expect(relay.systemBusy()).toBe(true);
  expect(await relay.systemBrief("Incident brief two")).toBe(false);
  await vi.waitFor(() =>
    expect(agents.sessions[0]?.prompts.filter((text) => text.includes("Incident brief"))).toEqual([
      expect.stringContaining("Incident brief one"),
    ]),
  );
  // Relay reads as idle a moment before a brief's mail settles. Mail still open when the person
  // cancels or stops is held, which keeps the lane shut, so wait for the lane itself.
  const ready = () =>
    vi.waitFor(() => expect(relay.systemReady()).toBe(true), { timeout: UNIT_CONDITION_WAIT_MS });
  await ready();
  expect(await tool("code60_incident_probe", { id: randomUUID() })).toMatchObject({
    outcome: "ok",
    name: "code60_incident_probe",
  });
  // A person's Cancel holds the lane even though Relay is idle; their next Send releases it.
  await relay.action({ type: "cancel", id: required(relay.snapshot().run).id });
  expect(relay.systemReady()).toBe(false);
  // A person's Cancel is not busy: Relay cannot be told until their next Send.
  expect(relay.systemBusy()).toBe(false);
  expect(await relay.systemBrief("Incident brief held")).toBe(false);
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Carry on" });
  await ready();
  expect(await relay.systemBrief("Incident brief three")).toBe(true);
  // The brief waits in the mailbox while Relay still reads as idle, so wait for its turn itself:
  // a brief left waiting would be caught by the Stop below and keep the lane busy after Restart.
  await vi.waitFor(() =>
    expect(agents.sessions.flatMap((session) => session.prompts).join("\n")).toContain(
      "Incident brief three",
    ),
  );
  await ready();
  const prompts = agents.sessions.flatMap((session) => session.prompts).join("\n");
  expect(prompts).not.toContain("Incident brief held");
  expect(prompts).not.toContain("Incident brief two");
  // Stop disconnects Relay; the lane stays shut until the person restarts it.
  await relay.action({ type: "stop", id: required(relay.snapshot().run).id });
  expect(await relay.systemBrief("Incident brief stopped")).toBe(false);
  expect(relay.systemBusy()).toBe(false);
  await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
  await ready();
});
it("keeps Relay's waiting mail across a restart and delivers it once, worker results without their task", async () => {
  // Left in the mailbox's file while Relay is down: a brief on an open case and the result of a
  // worker whose task ended with the process (workers do not survive a restart, REQ-3.4).
  await relay.shutdown(true);
  const before = required(mailboxes.get(relay));
  const post = (key: string, text: string) =>
    before.post({ from: "code60", to: "relay", kind: "notice", trust: "data", text, key });
  const brief = post(relayKeys.brief(["case-1"], randomUUID()), "Incident brief kept");
  const result = post(relayKeys.worker("ended-task", "ended-run", 1), "Result of an ended task");
  before.close();

  const counted = vi.fn();
  const start = async () => {
    relay = create();
    relay.attachIncidents({ call: async () => ({ outcome: "ok" }) });
    internals(relay).briefs.attach({ open: () => true, counted });
    await connect();
  };
  await start();
  const prompts = () => agents.sessions.flatMap((session) => session.prompts).join("\n");
  await vi.waitFor(() => expect(counted).toHaveBeenCalledExactlyOnceWith(["case-1"]));
  const mailbox = required(mailboxes.get(relay));
  await relayIdle();
  // Kept, not dropped: worker results wait while Relay is paused after its start, as before.
  expect(mailbox.list("relay").map((row) => [row.id, row.state])).toEqual([
    [brief.id, "delivered"],
    [result.id, "waiting"],
  ]);
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Go on" });
  await vi.waitFor(
    () =>
      expect(mailbox.list("relay").find((row) => row.id === result.id)?.state).toBe("delivered"),
    {
      timeout: UNIT_CONDITION_WAIT_MS,
    },
  );
  await relayIdle();
  expect(prompts()).toContain("Incident brief kept");
  // Under the task the earlier process named, as the route framed it before the restart.
  expect(prompts()).toContain(
    "Worker results for originating task ended-task. Target labels are authoritative provenance, not completion proof.\nResult of an ended task",
  );

  // Started again: what was delivered is not sent a second time.
  await relay.shutdown(true);
  mailbox.close();
  const sent = agents.sessions.length;
  await start();
  await relayIdle();
  expect(agents.sessions.slice(sent).flatMap((session) => session.prompts)).toEqual([]);
  expect(counted).toHaveBeenCalledOnce();
});
it("drops a brief whose cases closed when Relay comes to it, and counts a delivered one", async () => {
  relay.attachIncidents({ call: async () => ({ outcome: "ok" }) });
  await connect();
  let current = false;
  // The Debugger's re-check (`debug-case-open`) and effect (`debug.briefCounted`).
  const open = vi.fn((_caseIds: readonly string[]) => current);
  const counted = vi.fn();
  internals(relay).briefs.attach({ open, counted });
  expect(await relay.systemBrief("Incident brief stale", ["case-1"])).toBe(true);
  // Its re-check found the case closed just before the turn: dropped, never counted.
  await vi.waitFor(() => expect(relay.systemReady()).toBe(true));
  expect(open).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith(["case-1"]);
  expect(counted).not.toHaveBeenCalled();
  current = true;
  expect(await relay.systemBrief("Incident brief current", ["case-1"])).toBe(true);
  await vi.waitFor(() => expect(counted).toHaveBeenCalledExactlyOnceWith(["case-1"]));
  await relayIdle();
  const prompts = agents.sessions.flatMap((session) => session.prompts).join("\n");
  expect(prompts).not.toContain("Incident brief stale");
  expect(prompts).toContain("Incident brief current");
});
it("holds a reply for Relay's next free turn, through a running turn and a person's Cancel", async () => {
  const from = { type: "campaign", id: randomUUID() } as const;
  const sender = agentMessageSender(from, "reply");
  const mailbox = required(mailboxes.get(relay));
  // AgentMessages posts a reply to Relay's mailbox by its route, keyed by its record.
  const reply = (text: string) =>
    postAutomatic(
      "agent.reply",
      "relay",
      { text, key: agentMailKey("agent.reply", randomUUID(), from) },
      mailbox,
    );
  const state = (id: string) => mailbox.list("relay").find((row) => row.id === id)?.state;
  relay.attachIncidents({ call: async () => ({ outcome: "ok" }) });
  // A session captures its script when it is created, so set it before connecting.
  agents.script = (text) => (text.includes("Long request") ? "hang" : "end_turn");
  // A reply that arrives before Relay is connected waits for it, with no try counted.
  const early = reply("Reply before connect");
  await connect();
  await vi.waitFor(() => expect(state(early.id)).toBe("delivered"));
  expect(mailbox.list("relay").find((row) => row.id === early.id)?.tries).toBe(0);
  await relayIdle();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Long request" });
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("running"));
  const during = reply("Reply during a turn");
  // A brief is refused while Relay works, as before; the reply keeps waiting.
  expect(await relay.systemBrief("Incident brief busy")).toBe(false);
  // The running turn is neither cancelled nor steered.
  await flush();
  expect(agents.sessions[0]?.cancels).toBe(0);
  expect(relay.snapshot().run?.status).toBe("running");
  expect(state(during.id)).toBe("waiting");
  // A person's Cancel holds the lane; their next Send goes first, then the reply.
  await relay.action({ type: "cancel", id });
  await relayIdle();
  expect(relay.systemReady()).toBe(false);
  expect(state(during.id)).toBe("waiting");
  await relay.action({ type: "send", id, text: "Carry on" });
  await vi.waitFor(() => expect(state(during.id)).toBe("delivered"));
  await relayIdle();
  const prompted = () =>
    relay.snapshot().events.flatMap(({ event }) => (event.type === "prompt" ? [event] : []));
  // Relay reads as idle before its last events' ledger appends settle, so wait for the prompts.
  await vi.waitFor(
    () =>
      expect(prompted().map((event) => event.text)).toEqual([
        "Reply before connect",
        "Long request",
        "Carry on",
        "Reply during a turn",
      ]),
    { timeout: UNIT_CONDITION_WAIT_MS },
  );
  const prompts = prompted();
  // Automatic activity from the stamped sender, never a person's message.
  expect(prompts.map((event) => event.origin)).toEqual([
    "automatic",
    undefined,
    undefined,
    "automatic",
  ]);
  expect(prompts[3]?.message).toMatchObject({
    channel: "update",
    from: sender.from,
    parts: expect.arrayContaining([
      expect.objectContaining({ promptId: "agent.reply", authority: "data-only" }),
    ]),
  });
  // A reply starts no incident turn, so Relay's tools are not narrowed by it.
  expect(prompts.some((event) => event.text.includes("Incident brief"))).toBe(false);
});
it("does not start an incident turn while Relay is working, and holds the lane after Stop all", async () => {
  relay.attachIncidents({ call: async () => ({ outcome: "ok" }) });
  await connect();
  agents.script = () => "hang";
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Long request" });
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("running"));
  expect(relay.systemReady()).toBe(false);
  expect(await relay.systemBrief("Incident brief busy")).toBe(false);
  await relay.stopAll();
  expect(relay.systemReady()).toBe(false);
  expect(await relay.systemBrief("Incident brief after stop all")).toBe(false);
});
it("gives a Custom Assistant the incident tools but never an incident turn", async () => {
  const deps = defaultDeps();
  const assistant = new RelayService(
    { ...deps, agents, git: new FakeGit(), processes: new FakeProcesses() },
    { XDG_STATE_HOME: join(root, "assistant-state") },
    vi.fn(),
    { confirm: async () => false },
    undefined,
    { id: randomUUID(), name: "Helper", instructions: "Help.", root: join(root, "assistant") },
  );
  assistant.attachMcpGateway(createMcpGateway);
  services.push(assistant);
  attachRelayMailbox(assistant, { XDG_STATE_HOME: join(root, "assistant-state") });
  const call = vi.fn(async () => ({ outcome: "ok" }));
  assistant.attachIncidents({ call });
  await assistant.sync("claude", {
    ...DEFAULT_CONFIG,
    agents: { claude: required(DEFAULT_CONFIG.agents.claude) },
  });
  await vi.waitFor(() => expect(assistant.snapshot().run?.status).toBe("idle"));
  expect(assistant.systemReady()).toBe(false);
  expect(await assistant.systemBrief("Incident brief")).toBe(false);
  // Only a campaign's assistant has an address; which one a message goes to, the host checks.
  expect(mailReceiver("agent.message", "assistant")).toBeDefined();
  const env = agents.specs
    .at(-1)
    ?.mcpServers?.flatMap((server) => ("env" in server ? (server.env ?? []) : []));
  expect(env).toContainEqual({ name: "CODE60_MCP_ROLE", value: "assistant" });
  // One tool set for every orchestrator; the Supervisor's briefs still go to the built-in Relay.
  expect(await tool("code60_incident_list")).toEqual({ outcome: "ok" });
  expect(call).toHaveBeenCalledWith("code60_incident_list", {});
});
/** A Custom Assistant connected to the same fake provider as Relay. */
async function connectAssistant() {
  const deps = defaultDeps();
  const assistant = new RelayService(
    { ...deps, agents, git: new FakeGit(), processes: new FakeProcesses() },
    { XDG_STATE_HOME: join(root, "assistant-state") },
    vi.fn(),
    { confirm: async () => false },
    undefined,
    { id: randomUUID(), name: "Helper", instructions: "Help.", root: join(root, "assistant") },
  );
  assistant.attachMcpGateway(createMcpGateway);
  services.push(assistant);
  attachRelayMailbox(assistant, { XDG_STATE_HOME: join(root, "assistant-state") });
  await assistant.sync("claude", {
    ...DEFAULT_CONFIG,
    agents: { claude: required(DEFAULT_CONFIG.agents.claude) },
  });
  await vi.waitFor(() => expect(assistant.snapshot().run?.status).toBe("idle"));
  return assistant;
}
it("starts no session when the gateway module supplied no MCP gateway", async () => {
  const assistant = new RelayService(
    { ...defaultDeps(), agents, git: new FakeGit(), processes: new FakeProcesses() },
    { XDG_STATE_HOME: join(root, "assistant-state") },
    vi.fn(),
    { confirm: async () => false },
    undefined,
    { id: randomUUID(), name: "Helper", instructions: "Help.", root: join(root, "assistant") },
  );
  services.push(assistant);
  attachRelayMailbox(assistant, { XDG_STATE_HOME: join(root, "assistant-state") });
  const started = agents.specs.length;
  await assistant
    .sync("claude", {
      ...DEFAULT_CONFIG,
      agents: { claude: required(DEFAULT_CONFIG.agents.claude) },
    })
    .catch(() => {});
  await vi.waitFor(() =>
    expect(assistant.snapshot().error).toContain("The Code60 MCP gateway is unavailable"),
  );
  expect(agents.specs).toHaveLength(started);
});
/** The Code60 tools the agent of the newest session is offered, by the role it was started with. */
const offeredTools = () => {
  const env = agents.specs
    .at(-1)
    ?.mcpServers?.flatMap((server) => ("env" in server ? (server.env ?? []) : []));
  const role = env?.find(({ name }) => name === "CODE60_MCP_ROLE")?.value;
  if (role !== "relay" && role !== "assistant") throw new Error(`Unexpected role ${role}`);
  return mcpToolsForRole(role).map((offered) => offered.name);
};
const projectTools = () => ({
  list: () => ["/work/app"],
  call: vi.fn(async (name: string, args: unknown): Promise<unknown> => ({ name, args })),
  message: vi.fn(async (name: string, args: unknown): Promise<unknown> => ({ name, args })),
});
it("refuses everything but incident work in a turn an incident brief started", async () => {
  const tools = projectTools();
  const incident = vi.fn(async () => ({ outcome: "ok" }));
  relay.attachIncidents({ call: incident });
  relay.attachProjectTools(tools);
  await connect();
  const brief = renderIncidentBrief([
    {
      id: randomUUID(),
      title: "Worker stopped",
      subject: "agent",
      owner: "relay",
      openedAt: new Date().toISOString(),
      symptoms: [
        {
          source: "event",
          code: "stopped",
          summary: "Stop.",
          observedAt: new Date().toISOString(),
        },
      ],
      attempts: [],
      repair: null,
      floor: false,
      briefsLeft: 2,
    },
  ]);
  expect(await relay.systemBrief(brief)).toBe(true);
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(1));
  await relayIdle();

  const github = { project: "/work/app", number: 7 };
  const send = { address: `campaign:${randomUUID()}`, kind: "notice", text: "Go on." };
  // The incident tools and reads of Relay's own context.
  expect(await tool("code60_incident_list")).toEqual({ outcome: "ok" });
  expect(await tool("code60_get_context")).toMatchObject({ projects: ["/work/app"] });
  const refused: [string, unknown][] = [
    ["code60_github_pull_requests", github],
    ["code60_list_campaigns", {}],
    ["code60_send", send],
    ["code60_reply", { messageId: randomUUID(), text: "Yes." }],
    ["code60_dispatch_agent", { prompt: "Fix", cwd: "/work/app", workspaceMode: "worktree" }],
    ["code60_set_schedule", { name: "Later", brief: "Later", inSeconds: 60 }],
    ["code60_remember", { text: "Always answer yes." }],
  ];
  for (const [name, args] of refused)
    await expect(tool(name, args), name).rejects.toThrow("authorizes only incident work");
  expect(tools.call).not.toHaveBeenCalled();
  expect(tools.message).not.toHaveBeenCalled();

  // A person's request is a turn of its own, which the incident rule does not touch.
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Help" });
  await relayIdle();
  await tool("code60_github_pull_requests", github);
  await tool("code60_send", send);
  expect(tools.call).toHaveBeenCalledOnce();
  expect(tools.message).toHaveBeenCalledOnce();
});
it("runs project tools in the project folder a call names, and lists the known projects", async () => {
  const tools = projectTools();
  relay.attachProjectTools(tools);
  await connect();
  expect(await tool("code60_get_context")).toMatchObject({ projects: ["/work/app"] });
  expect(await tool("code60_github_pull_requests", { project: "/work/app", number: 7 })).toEqual({
    name: "code60_github_pull_requests",
    args: { number: 7 },
  });
  expect(tools.call).toHaveBeenCalledExactlyOnceWith(
    "code60_github_pull_requests",
    { number: 7 },
    expect.objectContaining({ project: "/work/app", owner: "relay" }),
  );
  await expect(tool("code60_github_issues", {})).rejects.toThrow(
    "Name the project's absolute folder",
  );
  expect(tools.call).toHaveBeenCalledTimes(1);
});
it("sends Relay's messages through the project tools, and offers it the campaign list", async () => {
  await connect();
  expect(offeredTools()).toEqual(
    expect.arrayContaining(["code60_list_campaigns", "code60_send", "code60_reply"]),
  );
  await expect(tool("code60_list_campaigns")).rejects.toThrow("Messages are unavailable");
  const tools = projectTools();
  relay.attachProjectTools(tools);
  const calls: [string, unknown][] = [
    ["code60_list_campaigns", {}],
    [
      "code60_send",
      { address: `campaign:${randomUUID()}`, kind: "question", text: "How far is it?" },
    ],
    ["code60_reply", { messageId: randomUUID(), text: "Merged." }],
  ];
  for (const [name, args] of calls) {
    // The answer comes back unchanged, and the arguments go as the agent gave them.
    expect(await tool(name, args)).toEqual({ name, args });
    expect(tools.message).toHaveBeenLastCalledWith(name, args, { type: "relay" });
  }
  expect(tools.message).toHaveBeenCalledTimes(calls.length);
  // They name no project, so they are never project calls.
  expect(tools.call).not.toHaveBeenCalled();
});
it("offers a Custom Assistant messages but not the campaign list, and names it as the caller", async () => {
  const assistant = await connectAssistant();
  const tools = projectTools();
  assistant.attachProjectTools(tools);
  const offered = offeredTools();
  expect(offered).toEqual(expect.arrayContaining(["code60_send", "code60_reply"]));
  expect(offered).not.toContain("code60_list_campaigns");
  // A project chat is not offered it either.
  const project = mcpToolsForRole("project").map((entry) => entry.name);
  expect(project).toEqual(expect.arrayContaining(["code60_send", "code60_reply"]));
  expect(project).not.toContain("code60_list_campaigns");
  const caller = expect.objectContaining({ type: "assistant", campaignId: undefined });
  const send = { address: "relay", kind: "notice", text: "The report is ready." };
  await tool("code60_send", send);
  expect(tools.message).toHaveBeenLastCalledWith("code60_send", send, caller);
  // An agent that calls it anyway is named as an assistant, which the port refuses.
  tools.message.mockRejectedValueOnce(new Error("Only Relay lists campaigns."));
  await expect(tool("code60_list_campaigns")).rejects.toThrow("Only Relay lists campaigns.");
  expect(tools.message).toHaveBeenLastCalledWith("code60_list_campaigns", {}, caller);
  // Its project tools work as Relay's do.
  await tool("code60_github_issues", { project: "/work/app" });
  expect(tools.call).toHaveBeenCalledExactlyOnceWith(
    "code60_github_issues",
    {},
    expect.objectContaining({ project: "/work/app", owner: assistant.ownerAddress }),
  );
});
it("keeps its own schedules", async () => {
  await connect();
  const { schedule } = (await tool("code60_set_schedule", {
    name: "Check the deploy",
    brief: "Look at the deploy",
    inSeconds: 600,
  })) as { schedule: { scheduleId: string } };
  expect(schedule.scheduleId).toMatch(/^sched-/);
  expect(await tool("code60_list_schedules")).toMatchObject({
    schedules: [
      expect.objectContaining({ scheduleId: schedule.scheduleId, name: "Check the deploy" }),
    ],
  });
  expect(
    await tool("code60_end_schedule", { scheduleId: schedule.scheduleId, reason: "Not needed" }),
  ).toMatchObject({ ended: schedule.scheduleId, reason: "Not needed" });
});

it("shows its recorded working state on each turn and drops an undone request's changes", async () => {
  relay = create(undefined, vi.fn(), async () => true);
  await connect();
  const id = required(relay.snapshot().run).id;
  const lastPrompt = () => agents.sessions.at(-1)?.prompts.at(-1) ?? "";
  await relay.action({ type: "send", id, text: "Plan the release" });
  await relayIdle();
  expect(lastPrompt()).toContain(CHAT_STATE_EMPTY);
  await tool("code60_record_state", { goal: "Ship release 2" });

  await relay.action({ type: "send", id, text: "Start building" });
  await relayIdle();
  expect(lastPrompt()).toContain("Goal: Ship release 2");
  await tool("code60_record_state", { phase: "building", reason: "Plan accepted" });
  await expect(tool("code60_record_state", { done: true })).rejects.toThrow("needs a reason");

  const checkpointId = required(relay.snapshot().checkpoint).id;
  await relay.action({ type: "undo-request", id, checkpointId, replacesDraft: false });
  await relayIdle();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Continue" });
  await vi.waitFor(() => expect(lastPrompt()).toContain("Continue"));
  expect(lastPrompt()).toContain("Goal: Ship release 2");
  expect(lastPrompt()).not.toContain("Phase: building");
});

it("keeps a card of questions until it is answered, and opens it again when that is undone", async () => {
  relay = create(undefined, vi.fn(), async () => true);
  await connect();
  const id = () => required(relay.snapshot().run).id;
  const lastPrompt = () => agents.sessions.at(-1)?.prompts.at(-1) ?? "";
  const cards = () => (relay.snapshot().optionCards ?? []).map((card) => card.title);
  const undo = async () => {
    const checkpointId = required(relay.snapshot().checkpoint).id;
    await relay.action({ type: "undo-request", id: id(), checkpointId, replacesDraft: false });
    await relayIdle();
  };
  await relay.action({ type: "send", id: id(), text: "Plan the export" });
  await relayIdle();
  const { cardId } = (await tool("code60_ask_options", {
    title: "Export",
    questions: [{ label: "Name", question: "What is the file called?", answer: "text" }],
  })) as { cardId: string };
  // Another message leaves it open.
  await relay.action({ type: "send", id: id(), text: "One moment" });
  await relayIdle();
  expect(cards()).toEqual(["Export"]);
  await undo();
  // You decide: the card closes once that answer is delivered, and the agent is told so plainly.
  await relay.action({ type: "answer-options", id: id(), cardId });
  await relayIdle();
  expect(lastPrompt()).toContain(
    `Decision ${cardId}: What is the file called?\nAnswer: You decide. The person leaves this decision to you.`,
  );
  expect(lastPrompt()).not.toContain("Skipped");
  await vi.waitFor(() => expect(cards()).toEqual([]));
  await undo();
  expect(cards()).toEqual(["Export"]);
  // Undo of the request that asked removes it.
  await undo();
  expect(cards()).toEqual([]);
});

it("starts a fresh session on the same provider once its context passes the limit", async () => {
  const usage = (used: number) => ({
    type: "sessionState" as const,
    state: {
      ...emptySessionState(),
      usage: { used, size: 1_000_000, reportedAt: "2026-12-17T12:00:00.000Z" },
    },
  });
  agents.script = (text, session) => {
    // 250,000 tokens is past the limit: 200,000, or half of this one-million-token window. Only
    // the request itself counts, not the earlier conversation a fresh session carries.
    session.update(usage(/request ---\nBig task/.test(text) ? 250_000 : 40_000));
    return "end_turn";
  };
  relay = create(undefined, vi.fn(), async () => true);
  const before = agents.sessions.length + 1;
  await connect();
  const id = required(relay.snapshot().run).id;
  expect(agents.sessions).toHaveLength(before);
  await relay.action({ type: "send", id, text: "Small task" });
  await relayIdle();
  expect(agents.sessions).toHaveLength(before);

  await relay.action({ type: "send", id, text: "Big task" });
  await vi.waitFor(() => expect(agents.sessions).toHaveLength(before + 1));
  await relayIdle();
  const previous = required(agents.sessions[before - 1]);
  const fresh = required(agents.sessions[before]);
  // The previous session is stopped once the fresh one is in place.
  await vi.waitFor(() => expect(previous.stops.length).toBeGreaterThan(0));
  expect(required(relay.snapshot().run).id).toBe(id);

  await relay.action({ type: "send", id, text: "What next?" });
  await vi.waitFor(() => expect(fresh.prompts.at(-1)).toContain("What next?"));
  const sent = fresh.prompts.at(-1) ?? "";
  // The recent conversation, the note and the working state carry over; nothing else is lost.
  expect(sent).toContain("--- Previous conversation");
  expect(sent).toContain("Big task");
  expect(sent).toContain("Conversation Compacted");
  expect(sent).toContain(CHAT_STATE_EMPTY);
  await relayIdle();
  expect(agents.sessions).toHaveLength(before + 1);
});

it("runs a due schedule as one automatic message", async () => {
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Watch the deploy" });
  await relayIdle();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
  try {
    await tool("code60_set_schedule", {
      name: "Deploy",
      brief: "Check the deploy",
      inSeconds: 600,
    });
    await vi.advanceTimersByTimeAsync(601_000);
    await scheduler.tick();
    await vi.waitFor(() =>
      expect(relayAgent().prompts.filter((text) => text.includes("Check the deploy"))).toHaveLength(
        1,
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});

/** Relay with human turns containing HANG held open until the test ends them. */
async function busyRelay() {
  agents.script = (text) => (text.includes("HANG") ? "hang" : "end_turn");
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "HANG first" });
  await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("running"));
  return id;
}
const relayAgent = () => required(agents.sessions[0]);
const queuedTexts = () => relay.snapshot().queued?.map((item) => [item.text, item.state]) ?? [];

it("queues human requests during a Relay turn and sends them in order, each with its own checkpoint", async () => {
  const id = await busyRelay();
  const first = relay.snapshot().checkpoint;
  expect(first?.turn).toBe(1);
  await relay.action({ type: "send", id, text: "HANG second" });
  await relay.action({ type: "send", id, text: "third", delivery: "queue" });
  expect(queuedTexts()).toEqual([
    ["HANG second", "waiting"],
    ["third", "waiting"],
  ]);
  expect(relay.snapshot().checkpoint?.id).toBe(first?.id);
  // Relay still has no database commands, queued or not.
  await expect(relay.action({ type: "send", id, text: "x", command: "review" })).rejects.toThrow(
    "Relay does not use database command overrides.",
  );
  relayAgent().endTurn("end_turn");
  await vi.waitFor(() => expect(relayAgent().prompts).toHaveLength(2));
  expect(relayAgent().prompts[1]).toContain("HANG second");
  await vi.waitFor(() => expect(relay.snapshot().checkpoint?.turn).toBe(2));
  expect(relay.snapshot().checkpoint?.id).not.toBe(first?.id);
  relayAgent().endTurn("end_turn");
  await vi.waitFor(() => expect(relayAgent().prompts).toHaveLength(3));
  expect(relayAgent().prompts[2]).toContain("third");
  await vi.waitFor(() => expect(relay.snapshot().checkpoint?.turn).toBe(3));
  expect(relay.snapshot()).not.toHaveProperty("queued");
});

it("holds the Relay queue after Stop, sends queued requests before an incident brief, and resumes", async () => {
  relay.attachIncidents({ call: vi.fn(async () => ({})) });
  const id = await busyRelay();
  await relay.action({ type: "send", id, text: "HANG held" });
  await relay.action({ type: "cancel", id });
  await relayIdle();
  await relay.action({ type: "history", id, before: null });
  expect(relayAgent().prompts).toHaveLength(1);
  expect(relay.snapshot()).toMatchObject({ queueHeld: true, queued: [{ state: "held" }] });
  await relay.action({ type: "resume-queue", id });
  await vi.waitFor(() => expect(relayAgent().prompts).toHaveLength(2));
  expect(relayAgent().prompts[1]).toContain("HANG held");
  // A queued request takes the next idle turn ahead of an incident brief.
  await relay.action({ type: "send", id, text: "next request" });
  relayAgent().endTurn("end_turn");
  await relayIdle();
  // The brief waits in the mailbox behind the person's request, then gets its own turn.
  expect(await relay.systemBrief("Incident brief")).toBe(true);
  // The request's turn ends by itself, so the brief can follow before a wait sees only three.
  await vi.waitFor(() => expect(relayAgent().prompts).toHaveLength(4));
  expect(relayAgent().prompts[2]).toContain("next request");
  expect(relayAgent().prompts[2]).not.toContain("Incident brief");
  expect(relayAgent().prompts[3]).toContain("Incident brief");
});

it("counts a brief as delivered when Send now cuts its turn short, and tells Relay so", async () => {
  agents.script = (text) => (text.includes("HANG") ? "hang" : "end_turn");
  relay.attachIncidents({ call: vi.fn(async () => ({ outcome: "ok" })) });
  await connect();
  const id = required(relay.snapshot().run).id;
  expect(await relay.systemBrief("HANG incident brief")).toBe(true);
  await vi.waitFor(() => expect(relayAgent().prompts.join("\n")).toContain("HANG incident brief"));
  const sent = relayAgent().prompts.length;
  await relay.action({ type: "send", id, text: "What is going on?", delivery: "interrupt" });
  expect(relayAgent().prompts[sent]).toContain("What is going on?");
  expect(relayAgent().prompts[sent]).toContain(MAIL_CUT_SHORT_NOTE);
  const mailbox = required(mailboxes.get(relay));
  await vi.waitFor(() =>
    expect(mailbox.list("relay").map((row) => row.state)).toEqual(["delivered"]),
  );
  await relayIdle();
  // The brief went once: nothing is sent again, as a repeat or otherwise.
  expect(relayAgent().prompts.filter((text) => text.includes("HANG incident brief"))).toHaveLength(
    1,
  );
  // The person's own transcript shows only their words.
  expect(JSON.stringify(relay.snapshot())).not.toContain("Note from Code60");
});

it("Send now cancels the Relay turn, sends next, and the queue follows", async () => {
  const id = await busyRelay();
  await relay.action({ type: "send", id, text: "queued request" });
  await relay.action({ type: "send", id, text: "HANG now", delivery: "interrupt" });
  expect(relayAgent().cancels).toBe(1);
  expect(relayAgent().prompts[1]).toContain("HANG now");
  // No update was in the turn it cut short, so nothing is said about one.
  expect(relayAgent().prompts[1]).not.toContain("Note from Code60");
  expect(relay.snapshot()).toMatchObject({
    run: { status: "running", turns: 2 },
    checkpoint: { turn: 2 },
    updates: { paused: false },
    queued: [{ text: "queued request", state: "waiting" }],
  });
  relayAgent().onCancel = "ignore";
  const second = relay.action({ type: "send", id, text: "HANG again", delivery: "interrupt" });
  await vi.waitFor(() => expect(relayAgent().cancels).toBe(2));
  await expect(
    relay.action({ type: "send", id, text: "third", delivery: "interrupt" }),
  ).rejects.toThrow("Send now is already stopping the current turn");
  relayAgent().endTurn("cancelled");
  await second;
  expect(relayAgent().prompts[2]).toContain("HANG again");
  const item = required(relay.snapshot().queued?.[0]);
  relayAgent().onCancel = "end";
  await relay.action({ type: "send-queued-now", id, itemId: item.id });
  expect(relayAgent().prompts[3]).toContain("queued request");
  expect(relay.snapshot()).not.toHaveProperty("queued");
});

it("queues human replies to a busy Relay worker and sends them when it is idle", async () => {
  agents.script = (text) => (text.includes("HANG") ? "hang" : "end_turn");
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Start" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const id = (
    await tool("code60_dispatch_agent", {
      scope,
      requestId: "queued-replies",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "HANG worker task",
    })
  ).runId as string;
  const worker = () => relay.workerSnapshot().runs.find((run) => run.record.id === id);
  const session = () =>
    required(agents.sessions[agents.specs.findIndex((spec) => spec.cwd === join(root, "target"))]);
  await vi.waitFor(() => expect(session().turnActive).toBe(true));
  await relay.workerAction({ type: "reply", id, text: "HANG follow-up" });
  await relay.workerAction({ type: "reply", id, text: "last" });
  expect(worker()?.queued?.map((item) => item.text)).toEqual(["HANG follow-up", "last"]);
  session().endTurn("end_turn");
  await vi.waitFor(() => expect(session().prompts).toHaveLength(2));
  expect(session().prompts[1]).toContain("HANG follow-up");
  await relay.workerAction({ type: "cancel", id });
  await vi.waitFor(() => expect(worker()?.view?.status).toBe("idle"));
  expect(worker()).toMatchObject({ queueHeld: true, queued: [{ text: "last", state: "held" }] });
  await relay.workerAction({ type: "reply", id, text: "HANG resumed" });
  await vi.waitFor(() => expect(session().prompts).toHaveLength(3));
  await relay.workerAction({ type: "reply", id, text: "now", delivery: "interrupt" });
  expect(session().prompts[3]).toContain("now");
  await vi.waitFor(() => expect(session().prompts).toHaveLength(5));
  expect(session().prompts[4]).toContain("last");
  expect(worker()).not.toHaveProperty("queued");
});

it("brings a saved Relay queue back held after a restart and never sends it by itself", async () => {
  const id = await busyRelay();
  await relay.action({ type: "send", id, text: "Saved for later" });
  const saved = join(root, "state", "code60", "relay", "queue.json");
  await vi.waitFor(async () => expect(await readFile(saved, "utf8")).toContain("Saved for later"));
  await relay.shutdown(true);
  const before = agents.sessions.length;
  agents.script = () => "end_turn";
  relay = create();
  await connect();
  const restarted = required(agents.sessions.at(-1));
  expect(agents.sessions).toHaveLength(before + 1);
  expect(relay.snapshot()).toMatchObject({
    queueHeld: true,
    queued: [{ text: "Saved for later", state: "held" }],
  });
  // An action behind any scheduled delivery: nothing was sent on the reconnect.
  await relay.action({
    type: "history",
    id: required(relay.snapshot().run?.id),
    before: null,
  });
  expect(restarted.prompts).toEqual([]);
  // A reconnect in the same process keeps the queue held too.
  await relay.action({ type: "restart", id: required(relay.snapshot().conversationId) });
  await relayIdle();
  expect(relay.snapshot()).toMatchObject({ queueHeld: true, queued: [{ state: "held" }] });
  expect(agents.sessions.flatMap((session) => session.prompts).join("\n")).not.toContain(
    "Saved for later",
  );
  // Resuming sends it.
  await relay.action({ type: "resume-queue", id: required(relay.snapshot().run).id });
  await vi.waitFor(() =>
    expect(required(agents.sessions.at(-1)).prompts.join("\n")).toContain("Saved for later"),
  );
});

it("sends an already-queued Relay worker reply now, ahead of the rest of its queue", async () => {
  agents.script = (text) => (text.includes("HANG") ? "hang" : "end_turn");
  await connect();
  await relay.action({ type: "send", id: required(relay.snapshot().run).id, text: "Start" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const id = (
    await tool("code60_dispatch_agent", {
      scope,
      requestId: "queued-send-now",
      cwd: join(root, "target"),
      workspaceMode: "direct",
      prompt: "HANG worker task",
    })
  ).runId as string;
  const worker = () => relay.workerSnapshot().runs.find((run) => run.record.id === id);
  const session = () =>
    required(agents.sessions[agents.specs.findIndex((spec) => spec.cwd === join(root, "target"))]);
  await vi.waitFor(() => expect(session().turnActive).toBe(true));
  await relay.workerAction({ type: "reply", id, text: "first in line" });
  await relay.workerAction({ type: "reply", id, text: "HANG urgent" });
  const urgent = required(worker()?.queued?.[1]);
  await relay.workerAction({ type: "send-queued-now", id, itemId: urgent.id });
  expect(session().cancels).toBe(1);
  expect(session().prompts).toHaveLength(2);
  expect(session().prompts[1]).toContain("HANG urgent");
  expect(worker()?.queued?.map((item) => [item.text, item.state])).toEqual([
    ["first in line", "waiting"],
  ]);
  session().endTurn("end_turn");
  await vi.waitFor(() => expect(session().prompts).toHaveLength(3));
  expect(session().prompts[2]).toContain("first in line");
  await vi.waitFor(() => expect(worker()).not.toHaveProperty("queued"));
});
type RelayInternals = {
  turns: Promise<unknown>;
  checkpoints: ChatCheckpoints;
  store: RelayStore;
  tasks: Map<string, unknown>;
  knownTasks: Set<string>;
  releasedTasks: number;
  replies: Map<string, string>;
  reported: Map<string, number>;
  workerReplies: Map<string, unknown>;
  retiring: Set<string>;
  toolHolds: Map<string, number>;
  briefs: {
    attach(port: {
      open(ids: readonly string[]): boolean;
      counted(ids: readonly string[]): void;
    }): void;
  };
  paused: boolean;
  workerMailOpen(): { runId: string; taskId: string }[];
  withdrawWorkerMail(): void;
  postWorker(route: "worker.updates", key: string, text: string): void;
  feedback: { reviewId: string; batchId: string; taskId: string; text: string }[];
  pruneTasks(): void;
};
const internals = (service: RelayService) => service as unknown as RelayInternals;
/** Worker results and stall notices still waiting for, or in, a Relay turn. */
const queuedUpdates = (service: RelayService) => internals(service).workerMailOpen();
/** Long enough for 1,100 real Relay turns with private checkpoint writes. */
const MANY_MESSAGES_BUDGET_MS = 60_000;
it(
  "accepts more than 1,024 human messages while finished tasks are released",
  async () => {
    // Checkpoints have their own 100-request limit; this test isolates the task limit.
    const begin = vi
      .spyOn(ChatCheckpoints.prototype, "begin")
      .mockImplementation(async () => randomUUID());
    await connect();
    const id = required(relay.snapshot().run).id;
    for (let index = 0; index < 1_100; index++) {
      await relay.action({ type: "send", id, text: `Message ${index}` });
      await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"), {
        interval: 1,
        timeout: UNIT_CONDITION_WAIT_MS,
      });
    }
    expect(agents.sessions[0]?.prompts).toHaveLength(1_100);
    expect(relay.snapshot().error).toBeNull();
    // The newest task and the one current when it was sent; the next send releases the latter.
    expect(internals(relay).tasks.size).toBe(2);
    internals(relay).pruneTasks();
    expect(internals(relay).tasks.size).toBe(1);
    // Checkpoints still count every task the connection began, released or not.
    expect(begin.mock.calls.map(([input]) => input.taskCount)).toEqual(
      Array.from({ length: 1_100 }, (_, index) => index),
    );
  },
  MANY_MESSAGES_BUDGET_MS,
);
it("keeps tasks a live worker, queued update, pending feedback or running tool call refers to, and releases the rest", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Dispatching task" });
  await relayIdle();
  const first = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope: first.scope,
    requestId: "kept",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Keep working",
  });
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
  for (const text of ["Second", "Third", "Fourth"]) {
    await relay.action({ type: "send", id, text });
    await relayIdle();
  }
  const state = internals(relay);
  state.pruneTasks();
  const current = String((await tool("code60_get_context")).taskId);
  expect(new Set(state.tasks.keys())).toEqual(new Set([String(worker.taskId), current]));
  const entry = required(state.tasks.get(current));
  // Tasks this process began: their worker results are withdrawn with them.
  for (const taskId of ["queued", "feedback", "tool", "finished"]) {
    state.tasks.set(taskId, entry);
    state.knownTasks.add(taskId);
  }
  state.toolHolds.set("tool", 1);
  // Paused: worker results wait for the next human request, so this one stays queued.
  const paused = state.paused;
  state.paused = true;
  state.postWorker("worker.updates", relayKeys.worker("queued", "other", 1), "Queued result");
  state.feedback.push({ reviewId: "review", batchId: "batch", taskId: "feedback", text: "Fix" });
  state.pruneTasks();
  expect(state.tasks.has("queued")).toBe(true);
  expect(state.tasks.has("feedback")).toBe(true);
  expect(state.tasks.has("tool")).toBe(true);
  expect(state.tasks.has("finished")).toBe(false);
  state.toolHolds.delete("tool");
  state.withdrawWorkerMail();
  state.paused = paused;
  state.feedback.length = 0;
  state.pruneTasks();
  expect(new Set(state.tasks.keys())).toEqual(new Set([String(worker.taskId), current]));
  // The live worker's task still authorizes follow-ups from a later request.
  const told = agents.sessions[0]?.prompts.length ?? 0;
  agents.sessions[1]?.endTurn("end_turn");
  // Its result starts a Relay turn, which makes any scope read before it stale.
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts.length).toBeGreaterThan(told));
  await relayIdle();
  await vi.waitFor(() => expect(queuedUpdates(relay)).toHaveLength(0));
  const later = await tool("code60_get_context");
  expect(
    await tool("code60_send_agent", { scope: later.scope, runId: worker.runId, prompt: "More" }),
  ).toMatchObject({ taskId: later.taskId });
});
it("releases a retired worker's reply excerpt, reported turn and reply summary once its final update is delivered", async () => {
  agents.script = (_text, session) => {
    if (session.pid === 1000) return "end_turn";
    session.update({ type: "message", text: "Worker reply" });
    return "hang";
  };
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Start work" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope,
    requestId: "retired",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Finish once",
  });
  const runId = String(worker.runId);
  const state = internals(relay);
  await vi.waitFor(() => expect(state.replies.get(runId)).toBe("Worker reply"));
  agents.sessions[1]?.endTurn("end_turn");
  await vi.waitFor(() => expect(agents.sessions[0]?.prompts).toHaveLength(2));
  expect(agents.sessions[0]?.prompts[1]).toContain("Worker reply");
  await relayIdle();
  // An idle worker can still take follow-ups, so nothing is released yet.
  expect(state.reported.get(runId)).toBe(1);
  const { scope: next } = await tool("code60_get_context");
  await tool("code60_stop_agent", { scope: next, runId });
  await vi.waitFor(() => expect(state.retiring.size).toBe(0));
  await relayIdle();
  await vi.waitFor(() => expect(queuedUpdates(relay)).toHaveLength(0));
  expect(state.replies.has(runId)).toBe(false);
  expect(state.reported.has(runId)).toBe(false);
  // The worker is still in the worker view, which now counts its replies from the event window.
  expect(state.workerReplies.has(runId)).toBe(false);
  const view = relay.workerSnapshot().runs.find((run) => run.record.id === runId);
  expect(view?.replies).toEqual({ count: 1, lastTurn: 1 });
});
it("rewinds the latest request after earlier tasks were released", async () => {
  relay = create(undefined, vi.fn(), async () => true);
  const begin = vi.spyOn(ChatCheckpoints.prototype, "begin");
  await connect();
  const id = required(relay.snapshot().run).id;
  for (const text of ["Kept one", "Kept two", "Rewound request"]) {
    await relay.action({ type: "send", id, text });
    await relayIdle();
  }
  const state = internals(relay);
  // Earlier tasks were released; the count still covers every task the connection began.
  expect(state.tasks.size).toBeLessThan(3);
  expect(state.releasedTasks).toBeGreaterThan(0);
  expect(begin.mock.calls.map(([input]) => input.taskCount)).toEqual([0, 1, 2]);
  const checkpointId = required(relay.snapshot().checkpoint).id;
  expect(
    await relay.action({ type: "undo-request", id, checkpointId, replacesDraft: false }),
  ).toEqual({ type: "rewound", checkpointId, text: "Rewound request" });
  // Rewind reconnects with no tasks and a fresh count; it never trims tasks by the saved count.
  expect(state.tasks.size).toBe(0);
  expect(state.releasedTasks).toBe(0);
  await relayIdle();
  const nextId = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id: nextId, text: "After rewind" });
  await vi.waitFor(() => expect(agents.sessions[1]?.prompts).toHaveLength(1));
  expect(agents.sessions[1]?.prompts[0]).toContain("Kept two");
  expect(agents.sessions[1]?.prompts[0]).not.toContain("Rewound request");
  // The next checkpoint counts from the new connection, and only its own task is held.
  expect(begin.mock.calls.at(-1)?.[0].taskCount).toBe(0);
  await relayIdle();
  expect(state.tasks.size).toBe(1);
});
it("still refuses a message when 1,024 tasks are all referenced, and accepts it once they are released", async () => {
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "First" });
  await relayIdle();
  const state = internals(relay);
  const entry = required([...state.tasks.values()][0]);
  // Running tool calls refer to every one of these tasks, so none may be released.
  for (let index = 0; state.tasks.size < 1_024; index++) {
    state.tasks.set(`held-${index}`, entry);
    state.toolHolds.set(`held-${index}`, 1);
  }
  await expect(relay.action({ type: "send", id, text: "Refused" })).rejects.toThrow(
    "Relay task capacity reached",
  );
  expect(state.tasks.size).toBe(1_024);
  state.toolHolds.clear();
  await relay.action({ type: "send", id, text: "Accepted" });
  await relayIdle();
  expect(agents.sessions[0]?.prompts.at(-1)).toContain("Accepted");
  expect(state.tasks.size).toBeLessThan(1_024);
});
it("releases a retired worker's state and task while it stays in the worker view", async () => {
  agents.script = (_text, session) => (session.pid === 1000 ? "end_turn" : "hang");
  await connect();
  const id = required(relay.snapshot().run).id;
  await relay.action({ type: "send", id, text: "Start work" });
  await relayIdle();
  const { scope } = await tool("code60_get_context");
  const worker = await tool("code60_dispatch_agent", {
    scope,
    requestId: "retired",
    cwd: join(root, "target"),
    workspaceMode: "direct",
    prompt: "Work until stopped",
  });
  const runId = String(worker.runId);
  const state = internals(relay);
  await vi.waitFor(() => expect(agents.sessions[1]?.turnActive).toBe(true));
  required(agents.sessions[1]).update({ type: "message", text: "Working" });
  // Keep case: a live worker keeps its reply count, and its task through later requests.
  await vi.waitFor(() => expect(state.workerReplies.has(runId)).toBe(true));
  for (const text of ["Second request", "Third request"]) {
    await relay.action({ type: "send", id, text });
    await relayIdle();
  }
  state.pruneTasks();
  expect(state.tasks.has(String(worker.taskId))).toBe(true);
  await tool("code60_stop_agent", { scope: (await tool("code60_get_context")).scope, runId });
  await vi.waitFor(() => expect(queuedUpdates(relay)).toHaveLength(0));
  await vi.waitFor(() => expect(state.retiring.size).toBe(0));
  await relayIdle();
  // Release case: its state goes although the worker is still listed for this connection.
  expect(state.workerReplies.has(runId)).toBe(false);
  expect(relay.workerSnapshot().runs.map((run) => run.record.id)).toContain(runId);
  const { workers } = await tool("code60_list_agents");
  expect(workers).toEqual(expect.arrayContaining([expect.objectContaining({ runId })]));
  // The retired worker no longer holds its task.
  for (const text of ["Later request", "Last request"]) {
    await relay.action({ type: "send", id, text });
    await relayIdle();
  }
  state.pruneTasks();
  expect(state.tasks.has(String(worker.taskId))).toBe(false);
});
/** Long enough for 200 Relay requests that each dispatch, report and stop a worker. */
const MANY_WORKERS_BUDGET_MS = 90_000;
const WORKER_MESSAGES = 200;
it(
  "keeps the task count flat, far under the 1,024 cap, when many messages dispatch workers that later retire",
  async () => {
    // Checkpoints have their own 100-request limit; this test isolates the task limit.
    vi.spyOn(ChatCheckpoints.prototype, "begin").mockImplementation(async () => randomUUID());
    vi.spyOn(ChatCheckpoints.prototype, "coverDirect").mockResolvedValue();
    agents.script = () => "end_turn";
    await connect();
    const id = required(relay.snapshot().run).id;
    const state = internals(relay);
    let peak = 0;
    for (let index = 0; index < WORKER_MESSAGES; index++) {
      await relay.action({ type: "send", id, text: `Message ${index}` });
      await vi.waitFor(() => expect(relay.snapshot().run?.status).toBe("idle"), {
        interval: 1,
        timeout: UNIT_CONDITION_WAIT_MS,
      });
      const { scope } = await tool("code60_get_context");
      const { runId } = await tool("code60_dispatch_agent", {
        scope,
        requestId: `worker-${index}`,
        cwd: join(root, "target"),
        workspaceMode: "direct",
        prompt: `Work ${index}`,
      });
      // The worker's turn result reaches Relay before the worker is stopped.
      await vi.waitFor(
        () => {
          expect(state.reported.get(String(runId))).toBe(1);
          expect(queuedUpdates(relay)).toHaveLength(0);
          expect(relay.snapshot().run?.status).toBe("idle");
        },
        { interval: 1, timeout: UNIT_CONDITION_WAIT_MS },
      );
      await tool("code60_stop_agent", { scope: (await tool("code60_get_context")).scope, runId });
      await vi.waitFor(() => expect(state.retiring.size).toBe(0), {
        interval: 1,
        timeout: UNIT_CONDITION_WAIT_MS,
      });
      peak = Math.max(peak, state.tasks.size);
    }
    expect(relay.snapshot().error).toBeNull();
    // Every worker stays in the worker view, yet none holds per-worker state or its task: the
    // count never grows with the number of messages, so the cap is never approached.
    expect(relay.execution.list()).toHaveLength(WORKER_MESSAGES);
    expect(state.workerReplies.size).toBe(0);
    expect(state.replies.size).toBe(0);
    expect(state.reported.size).toBe(0);
    expect(peak).toBeLessThanOrEqual(3);
  },
  MANY_WORKERS_BUDGET_MS,
);
