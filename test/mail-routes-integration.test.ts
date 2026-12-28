import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import type { ChatSession } from "../src/application/conversation-coordinator.js";
import { HostChats } from "../src/application/host-chats.js";
import { HostMailbox } from "../src/application/host-mailbox.js";
import { postAutomatic } from "../src/application/mail/post.js";
import { relayKeys } from "../src/application/mail/relay-mail.js";
import type { MailboxTimers } from "../src/application/mailbox.js";
import type { MailRecord } from "../src/application/mailbox-store.js";
import { formatWorkerUpdate, type WorkerUpdate } from "../src/application/mcp-control.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import { RelayService } from "../src/application/relay-service.js";
import {
  type IncidentBrief,
  MAILBOX_LIMITS,
  type MailAddress,
  type MailRouteId,
} from "../src/bridge/index.js";
import { type PromptSender, promptSender } from "../src/contracts/index.js";
import { DEFAULT_CONFIG, defaultDeps } from "../src/core/index.js";
import { Run } from "../src/core/run.js";
import { formatRelayBrief } from "../src/debugger/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { FakeAgents, FakeGit, FakeProcesses, type FakeSession } from "./fakes.js";
import { verifiedAgents } from "./fixtures/verified-agents.js";
import { UNIT_CONDITION_WAIT_MS } from "./support/budgets.js";
import { attachRelayMailbox } from "./support/relay-mailbox.js";

/**
 * Every automatic route end to end through the lasting mailbox (REQ-6.4): the application host,
 * project chats, Work Owners and Relay with a fake provider, each route's text and sender held to
 * the goldens captured before any route moved (`test/goldens/mail-routes.json`). Then a restart
 * with mail of every route waiting, a refused delivery passed along the owner chain to the Inbox,
 * and stale mail dropped by its route's re-check before it takes a turn.
 */

interface Golden {
  route: MailRouteId;
  to: string;
  text: string;
  sender: PromptSender;
}

const GOLDENS: Golden[] = JSON.parse(
  readFileSync(new URL("./goldens/mail-routes.json", import.meta.url), "utf8"),
);

/** The golden of one route to one kind of conversation. */
function golden(route: MailRouteId, kind: "chat" | "relay"): Golden {
  const found = GOLDENS.find(
    (entry) =>
      entry.route === route &&
      (kind === "relay" ? entry.to === "relay" : entry.to.startsWith(`${kind}:`)),
  );
  if (!found) throw new Error(`No golden for ${route} to ${kind}`);
  return found;
}

/**
 * A sender without its trace: the goldens trace worker results to a task the fixture names, which
 * a result posted by the test has no live worker for. Everything else must match.
 */
const untraced = ({ trace: _trace, ...sender }: PromptSender) => sender;

/** The worker results the goldens were rendered from (`test/mail-route-goldens.test.ts`). */
const update: WorkerUpdate = {
  taskId: "task-1",
  runId: "worker-1",
  provider: "claude",
  status: "idle",
  turn: 2,
  stopReason: "end_turn",
  excerpt: "Tests pass.",
};
const ended: WorkerUpdate = {
  taskId: "task-1",
  runId: "worker-2",
  provider: "codex",
  status: "failed",
  turn: 1,
  reason: "The worker process exited",
  excerpt: "",
};
const stalled: WorkerUpdate = {
  taskId: "task-1",
  runId: "worker-3",
  provider: "claude",
  status: "waiting",
  turn: 4,
  excerpt: "Waiting",
  stall: { kind: "permission", minutes: 10 },
};
const brief = {
  id: "case-1",
  title: "Provider sign-in expired",
  subject: "provider",
  owner: "relay",
  openedAt: "2026-12-19T00:00:00.000Z",
  symptoms: [
    {
      source: "health-check",
      code: "provider-auth",
      summary: "Claude is signed out",
      observedAt: "2026-12-19T00:00:00.000Z",
    },
  ],
  attempts: [],
  repair: null,
  floor: true,
  briefsLeft: 2,
} as IncidentBrief;
/** A condition the delivery chain (with its own short timers) meets within this budget. */
const settled = { timeout: UNIT_CONDITION_WAIT_MS };

describe("project chats and Work Owners through the mailbox (application host, fake provider)", () => {
  let directory: string;
  let project: string;
  let projectId: string;
  let controller: ApplicationHost;
  let agents: FakeAgents;
  /** Turns whose prompt contains this text hang until the test ends them. */
  let hangOn: string | undefined;
  /** What a turn waits for before its agent gets it, given the signal that cancels the wait. */
  let prepare: (signal: AbortSignal) => Promise<void>;
  /** Every turn a chat's mail was sent as: its text and `PromptSender`. */
  let sends: MockInstance<HostChats["sendTask"]>;

  beforeEach(async () => {
    directory = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-routes-")));
    project = join(directory, "project");
    await fs.mkdir(project);
    hangOn = undefined;
    prepare = async () => {};
    agents = new FakeAgents((text) => (hangOn && text.includes(hangOn) ? "hang" : "end_turn"));
    const git = new FakeGit();
    git.repoInfo = async () => ({ topLevel: project, commonDir: join(project, ".git") });
    const processes = new FakeProcesses();
    processes.alive.add(process.pid);
    controller = new ApplicationHost(
      {
        ...defaultDeps(),
        agents,
        git,
        ownerPid: process.pid,
        processes,
        memory: () => ({
          event: () => {},
          dispose: () => {},
          prepare: async (_turn, signal) => {
            await prepare(signal);
            return { context: "", rollover: false, used: [] };
          },
        }),
      },
      {
        HOME: join(directory, "home"),
        PATH: join(directory, "bin"),
        XDG_CONFIG_HOME: join(directory, "config"),
        XDG_STATE_HOME: join(directory, "state"),
      },
      { confirm: async () => true },
      {
        mcpGateway: createMcpGateway,
        preferences: filePreferences(join(directory, "state", "desktop.json")),
        openDatabase: vi.fn(openProjectDatabase),
        detectAgent: vi.fn(async () => {}),
      },
    );
    // biome-ignore lint/complexity/useLiteralKeys: Seed a finished onboarding without a production bypass.
    controller["agentSetup"].restore(verifiedAgents(DEFAULT_CONFIG, "claude"));
    await controller.connect(join(directory, "code60.sqlite"), true);
    await controller.providers.setOrchestrationProvider("claude");
    projectId = await controller.open(project);
    // As the gateway starts the mailboxes (src/gateway/server.ts).
    controller.mailbox.attachReceivers(controller.runs);
    controller.mailbox.start();
    sends = vi.spyOn(HostChats.prototype, "sendTask");
  });

  afterEach(async () => {
    try {
      await controller?.shutdown(true);
    } finally {
      vi.restoreAllMocks();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  const identity = () => ({
    projectId,
    databaseEpoch: controller.snapshot().databaseEpoch as number,
  });

  function sessions(): ChatSession[] {
    // biome-ignore lint/complexity/useLiteralKeys: Observe project state without a production accessor.
    return controller["projectHost"].find(project)?.state.conversations.sessions ?? [];
  }

  const providerOf = (session: ChatSession | undefined): FakeSession => {
    const found = agents.sessions.filter((entry) => entry.spec?.cwd === session?.run?.worktree);
    expect(found).toHaveLength(1);
    return found[0] as FakeSession;
  };

  /** Starts a project chat, or a campaign's Work Owner, as New chat does, once it is idle. */
  async function start(campaignId?: string) {
    const before = new Set(sessions());
    await controller.chats.orchestrationChatAction({
      type: "new",
      projectId: identity().projectId,
      ...(campaignId ? { campaign: { id: campaignId } } : {}),
    });
    await vi.waitFor(() => {
      const created = sessions().find((session) => !before.has(session));
      expect(created?.run?.status).toBe("idle");
    }, settled);
    const session = sessions().find((entry) => !before.has(entry)) as ChatSession;
    return { session, provider: providerOf(session) };
  }

  /** A new campaign, for a Work Owner to lead. */
  async function addCampaign(title: string): Promise<string> {
    const id = randomUUID();
    await controller.plugins.invoke("campaigns", "create", { ...identity(), id, title });
    return id;
  }

  /** Has the chat's provider run a turn of the person's that hangs until the test ends it. */
  async function busy(session: ChatSession, provider: FakeSession) {
    hangOn = "Keep working";
    await controller.chats.orchestrationChatAction({
      type: "send",
      id: session.run?.id as string,
      text: "Keep working",
    });
    await vi.waitFor(() => expect(provider.turnActive).toBe(true), settled);
  }

  /** The turns the chat's mail was sent as, in order: text and sender. */
  const turnsOf = (session: ChatSession) =>
    sends.mock.calls
      .filter(([target]) => target === session)
      .map(([, text, origin]) => ({ text, sender: promptSender(origin) }));

  const mail = (address: MailAddress) => controller.mailbox.list(address);

  /** Waits until `count` mail turns were sent to the chat; the fake provider ends each itself. */
  const endTurns = (session: ChatSession, _provider: FakeSession, count: number) =>
    vi.waitFor(() => expect(turnsOf(session).length).toBeGreaterThanOrEqual(count), settled);

  it("delivers each project chat route with its golden text and sender (REQ-1.2 to REQ-1.6)", async () => {
    const { session, provider } = await start();
    const to = `chat:${session.run?.id}` as const;
    await busy(session, provider);
    const post = (route: MailRouteId, text: string, key: string) =>
      postAutomatic(route, to, { text, key }, controller.mailbox);
    // Posted while the chat is busy, so they pile up and the routes' order and grouping decide.
    // Its key names its schedule, so it goes though this host's scheduler never started (#1124).
    post(
      "schedule.run",
      golden("schedule.run", "chat").text,
      `schedule:${"a".repeat(16)}:0000abcd`,
    );
    post("worker.updates", formatWorkerUpdate(update), "worker:worker-1:2:idle");
    post("worker.updates", formatWorkerUpdate(ended), "worker:worker-2:1:failed");
    post("review.feedback", golden("review.feedback", "chat").text, "feedback:review-1:batch-1");
    provider.endTurn("end_turn");
    await endTurns(session, provider, 3);
    await vi.waitFor(
      () => expect(mail(to).map((row) => row.state)).toEqual(Array(4).fill("delivered")),
      settled,
    );
    const turns = turnsOf(session);
    // Feedback first, then both worker results joined into one turn, then the schedule run.
    expect(turns.map((turn) => turn.text)).toEqual([
      golden("review.feedback", "chat").text,
      golden("worker.updates", "chat").text,
      golden("schedule.run", "chat").text,
    ]);
    // Feedback is the person's own request, as HostReviews sent it before the mailbox.
    expect(turns[0]?.sender).toEqual(golden("review.feedback", "chat").sender);
    expect(untraced(turns[1]?.sender as PromptSender)).toEqual(
      untraced(golden("worker.updates", "chat").sender),
    );
    expect(turns[2]?.sender).toEqual(golden("schedule.run", "chat").sender);
    // The agent got the route's own text, not a mail batch around it.
    expect(provider.prompts.some((text) => text.includes("--- Mail ("))).toBe(false);
    expect(
      provider.prompts.some((text) => text.includes(golden("schedule.run", "chat").text)),
    ).toBe(true);

    // A stall notice on its own reads as the golden too.
    post("worker.stall", formatWorkerUpdate(stalled), "worker:worker-3:4:stall-permission");
    await endTurns(session, provider, 4);
    const stall = turnsOf(session)[3];
    expect(stall?.text).toBe(golden("worker.stall", "chat").text);
    expect(untraced(stall?.sender as PromptSender)).toEqual(
      untraced(golden("worker.stall", "chat").sender),
    );
  });

  it("keeps a Work Owner's order and labels while its mail piles up (REQ-1.4, REQ-2.3, REQ-3.2)", async () => {
    const { session, provider } = await start(await addCampaign("Mail routes"));
    const to = `chat:${session.run?.id}` as const;
    await busy(session, provider);
    const post = (route: MailRouteId, text: string, key: string) =>
      postAutomatic(route, to, { text, key }, controller.mailbox);
    const message = golden("agent.message", "chat");
    const event = golden("campaign.event", "chat");
    const feedback = golden("review.feedback", "chat");
    // Posted in the reverse of the order they must go in.
    post("worker.updates", formatWorkerUpdate(update), "worker:worker-1:2:idle");
    controller.mailbox.post({
      from: "assistant:helper",
      to,
      kind: "question",
      trust: "data",
      text: "Which base branch?",
      key: "question:q-1",
    });
    post("campaign.event", event.text, "campaign:review-1");
    post("agent.message", message.text, "agent-message:m-1:relay");
    post("review.feedback", feedback.text, "feedback:review-1:batch-1");
    provider.endTurn("end_turn");
    await endTurns(session, provider, 3);
    await vi.waitFor(
      () => expect(mail(to).every((row) => row.state === "delivered")).toBe(true),
      settled,
    );
    const turns = turnsOf(session);
    // Feedback alone, then everything that reports in one turn, then Relay's message.
    expect(turns).toHaveLength(3);
    expect(turns[0]).toEqual({ text: feedback.text, sender: feedback.sender });
    expect(turns[1]?.text).toMatch(/^Mail from .+\n\n--- Mail \(3\) ---/);
    // In the order they were accepted.
    const texts = ["Worker worker-1", "Which base branch?", event.text.split("\n")[0] as string];
    const at = texts.map((text) => turns[1]?.text.indexOf(text) ?? -1);
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(turns[2]).toEqual({ text: message.text, sender: message.sender });
    expect(turns[2]?.sender.from).toEqual({ kind: "agent", role: "relay" });
  });

  /**
   * Posts a worker result to a chat whose turns wait for their context handoff, which a model takes
   * minutes to write for a long chat, until the returned `finish`. Resolves once the mail waits.
   */
  async function mailDuringHandoff(to: `chat:${string}`) {
    let finish = () => {};
    const handoff = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const waiting = vi.fn(
      (signal: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          void handoff.then(resolve);
        }),
    );
    prepare = waiting;
    postAutomatic(
      "worker.updates",
      to,
      { text: formatWorkerUpdate(update), key: "worker:worker-1:2:idle" },
      controller.mailbox,
    );
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledTimes(1), settled);
    return { finish };
  }

  it("opens other chats while one chat's mail waits for its context handoff", async () => {
    const { session, provider } = await start();
    const { session: other } = await start();
    const to = `chat:${session.run?.id}` as const;
    const { finish } = await mailDuringHandoff(to);

    const opened = vi.fn();
    const opening = controller.chats
      .orchestrationChatAction({ type: "open", projectId, id: other.run?.id as string })
      .then(opened);
    try {
      await vi.waitFor(() => expect(opened).toHaveBeenCalled(), settled);
      // The mail still holds its own chat until its turn starts.
      expect(provider.prompts).toEqual([]);
      expect(session.mailDelivering).toBe(true);
      expect(mail(to).map((row) => row.state)).toEqual(["in_turn"]);
    } finally {
      finish();
      await opening;
    }
    await vi.waitFor(
      () => expect(mail(to).map((row) => row.state)).toEqual(["delivered"]),
      settled,
    );
    expect(turnsOf(session)).toHaveLength(1);
  });

  it("stops a chat during its context handoff and keeps the mail for later", async () => {
    const { session, provider } = await start();
    const to = `chat:${session.run?.id}` as const;
    const { finish } = await mailDuringHandoff(to);
    try {
      await controller.chats.orchestrationChatAction({
        type: "cancel",
        id: session.run?.id as string,
      });
      await vi.waitFor(() => {
        expect(session.mailDelivering).toBe(false);
        expect(session.run?.status).toBe("idle");
        expect(mail(to).map((row) => row.state)).toEqual(["waiting"]);
      }, settled);
      expect(provider.prompts).toEqual([]);
    } finally {
      finish();
    }
  });

  it("lets a Work Owner start a worker in a turn Code60 began, under its latest task", async () => {
    const { session, provider } = await start(await addCampaign("Event dispatch"));
    const id = session.run?.id as string;
    await controller.chats.orchestrationChatAction({ type: "send", id, text: "Fix the bugs" });
    await vi.waitFor(() => {
      expect(session.tasks.length).toBeGreaterThan(0);
      expect(provider.turnActive).toBe(false);
    }, settled);
    const asked = session.tasks.at(-1);
    const before = session.tasks.length;
    // A merged pull request, say: the turn it starts carries no task of its own.
    const event = golden("campaign.event", "chat");
    hangOn = event.text.split("\n")[0];
    postAutomatic(
      "campaign.event",
      `chat:${id}`,
      { text: event.text, key: "campaign:merged-1" },
      controller.mailbox,
    );
    await vi.waitFor(() => expect(provider.turnActive).toBe(true), settled);
    expect(session.taskId).toBeUndefined();
    const call = async (name: string, args: unknown = {}) => {
      const server = provider.spec?.mcpServers?.find((entry) => entry.name === "code60");
      if (!server || !("env" in server)) throw new Error("No chat gateway");
      const env = Object.fromEntries(server.env?.map(({ name, value }) => [name, value]) ?? []);
      const response = await fetch(String(env.CODE60_MCP_GATEWAY_URL), {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.CODE60_MCP_GATEWAY_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name, arguments: args }),
      });
      const body = (await response.json()) as { result?: Record<string, unknown>; error?: string };
      if (!body.result) throw new Error(body.error);
      return body.result;
    };
    const { scope } = await call("code60_get_context");
    const worker = await call("code60_dispatch_agent", {
      scope,
      requestId: "after-merge",
      prompt: "Fix the next bug",
    });
    expect(worker.runId).toEqual(expect.any(String));
    expect(session.taskId).toBe(asked?.id);
    expect(session.tasks).toHaveLength(before);
    provider.endTurn("end_turn");
  });
});

describe("Relay through the mailbox (fake provider)", () => {
  let root: string;
  let agents: FakeAgents;
  let relay: RelayService;
  const services: RelayService[] = [];
  let replies: MockInstance<Run["reply"]>;
  const env = () => ({ XDG_STATE_HOME: join(root, "state") });

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-relay-routes-")));
    agents = new FakeAgents();
    replies = vi.spyOn(Run.prototype, "reply");
  });

  afterEach(async () => {
    await Promise.allSettled(services.splice(0).map((service) => service.shutdown(true)));
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  function create(open: (caseIds: readonly string[]) => boolean = () => true) {
    const git = new FakeGit();
    git.repoInfo = async () => {
      throw new Error("not Git");
    };
    const service = new RelayService(
      { ...defaultDeps(), agents, git, processes: new FakeProcesses() },
      env(),
      vi.fn(),
      { confirm: async () => false },
    );
    service.attachMcpGateway(createMcpGateway);
    services.push(service);
    const mailbox = attachRelayMailbox(service, env());
    service.attachIncidents({ call: async () => ({ outcome: "ok" }) });
    const counted = vi.fn();
    (service as unknown as { briefs: { attach(port: object): void } }).briefs.attach({
      open,
      counted,
    });
    return { service, mailbox, counted };
  }

  async function connect(service: RelayService) {
    await service.sync("claude", {
      ...DEFAULT_CONFIG,
      agents: {
        claude: DEFAULT_CONFIG.agents.claude as NonNullable<typeof DEFAULT_CONFIG.agents.claude>,
      },
    });
    await vi.waitFor(() => expect(service.snapshot().run?.status).toBe("idle"), settled);
  }

  const idle = (service: RelayService) =>
    vi.waitFor(() => expect(service.snapshot().run?.status).toBe("idle"), settled);

  /** Every automatic turn Relay's runs were sent: text and sender. */
  const turns = () =>
    replies.mock.calls.flatMap(([text, origin]) =>
      typeof origin === "object" && origin.automatic
        ? [{ text, sender: promptSender(origin) }]
        : [],
    );

  it("delivers worker results, stall notices and a brief with their golden text and sender (REQ-1.2, REQ-1.7)", async () => {
    ({ service: relay } = create());
    await connect(relay);
    // Worker results wait while Relay is paused; the person's message lets them go.
    await relay.action({ type: "send", id: relay.snapshot().run?.id as string, text: "Go" });
    await idle(relay);
    const mailbox = (
      relay as unknown as { mailHooks: { mailbox: Parameters<typeof postAutomatic>[3] } }
    ).mailHooks.mailbox;
    postAutomatic(
      "worker.updates",
      "relay",
      { text: formatWorkerUpdate(update), key: relayKeys.worker("task-1", "worker-1", 2) },
      mailbox,
    );
    postAutomatic(
      "worker.updates",
      "relay",
      { text: formatWorkerUpdate(ended), key: relayKeys.worker("task-1", "worker-2", 1) },
      mailbox,
    );
    await vi.waitFor(() => expect(turns()).toHaveLength(1), settled);
    await idle(relay);
    expect(turns()[0]).toEqual({
      text: golden("worker.updates", "relay").text,
      sender: golden("worker.updates", "relay").sender,
    });
    postAutomatic(
      "worker.stall",
      "relay",
      {
        text: formatWorkerUpdate(stalled),
        key: relayKeys.stall("task-1", "worker-3", 4, "permission:10"),
      },
      mailbox,
    );
    await vi.waitFor(() => expect(turns()).toHaveLength(2), settled);
    await idle(relay);
    expect(turns()[1]).toEqual({
      text: golden("worker.stall", "relay").text,
      sender: golden("worker.stall", "relay").sender,
    });
    expect(await relay.systemBrief(formatRelayBrief([brief]), ["case-1"])).toBe(true);
    await vi.waitFor(() => expect(turns()).toHaveLength(3), settled);
    expect(turns()[2]).toEqual({
      text: golden("relay.brief", "relay").text,
      sender: golden("relay.brief", "relay").sender,
    });
  });

  it("drops a stale brief and stale feedback by their re-checks (REQ-3.3)", async () => {
    let open = false;
    const made = create(() => open);
    relay = made.service;
    await connect(relay);
    await relay.action({ type: "send", id: relay.snapshot().run?.id as string, text: "Go" });
    await idle(relay);
    const mailbox = made.mailbox;
    // Feedback for a batch that no longer waits.
    const feedback = postAutomatic(
      "review.feedback",
      "relay",
      { text: "Human feedback.", key: relayKeys.feedback("review", "batch", randomUUID()) },
      mailbox,
    );
    // The Debugger's case closed before Relay came to the brief.
    expect(await relay.systemBrief("Incident brief stale", ["case-1"])).toBe(true);
    const states = () => mailbox.list("relay").map((row) => row.state);
    await vi.waitFor(() => expect(states()).toEqual(["settled", "settled"]), settled);
    expect(made.counted).not.toHaveBeenCalled();
    expect(turns()).toEqual([]);
    expect(mailbox.list("relay").map((row) => row.id)).toContain(feedback.id);
    open = true;
  });

  it("delivers a brief, worker results and a stall notice waiting across a restart once (REQ-3.4)", async () => {
    // Waiting in the mailbox's file while Code60 was stopped.
    const before = new HostMailbox(
      env(),
      { all: () => [], run: (_project, run) => run() },
      {
        summaries: () => [],
        snapshots: () => [],
        mailTarget: async () => "gone",
        workerMail: () => undefined,
        attachMail: () => {},
      },
    );
    before.start();
    const posted = [
      postAutomatic(
        "relay.brief",
        "relay",
        { text: "Incident brief kept", key: relayKeys.brief(["case-1"], randomUUID()) },
        before,
      ),
      postAutomatic(
        "worker.updates",
        "relay",
        { text: "Result kept", key: relayKeys.worker("old-task", "old-run", 1) },
        before,
      ),
      postAutomatic(
        "worker.stall",
        "relay",
        { text: "Stall kept", key: relayKeys.stall("old-task", "old-stall", 2, "permission:10") },
        before,
      ),
    ];
    before.close();

    const first = create();
    relay = first.service;
    await connect(relay);
    await vi.waitFor(() => expect(first.counted).toHaveBeenCalledOnce(), settled);
    await idle(relay);
    // Worker results wait for the person's next message, as after any start, and then go.
    await relay.action({ type: "send", id: relay.snapshot().run?.id as string, text: "Go" });
    await vi.waitFor(
      () =>
        expect(first.mailbox.list("relay").map((row) => [row.id, row.state])).toEqual(
          posted.map((row) => [row.id, "delivered"]),
        ),
      settled,
    );
    await idle(relay);
    const texts = turns().map((turn) => turn.text);
    expect(texts.filter((text) => text.includes("Incident brief kept"))).toHaveLength(1);
    // Joined under the task the earlier process named, as the route framed them.
    expect(texts.filter((text) => text.includes("Result kept"))).toHaveLength(1);
    expect(texts.find((text) => text.includes("Result kept"))).toMatch(
      /^Worker results for originating task old-task\./,
    );
    expect(texts.join("\n")).toContain("Stall kept");

    // Started again: nothing is sent a second time.
    await relay.shutdown(true);
    first.mailbox.close();
    const later = new HostMailbox(
      env(),
      { all: () => [], run: (_project, run) => run() },
      {
        summaries: () => [],
        snapshots: () => [],
        mailTarget: async () => "gone",
        workerMail: () => undefined,
        attachMail: () => {},
      },
    );
    later.start();
    // A result an earlier process left is withdrawn by a person's Stop after the start.
    const left = postAutomatic(
      "worker.updates",
      "relay",
      { text: "Result stopped", key: relayKeys.worker("old-task-2", "old-run-2", 1) },
      later,
    );
    later.close();
    const count = replies.mock.calls.length;
    const second = create();
    relay = second.service;
    await connect(relay);
    await idle(relay);
    expect(second.mailbox.list("relay").find((row) => row.id === left.id)?.state).toBe("waiting");
    await relay.action({ type: "stop", id: relay.snapshot().run?.id as string });
    expect(second.mailbox.list("relay").find((row) => row.id === left.id)?.state).toBe("settled");
    expect(
      replies.mock.calls
        .slice(count)
        .filter(([, origin]) => typeof origin === "object" && origin.automatic),
    ).toEqual([]);
  });
});

describe("the mailbox and a project's chats across a restart and a refused delivery", () => {
  let root: string;
  const opened: HostMailbox[] = [];

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-mail-chain-")));
  });

  afterEach(async () => {
    for (const mailbox of opened.splice(0)) mailbox.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  /** The run of the Work Owner's chat, and of a chat without a campaign. */
  const OWNER = randomUUID();
  const RUN = randomUUID();
  /** A worker the Work Owner dispatched. */
  const WORKER = "w-9";

  /** A clock and timers the test moves on. */
  function clock() {
    let now = Date.parse("2026-12-19T00:00:00.000Z");
    const waiting = new Set<{ at: number; run: () => void }>();
    const timers: MailboxTimers = {
      set: (run, delayMs) => {
        const timer = { at: now + delayMs, run };
        waiting.add(timer);
        return timer;
      },
      clear: (timer) => waiting.delete(timer as { at: number; run: () => void }),
    };
    return {
      now: () => new Date(now),
      timers,
      /** Moves the clock to the next timer and runs it. False when none is set. */
      next(): boolean {
        const first = [...waiting].sort((a, b) => a.at - b.at)[0];
        if (!first) return false;
        waiting.delete(first);
        now = Math.max(now, first.at);
        first.run();
        return true;
      },
    };
  }

  /**
   * One start of Code60 with a project whose Work Owner and project chat take or refuse turns.
   * `turn` decides each batch: `end` delivers it, `refuse` does not start the turn, `hang` keeps
   * it in its turn until Code60 stops.
   */
  function open(turn: () => "end" | "refuse" | "hang", time = clock()) {
    const batches: { address: string; label: string; text: string }[] = [];
    const make = (id: string, title: string, campaign?: { id: string }) =>
      ({ run: { id }, campaign, title, chatGeneration: id }) as unknown as ChatSession;
    const owner = make(OWNER, "Mail routes", { id: randomUUID() });
    const chat = make(RUN, "Chat");
    const conversations = {
      sessions: [owner, chat],
      mailFree: () => true,
      worker: (runId: string) => (runId === WORKER ? { generation: OWNER } : undefined),
      sendMail: async (session: ChatSession, label: string, text: string) => {
        batches.push({ address: `chat:${session.run?.id}`, label, text });
        return true;
      },
      deliverMail: async (_session: ChatSession, send: () => Promise<boolean>) => {
        const outcome = turn();
        if (outcome === "refuse")
          return { accepted: false, ended: Promise.resolve({ failed: "The chat refused" }) };
        await send();
        return {
          accepted: true,
          ended:
            outcome === "end" ? Promise.resolve("ended" as const) : new Promise<never>(() => {}),
        };
      },
    };
    const project = { closed: false, state: { conversations } };
    const alerts: { title: string; detail: string }[] = [];
    const mailbox = new HostMailbox(
      env(),
      { all: () => [project as never], run: (_project, run) => run() },
      {
        summaries: () => [],
        snapshots: () => [],
        mailTarget: async () => "gone",
        workerMail: () => undefined,
        attachMail: () => {},
      },
      { now: time.now, timers: time.timers },
    );
    mailbox.attachAlerts({
      publish: (input) => alerts.push({ title: input.title, detail: input.detail ?? "" }),
      clear: () => {},
    });
    mailbox.attachReceivers({
      workerMessages: {
        mailState: () => "free",
        deliverMail: async () => ({
          accepted: false,
          ended: Promise.resolve({ failed: "The worker refused" }),
        }),
      } as never,
      workerMail: undefined,
    });
    mailbox.start();
    opened.push(mailbox);
    return { mailbox, batches, alerts, time };
  }

  const env = () => ({ XDG_STATE_HOME: join(root, "state") });

  /** One message of every route a project chat or Work Owner takes, by its real sender key. */
  function postEvery(mailbox: HostMailbox): MailRecord[] {
    const owner = `chat:${OWNER}` as const;
    const chat = `chat:${RUN}` as const;
    const post = (route: MailRouteId, to: typeof owner | typeof chat, key: string) =>
      postAutomatic(route, to, { text: `${route} to ${to}`, key }, mailbox);
    return [
      post("agent.message", owner, "agent-message:m-1:relay"),
      post("agent.reply", owner, "agent-reply:m-2:relay"),
      post("campaign.event", owner, "campaign:e-1"),
      post("worker.updates", owner, "worker:w-1:1:idle"),
      post("worker.stall", chat, "worker:w-2:3:stall-permission"),
      post("schedule.run", chat, `schedule:${"b".repeat(64)}`),
      post("review.feedback", chat, "feedback:f-1"),
      mailbox.post({
        from: "assistant:helper",
        to: chat,
        kind: "question",
        trust: "data",
        text: "A question to the chat",
        key: "question:q-1",
      }),
    ];
  }

  it("delivers waiting mail of every route once after a restart, the one in a turn as a repeat", async () => {
    let hang = true;
    const first = open(() => (hang ? "hang" : "end"));
    const rows = postEvery(first.mailbox);
    // Code60 stops while a batch is in its turn, the rest still waiting.
    await vi.waitFor(() => expect(first.batches.length).toBeGreaterThan(0), settled);
    first.mailbox.close();
    hang = false;

    const second = open(() => "end");
    const texts = rows.map((row) => row.text);
    await vi.waitFor(() => {
      const delivered = [...first.batches, ...second.batches].map((batch) => batch.text).join("\n");
      for (const text of texts) expect(delivered).toContain(text);
    }, settled);
    await vi.waitFor(
      () =>
        expect(
          [...second.mailbox.list(`chat:${OWNER}`), ...second.mailbox.list(`chat:${RUN}`)].every(
            (row) => row.state === "delivered",
          ),
        ).toBe(true),
      settled,
    );
    const after = second.batches.map((batch) => batch.text).join("\n");
    // After the restart each message goes once; only the one cut short is marked as a repeat.
    for (const text of texts) expect(after.split(text).length - 1, text).toBeLessThanOrEqual(1);
    const cut = first.batches.map((batch) => batch.text).join("\n");
    expect(texts.filter((text) => cut.includes(text) && after.includes(text))).toHaveLength(
      texts.filter((text) => cut.includes(text)).length,
    );
    expect(after).toContain("(repeat)");
    second.mailbox.close();

    // Started again: nothing is left to send, so nothing goes a second time.
    const third = open(() => "end");
    expect(third.mailbox.list(`chat:${OWNER}`, ["waiting", "in_turn"])).toEqual([]);
    expect(third.mailbox.list(`chat:${RUN}`, ["waiting", "in_turn"])).toEqual([]);
    expect(third.batches).toEqual([]);
  });

  it("sends a Work Owner's message past a result that waits out a failed try (REQ-3.2)", async () => {
    let refuse = true;
    const run = open(() => (refuse ? "refuse" : "end"));
    const result = postAutomatic(
      "worker.updates",
      `chat:${OWNER}`,
      { text: "- Worker w-8: idle", key: "worker:w-8:1:idle" },
      run.mailbox,
    );
    await vi.waitFor(
      () => expect(run.mailbox.list(`chat:${OWNER}`)[0]).toMatchObject({ tries: 1 }),
      settled,
    );
    refuse = false;
    // Posted while the result is in its backoff: it goes now, without waiting for the result.
    postAutomatic(
      "agent.message",
      `chat:${OWNER}`,
      { text: "Decide now", key: "agent-message:m-9:relay" },
      run.mailbox,
    );
    const sent = () => run.batches.map((batch) => batch.text).join("\n");
    await vi.waitFor(() => expect(sent()).toContain("Decide now"), settled);
    expect(sent()).not.toContain("w-8");
    expect(run.mailbox.list(`chat:${OWNER}`).find((row) => row.id === result.id)?.state).toBe(
      "waiting",
    );
  });

  it("tries a refused delivery again, then passes it to the worker's dispatcher, then the Inbox", async () => {
    const run = open(() => "refuse");
    const row = run.mailbox.post({
      from: "relay",
      to: `worker:${WORKER}`,
      kind: "request",
      trust: "data",
      text: "A request nobody takes",
    });
    const state = () => run.mailbox.list(`worker:${WORKER}`).find((entry) => entry.id === row.id);
    // Each try fails; the waits grow until the tries are spent and the Work Owner gets the notice.
    const pending = () => state()?.state === "waiting" || state()?.state === "in_turn";
    for (let step = 0; step < 50 && pending(); step++) {
      await vi.waitFor(() => expect(run.mailbox.list(`worker:${WORKER}`, ["in_turn"])).toEqual([]));
      if (!run.time.next()) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(state()).toMatchObject({
      state: "escalated",
      escalatedTo: `chat:${OWNER}`,
      tries: MAILBOX_LIMITS.tries,
    });
    const notice = () => run.mailbox.list(`chat:${OWNER}`)[0];
    expect(notice()).toMatchObject({ from: "code60", trust: "data", key: `escalated:${row.id}` });
    expect(notice()?.text).toContain("A request nobody takes");
    // The chat refuses it too: its tries run out and the person's Inbox gets one alert.
    for (let step = 0; step < 50 && run.alerts.length === 0; step++) {
      await vi.waitFor(() => expect(run.mailbox.list(`chat:${OWNER}`, ["in_turn"])).toEqual([]));
      if (!run.time.next()) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(notice()).toMatchObject({ state: "escalated", escalatedTo: "person" });
    expect(run.alerts).toHaveLength(1);
    expect(run.alerts[0]?.title).toMatch(/^Message not delivered: /);
    expect(run.alerts[0]?.detail).toContain("Last try: The receiver did not start the turn");
  });
});
