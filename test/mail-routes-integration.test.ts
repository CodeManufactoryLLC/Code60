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
import { agentMailKey } from "../src/application/mail/agent-mail.js";
import { postAutomatic } from "../src/application/mail/post.js";
import { relayKeys } from "../src/application/mail/relay-mail.js";
import type { MailboxTimers } from "../src/application/mailbox.js";
import { workflowQuestionKey } from "../src/application/mailbox-questions.js";
import type { MailRecord } from "../src/application/mailbox-store.js";
import { formatWorkerUpdate, type WorkerUpdate } from "../src/application/mcp-control.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import { RelayService } from "../src/application/relay-service.js";
import {
  DEFAULT_PROMPT_TEMPLATES,
  type IncidentBrief,
  MAILBOX_LIMITS,
  type MailAddress,
  type MailRouteId,
  renderAgentMessage,
  renderPrompt,
  renderSpecChatBuildQuestion,
} from "../src/bridge/index.js";
import { type PromptSender, promptSender } from "../src/contracts/index.js";
import { agentMessageSender, DEFAULT_CONFIG, defaultDeps } from "../src/core/index.js";
import { Run } from "../src/core/run.js";
import { formatRelayBrief } from "../src/debugger/index.js";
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
function golden(route: MailRouteId, kind: "chat" | "spec" | "relay"): Golden {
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
const question = {
  workflowId: "11111111-2222-4333-8444-555555555555",
  workflow: "Build spec",
  questionId: "q-1",
  task: "T1",
  question: "Which base branch?",
};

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
  /** Every turn a chat's mail was sent as: its text and `PromptSender`. */
  let sends: MockInstance<HostChats["sendTask"]>;

  beforeEach(async () => {
    directory = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-routes-")));
    project = join(directory, "project");
    await fs.mkdir(project);
    hangOn = undefined;
    agents = new FakeAgents((text) => (hangOn && text.includes(hangOn) ? "hang" : "end_turn"));
    const git = new FakeGit();
    git.repoInfo = async () => ({ topLevel: project, commonDir: join(project, ".git") });
    const processes = new FakeProcesses();
    processes.alive.add(process.pid);
    controller = new ApplicationHost(
      { ...defaultDeps(), agents, git, ownerPid: process.pid, processes },
      {
        HOME: join(directory, "home"),
        PATH: join(directory, "bin"),
        XDG_CONFIG_HOME: join(directory, "config"),
        XDG_STATE_HOME: join(directory, "state"),
      },
      { confirm: async () => true },
      {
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

  /** Starts a project chat, or a spec's Work Owner, as New chat does, and waits until it is idle. */
  async function start(specId?: string) {
    const before = new Set(sessions());
    await controller.chats.orchestrationChatAction({
      type: "new",
      projectId: identity().projectId,
      ...(specId ? { spec: { id: specId } } : {}),
    });
    await vi.waitFor(() => {
      const created = sessions().find((session) => !before.has(session));
      expect(created?.run?.status).toBe("idle");
    }, settled);
    const session = sessions().find((entry) => !before.has(entry)) as ChatSession;
    return { session, provider: providerOf(session) };
  }

  /** A new spec, for a Work Owner to own. */
  async function addSpec(name: string): Promise<string> {
    const saved = await controller.plugins.invoke("tasks", "save", {
      ...identity(),
      name,
      description: "",
      tags: [],
    });
    const task = saved.tasks.find((entry) => entry.name === name);
    if (!task?.specId) throw new Error(`No spec for ${name}`);
    return task.specId;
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

  /** Runs an operation in the project's scope, as the gateway's requests do. */
  function inProject<T>(operation: () => T): T {
    // biome-ignore lint/complexity/useLiteralKeys: Reach the project scope without a production accessor.
    const host = controller["projectHost"];
    const owner = host.find(project);
    if (!owner) throw new Error("The project is not open");
    return host.run(owner, operation);
  }

  it("delivers each project chat route with its golden text and sender (REQ-1.2 to REQ-1.6)", async () => {
    const { session, provider } = await start();
    const to = `chat:${session.run?.id}` as const;
    await busy(session, provider);
    const post = (route: MailRouteId, text: string, key: string) =>
      postAutomatic(route, to, { text, key }, controller.mailbox);
    // Posted while the chat is busy, so they pile up and the routes' order and grouping decide.
    post("schedule.run", golden("schedule.run", "chat").text, `schedule:${"a".repeat(64)}`);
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

  it("delivers an accepted plan through the mailbox with its golden sender (REQ-1.5)", async () => {
    const { session, provider } = await start();
    const store = await inProject(() => controller.planning.plans(session));
    const plan = await store.create(
      { requestId: "p", title: "Build", description: "", tasks: [{ text: "Do it" }] },
      project,
    );
    await controller.planning.planAction({
      type: "accept",
      chatId: session.run?.id as string,
      planId: plan.id,
      revision: plan.revision,
    });
    await endTurns(session, provider, 1);
    const expected = golden("plan.accepted", "chat");
    expect(turnsOf(session)[0]).toEqual({
      text: renderPrompt(
        "plan.accepted.project",
        DEFAULT_PROMPT_TEMPLATES["plan.accepted.project"],
        { planId: plan.id },
      ),
      sender: expected.sender,
    });
    await vi.waitFor(
      () =>
        expect(
          controller.mailbox.list(`chat:${session.run?.id}`).map((row) => [row.kind, row.state]),
        ).toEqual([["request", "delivered"]]),
      settled,
    );
  });

  it("keeps a Work Owner's order and labels while its mail piles up (REQ-1.4, REQ-2.3, REQ-3.2)", async () => {
    const specId = await addSpec("Mail routes");
    const { session, provider } = await start(specId);
    const to = `spec:${specId}` as const;
    await busy(session, provider);
    const note = golden("spec.factory-note", "spec");
    // Relay's code60_send, as `AgentMessages` posts it: from Relay's own address, as data.
    const message = {
      text: renderAgentMessage({
        id: "m-1",
        from: { type: "relay" },
        kind: "request",
        text: "Please rebase onto main.",
      }),
      sender: agentMessageSender({ type: "relay" }, "message"),
    };
    const decision = golden("spec.decision", "spec");
    // Posted in the reverse of the order they must go in.
    postAutomatic(
      "spec.factory-note",
      to,
      { text: note.text, key: "note:n-1" },
      controller.mailbox,
    );
    controller.mailbox.post({
      from: "relay",
      to,
      kind: "request",
      trust: "data",
      text: message.text,
      key: agentMailKey("message", "m-1"),
    });
    controller.mailbox.post({
      from: `workflow:${question.workflowId}`,
      to,
      kind: "question",
      trust: "data",
      text: renderSpecChatBuildQuestion("spec", question),
      key: workflowQuestionKey(question.questionId, to),
    });
    postAutomatic(
      "spec.decision",
      to,
      { text: decision.text, key: "decision:d-1" },
      controller.mailbox,
    );
    provider.endTurn("end_turn");
    await endTurns(session, provider, 4);
    const turns = turnsOf(session);
    // One item a turn: the decision, the workflow's question, then the note and Relay's message.
    expect(turns[0]).toEqual({ text: decision.text, sender: decision.sender });
    expect(turns[1]?.text).toContain(question.question);
    expect(turns[1]?.text).toMatch(/^Mail from Workflow\n\n--- Mail \(1\) ---/);
    expect(turns[2]).toEqual({ text: note.text, sender: note.sender });
    expect(turns[3]).toEqual({ text: message.text, sender: message.sender });
    // Each Work Owner turn is the Factory line's (or Relay's), as before the mailbox.
    expect(turns[0]?.sender.from).toEqual({ kind: "system", role: "line" });
    expect(turns[3]?.sender.from).toEqual({ kind: "agent", role: "relay" });
    await vi.waitFor(
      () => expect(mail(to).every((row) => row.state === "delivered")).toBe(true),
      settled,
    );
  });

  it("drops a stale gate request and a stale plan before they take a turn (REQ-3.3)", async () => {
    const specId = await addSpec("Stale mail");
    const owner = await start(specId);
    const chat = await start();
    // Both are busy, so the mail waits for their next free turn.
    await busy(owner.session, owner.provider);
    await busy(chat.session, chat.provider);
    // Saved for a spec revision that is not the spec's now, so its re-check says it is stale.
    const gate = postAutomatic(
      "spec.gate-request",
      `spec:${specId}`,
      { text: golden("spec.gate-request", "spec").text, key: `gate:${specId}:design:999` },
      controller.mailbox,
    );
    // An acceptance for a plan the chat no longer has queued.
    const plan = postAutomatic(
      "plan.accepted",
      `chat:${chat.session.run?.id}`,
      { text: "Code60: the user accepted plan gone.", key: `plan:${randomUUID()}` },
      controller.mailbox,
    );
    const state = (row: MailRecord) =>
      controller.mailbox.list(row.to).find((entry) => entry.id === row.id)?.state;
    // The plans pass finds no queued plan in the chat's plans for the acceptance: withdrawn.
    await inProject(() => controller.planning.plans(chat.session));
    inProject(() => controller.planning.schedulePlans());
    await vi.waitFor(() => expect(state(plan)).toBe("settled"), settled);
    expect(state(gate)).toBe("waiting");
    // The gate's saved re-check is asked just before the Work Owner's next free turn.
    owner.provider.endTurn("end_turn");
    chat.provider.endTurn("end_turn");
    await vi.waitFor(() => expect(state(gate)).toBe("settled"), settled);
    await vi.waitFor(() => {
      expect(owner.session.run?.status).toBe("idle");
      expect(chat.session.run?.status).toBe("idle");
    }, settled);
    expect(turnsOf(owner.session)).toEqual([]);
    expect(turnsOf(chat.session)).toEqual([]);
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

  it("drops a stale brief, plan and feedback by their re-checks (REQ-3.3)", async () => {
    let open = false;
    const made = create(() => open);
    relay = made.service;
    await connect(relay);
    await relay.action({ type: "send", id: relay.snapshot().run?.id as string, text: "Go" });
    await idle(relay);
    const mailbox = made.mailbox;
    // A plan Relay has no longer pending, and feedback for a batch that no longer waits.
    const plan = postAutomatic(
      "plan.accepted",
      "relay",
      { text: "Human accepted plan gone.", key: relayKeys.plan("gone", 1, randomUUID()) },
      mailbox,
    );
    const feedback = postAutomatic(
      "review.feedback",
      "relay",
      { text: "Human feedback.", key: relayKeys.feedback("review", "batch", randomUUID()) },
      mailbox,
    );
    // The Debugger's case closed before Relay came to the brief.
    expect(await relay.systemBrief("Incident brief stale", ["case-1"])).toBe(true);
    const states = () => mailbox.list("relay").map((row) => row.state);
    await vi.waitFor(() => expect(states()).toEqual(["settled", "settled", "settled"]), settled);
    expect(made.counted).not.toHaveBeenCalled();
    expect(turns()).toEqual([]);
    expect(mailbox.list("relay").map((row) => row.id)).toEqual(
      expect.arrayContaining([plan.id, feedback.id]),
    );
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

  const SPEC = randomUUID();
  const RUN = randomUUID();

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
  function open(
    turn: () => "end" | "refuse" | "hang",
    relayTarget: "unreachable" | "gone" = "gone",
    time = clock(),
  ) {
    const batches: { address: string; label: string; text: string }[] = [];
    const make = (spec: boolean) =>
      ({
        run: { id: spec ? randomUUID() : RUN },
        spec: spec ? { id: SPEC } : undefined,
        title: spec ? "Mail routes" : "Chat",
      }) as unknown as ChatSession;
    const owner = make(true);
    const chat = make(false);
    const conversations = {
      sessions: [owner, chat],
      mailFree: () => true,
      worker: () => undefined,
      specChats: () => ({
        open: async () => owner,
        mail: async (session: ChatSession, label: string, text: string) => {
          batches.push({
            address: session === owner ? `spec:${SPEC}` : `chat:${RUN}`,
            label,
            text,
          });
          return true;
        },
      }),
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
        mailTarget: async () =>
          relayTarget === "gone" ? "gone" : { unreachable: "Relay is not connected" },
        workerMail: () => undefined,
        attachMail: () => {},
      },
      { now: time.now, timers: time.timers },
    );
    mailbox.attachAlerts({
      publish: (input) => alerts.push({ title: input.title, detail: input.detail ?? "" }),
      clear: () => {},
    });
    mailbox.attachReceivers({ workerMessages: undefined as never, workerMail: undefined });
    mailbox.start();
    opened.push(mailbox);
    return { mailbox, batches, alerts, time };
  }

  const env = () => ({ XDG_STATE_HOME: join(root, "state") });

  /** One message of every route a project chat or Work Owner takes, by its real sender key. */
  function postEvery(mailbox: HostMailbox): MailRecord[] {
    const spec = `spec:${SPEC}` as const;
    const chat = `chat:${RUN}` as const;
    const post = (route: MailRouteId, to: typeof spec | typeof chat, key: string) =>
      postAutomatic(route, to, { text: `${route} to ${to}`, key }, mailbox);
    return [
      post("spec.decision", spec, "decision:d-1"),
      post("spec.gate-request", spec, `gate:${SPEC}:design:1`),
      post("spec.factory-note", spec, "note:n-1"),
      post("worker.updates", spec, "worker:w-1:1:idle"),
      post("worker.stall", chat, "worker:w-2:3:stall-permission"),
      post("schedule.run", chat, `schedule:${"b".repeat(64)}`),
      post("plan.accepted", chat, "plan:p-1"),
      post("review.feedback", chat, "feedback:f-1"),
      mailbox.post({
        from: `workflow:${question.workflowId}`,
        to: chat,
        kind: "question",
        trust: "data",
        text: "spec.build-question to the chat",
        key: workflowQuestionKey(question.questionId, chat),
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
          [...second.mailbox.list(`spec:${SPEC}`), ...second.mailbox.list(`chat:${RUN}`)].every(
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
    expect(third.mailbox.list(`spec:${SPEC}`, ["waiting", "in_turn"])).toEqual([]);
    expect(third.mailbox.list(`chat:${RUN}`, ["waiting", "in_turn"])).toEqual([]);
    expect(third.batches).toEqual([]);
  });

  it("sends a Work Owner's decision past a result that waits out a failed try (REQ-3.2)", async () => {
    let refuse = true;
    const run = open(() => (refuse ? "refuse" : "end"));
    const result = postAutomatic(
      "worker.updates",
      `spec:${SPEC}`,
      { text: "- Worker w-8: idle", key: "worker:w-8:1:idle" },
      run.mailbox,
    );
    await vi.waitFor(
      () => expect(run.mailbox.list(`spec:${SPEC}`)[0]).toMatchObject({ tries: 1 }),
      settled,
    );
    refuse = false;
    // Posted while the result is in its backoff: it goes now, without waiting for the result.
    postAutomatic(
      "spec.decision",
      `spec:${SPEC}`,
      { text: "Decide now", key: "decision:d-9" },
      run.mailbox,
    );
    const sent = () => run.batches.map((batch) => batch.text).join("\n");
    await vi.waitFor(() => expect(sent()).toContain("Decide now"), settled);
    expect(sent()).not.toContain("w-8");
    expect(run.mailbox.list(`spec:${SPEC}`).find((row) => row.id === result.id)?.state).toBe(
      "waiting",
    );
  });

  it("tries a refused delivery again, then passes it to the owner's owner, then the Inbox", async () => {
    const run = open(() => "refuse", "unreachable");
    const row = postAutomatic(
      "worker.updates",
      `spec:${SPEC}`,
      { text: "A result nobody takes", key: "worker:w-9:1:idle" },
      run.mailbox,
    );
    const state = () => run.mailbox.list(`spec:${SPEC}`).find((entry) => entry.id === row.id);
    // Each try fails; the waits grow until the tries are spent and Relay is given the notice.
    for (let step = 0; step < 50 && state()?.state === "waiting"; step++) {
      await vi.waitFor(() => expect(run.mailbox.list(`spec:${SPEC}`, ["in_turn"])).toEqual([]));
      if (!run.time.next()) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(state()).toMatchObject({
      state: "escalated",
      escalatedTo: "relay",
      tries: MAILBOX_LIMITS.tries,
    });
    const notice = run.mailbox.list("relay")[0];
    expect(notice).toMatchObject({ from: "code60", trust: "data", key: `escalated:${row.id}` });
    expect(notice?.text).toContain("A result nobody takes");
    // Relay cannot be reached either: its tries run out and the person's Inbox gets one alert.
    for (let step = 0; step < 50 && run.alerts.length === 0; step++) {
      if (!run.time.next()) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(run.mailbox.list("relay")[0]).toMatchObject({
      state: "escalated",
      escalatedTo: "person",
    });
    expect(run.alerts).toEqual([
      expect.objectContaining({ title: "Message not delivered: Mail routes" }),
    ]);
    expect(run.alerts[0]?.detail).toContain("Last try: Relay is not connected");
  });
});
