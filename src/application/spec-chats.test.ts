import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseMailAddress, renderAgentMessage } from "../bridge/index.js";
import type { Orchestrator, RunEvent, RunView, WorkflowChatDecision } from "../core/index.js";
import { privateDirectory } from "../platform/index.js";
import {
  type ChatMail,
  type ChatSession,
  ConversationCoordinator,
} from "./conversation-coordinator.js";
import { automaticSender } from "./host-messages.js";
import { agentMailKey, postAutomatic, type SpecGateCheck } from "./mail/post.js";
import { Mailbox } from "./mailbox.js";
import { ChatMailReceivers } from "./mailbox-chat-receiver.js";
import { openMailboxStore } from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";
import { SpecChats } from "./spec-chats.js";

const SPEC = "01900000-0000-4000-8000-0000000000a1";
const OTHER = "01900000-0000-4000-8000-0000000000a2";

/** Posts Relay's message to a Work Owner as `AgentMessages` does (`agent.message`). */
const relayAsks =
  (specId: string, text: string, id: string = randomUUID()) =>
  (mail: Pick<ChatMail, "post">) =>
    postAutomatic(
      "agent.message",
      `spec:${specId}`,
      {
        text: renderAgentMessage({ id, from: { type: "relay" }, kind: "request", text }),
        key: agentMailKey("agent.message", id, { type: "relay" }),
      },
      mail,
    );

type Listener = (event: RunEvent) => void;

let root: string;
let cleanups: (() => void)[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-spec-chats-"));
  await privateDirectory(root);
  cleanups = [];
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  await rm(root, { recursive: true, force: true });
});

/**
 * A project's Work Owners on a real conversation coordinator and a real mailbox (KB-ARCH-009),
 * whose chats are fakes that start a turn when the mailbox sends them a batch and end it when the
 * test says so. `gates` answers each gate request's saved re-check.
 */
function harness() {
  const sent: { session: ChatSession; text: string; delivered: string }[] = [];
  const runs = new Map<ChatSession, { run: RunView; listeners: Set<Listener> }>();
  const gates: { wanted: (check: SpecGateCheck) => boolean } = { wanted: () => true };
  const project = { closed: false, state: { conversations: undefined as never } } as {
    closed: boolean;
    state: { conversations: ConversationCoordinator };
  };
  const live = (session: ChatSession, specId: string) => {
    const state = {
      run: { id: `chat-${specId}`, status: "idle", turns: 2, stopping: false } as RunView,
      listeners: new Set<Listener>(),
    };
    runs.set(session, state);
    session.spec = { id: specId };
    session.chat = {
      runs: () => [state.run],
      onEvent: (listener: Listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
    } as unknown as Orchestrator;
    return session;
  };
  const receivers: ChatMailReceivers<typeof project> = new ChatMailReceivers({
    projects: () => [project],
    run: (_project, operation) => operation(),
    list: (address, states) => mailbox.list(address, states),
    post: (post) => mailbox.post(post),
    settle: (target) => mailbox.settle(target),
    kick: (address) => mailbox.kick(address),
    closed: (address) => mailbox.closed(address),
    label: (sender) => (sender === "code60" ? "Code60" : sender),
  });
  let specChats: SpecChats | undefined;
  const coordinator = new ConversationCoordinator({
    directory: () => "/project",
    view: () => undefined,
    closing: () => false,
    changed: () => {},
    formatUpdates: JSON.stringify,
    deliver: () => Promise.resolve(true),
    mail: () => receivers,
    specChats: () => specChats as SpecChats,
    gateCurrent: (check) => gates.wanted(check),
  });
  project.state.conversations = coordinator;
  cleanups.push(() => coordinator.stop());
  const resumed: ChatSession[] = [];
  const saved = vi.fn(async () => {});
  const created: string[] = [];
  specChats = new SpecChats({
    conversations: () => coordinator,
    create: async (specId) => {
      created.push(specId);
      return live(coordinator.create(), specId);
    },
    resume: async (session, text, delivered) => {
      if (!session.chat || session.restored) {
        resumed.push(session);
        session.restored = false;
        live(session, session.spec?.id ?? "");
      }
      sent.push({ session, text, delivered });
      const state = runs.get(session);
      if (state) {
        state.run.status = "running";
        state.run.turns += 1;
      }
      return true;
    },
    save: saved,
    changed: () => {},
  });
  const store = openMailboxStore(join(root, `${randomUUID()}.sqlite`), { exists: () => true });
  const mailbox = new Mailbox(
    store,
    {
      receiver: async (address) => {
        const parsed = parseMailAddress(address);
        if (parsed.kind !== "chat" && parsed.kind !== "spec") return "unwired";
        return receivers.receiver(address, parsed);
      },
      spent: async () => "default",
      next: () => null,
      alert: () => {},
      clearAlert: () => {},
      changed: () => {},
      label: (address) => address,
      target: () => undefined,
    },
    // Held messages are woken by the test, never by a clock.
    { timers: { set: () => undefined, clear: () => {} } },
  );
  cleanups.push(() => mailbox.close());
  const chat = live(coordinator.current, SPEC);
  const running = (session = chat) => {
    const state = runs.get(session);
    if (state) state.run.status = "running";
    return state?.run;
  };
  /** Ends the chat's turn, which delivers what waits and settles unanswered decisions. */
  const endTurn = (session = chat) => {
    const state = runs.get(session);
    if (!state) throw new Error("The chat has no session");
    state.run.status = "idle";
    for (const listener of [...state.listeners])
      listener({ type: "turnEnd", turn: state.run.turns, stopReason: "end_turn" } as RunEvent);
    coordinator.scheduleUpdates();
  };
  /** The Work Owner's mail in one state, by sender key or text. */
  const mail = (states: Parameters<Mailbox["list"]>[1], specId = SPEC) =>
    mailbox.list(`spec:${specId}`, states);
  return {
    coordinator,
    specChats,
    chat,
    sent,
    runs,
    running,
    endTurn,
    resumed,
    saved,
    created,
    live,
    mailbox,
    mail,
    gates,
  };
}

const decision = (
  point: WorkflowChatDecision["point"],
  options: Partial<WorkflowChatDecision> = {},
): WorkflowChatDecision => ({
  runId: "run-1",
  point,
  data: JSON.stringify({ point, checkout: "/runs/integration" }),
  check: (reply) =>
    (reply as { kind?: string } | undefined)?.kind === "answer" ||
    (reply as { kind?: string } | undefined)?.kind === "escalate"
      ? undefined
      : "The reply does not fit question",
  timeoutMs: 60_000,
  signal: new AbortController().signal,
  ...options,
});

/** The decision id a decision message names. */
const idOf = (text: string) => /decision ([0-9a-f-]{36})/.exec(text)?.[1] ?? "";

/** Waits until the mailbox is done with what it can send now. */
const settle = async (h: ReturnType<typeof harness>) => {
  await new Promise((resolve) => setImmediate(resolve));
  await h.mailbox.settled();
};

describe.skipIf(!sqliteAvailable())("Work Owners", () => {
  it("posts a build's decision to the spec's mailbox and returns the reply the point accepts", async () => {
    const h = harness();
    const answer = h.specChats.decide(SPEC, decision("question"), "workflow-1");
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    const [message] = h.sent;
    expect(message?.delivered).toContain("--- Build decision ---");
    expect(message?.delivered).toContain("/runs/integration");
    expect(h.mail(["in_turn"])).toMatchObject([{ from: "code60", kind: "request", trust: "act" }]);
    const id = idOf(message?.delivered ?? "");
    // A reply the point does not take is refused with what to fix, and the decision still waits.
    expect(() => h.specChats.answer(h.chat, { decision: id, reply: { kind: "approve" } })).toThrow(
      "The reply does not fit question",
    );
    expect(h.chat.specDecisions.has(id)).toBe(true);
    expect(h.specChats.answer(h.chat, { decision: id, reply: { kind: "escalate" } })).toMatchObject(
      { accepted: true },
    );
    await expect(answer).resolves.toEqual({ kind: "escalate" });
    expect(h.chat.specDecisions.size).toBe(0);
    // The same decision cannot be answered twice.
    expect(() => h.specChats.answer(h.chat, { decision: id, reply: { kind: "escalate" } })).toThrow(
      "No decision of this chat's build waits",
    );
  });

  it("applies the point's default once the turn that carried the decision ends unanswered", async () => {
    const h = harness();
    const answer = h.specChats.decide(SPEC, decision("question"), "workflow-1");
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    h.endTurn();
    await expect(answer).resolves.toBeUndefined();
    expect(h.chat.specDecisions.size).toBe(0);
  });

  it("keeps a blocking question reachable when the approved task exceeds the mailbox limit", async () => {
    const h = harness();
    const data = JSON.stringify({
      question: "Allow a late merge?",
      specRevision: 6,
      questionId: "q",
      task: { name: "Verify", instructions: "Long task".repeat(10000) },
    });
    const answer = h.specChats.decide(
      SPEC,
      decision("question", { timeoutMs: 0, data }),
      "workflow-1",
    );
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    const text = h.sent[0]?.delivered ?? "";
    expect(text).toContain("Allow a late merge?");
    expect(text).toContain('"contextTruncated":true');
    expect(text).toContain('"specRevision":6');
    const reply = { kind: "answer", answer: "No" };
    h.specChats.answer(h.chat, { decision: idOf(text), reply });
    await expect(answer).resolves.toEqual(reply);
  });

  it("drops optional context before review but never truncates the findings for an override", async () => {
    const h = harness();
    const data = (issue: string) =>
      JSON.stringify({
        candidate: { revision: "abc", summary: "x".repeat(50000) },
        findings: [{ severity: "critical", issue, reason: "Data loss" }],
      });
    const request = (issue: string) =>
      h.specChats.decide(
        SPEC,
        decision("verification", { data: data(issue), timeoutMs: 0, check: () => undefined }),
        "workflow-1",
      );
    const answer = request("Missing orders");
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    const text = h.sent[0]?.delivered ?? "";
    expect(text).toContain('"revision":"abc"');
    expect(text).toContain("Missing orders");
    expect(text).toContain('"contextTruncated":true');
    const reply = { kind: "verification", decision: "repair", reason: "Export all orders" };
    h.specChats.answer(h.chat, { decision: idOf(text), reply });
    await expect(answer).resolves.toEqual(reply);
    await expect(request("x".repeat(50000))).resolves.toBeUndefined();
    expect(h.sent).toHaveLength(1);
    expect(h.chat.specDecisions.size).toBe(0);
  });

  it("keeps a shared-budget question open until the build stops it", async () => {
    const h = harness();
    const controller = new AbortController();
    const answer = h.specChats.decide(
      SPEC,
      decision("question", { timeoutMs: 0, signal: controller.signal }),
      "workflow-1",
    );
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.chat.specDecisions.size).toBe(1);
    controller.abort();
    await expect(answer).resolves.toBeUndefined();
    expect(h.chat.specDecisions.size).toBe(0);
  });

  it("sends a decision first, in a turn of its own, when the Work Owner is free", async () => {
    const h = harness();
    const answer = h.specChats.decide(SPEC, decision("question"), "workflow-1");
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    // A Factory note that comes during the decision's turn waits for the next one.
    await h.specChats.moved(SPEC, "factory-review", "In review", "Pull request #4 opened.");
    expect(h.mail(["waiting"])).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.delivered).toContain("--- Build decision ---");
    expect(h.sent[0]?.delivered).not.toContain("In review");
    h.specChats.answer(h.chat, {
      decision: idOf(h.sent[0]?.delivered ?? ""),
      reply: { kind: "answer", answer: "Blue, as the design says." },
    });
    await expect(answer).resolves.toEqual({ kind: "answer", answer: "Blue, as the design says." });
    h.endTurn();
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[1]?.delivered).toContain("The Factory moved your spec to In review.");
    expect(h.sent[1]?.delivered).toContain("Pull request #4 opened.");
  });

  it("waits for a running turn, then sends the decision before a note that came first (REQ-3.2)", async () => {
    const h = harness();
    const run = h.running();
    await h.specChats.moved(SPEC, "factory-review", "In review", "Pull request #4 opened.");
    const answer = h.specChats.decide(SPEC, decision("question"), "workflow-1");
    await vi.waitFor(() => expect(h.mail(["waiting"])).toHaveLength(2));
    await settle(h);
    // Nothing was sent into, or stopped, the running turn.
    expect(h.sent).toEqual([]);
    expect(run).toMatchObject({ status: "running", turns: 2, stopping: false });
    h.endTurn();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    // The Work Owner's routes rank its mail even though it piled up while the chat was busy:
    // the decision goes first, alone, and the note that was posted before it follows.
    const first = h.sent[0]?.delivered ?? "";
    expect(first).toMatch(/^--- Mail \(1\) ---/);
    expect(first).toContain("--- Build decision ---");
    expect(first).not.toContain("In review");
    h.endTurn();
    // The turn ended without an answer: the default applies before the note's turn.
    await expect(answer).resolves.toBeUndefined();
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[1]?.delivered).toContain("In review");
  });

  it("withdraws a decision when its workflow stops or its time runs out", async () => {
    const h = harness();
    h.running();
    const stop = new AbortController();
    const stopped = h.specChats.decide(
      SPEC,
      decision("question", { signal: stop.signal }),
      "workflow-1",
    );
    await vi.waitFor(() => expect(h.mail(["waiting"])).toHaveLength(1));
    stop.abort();
    await expect(stopped).resolves.toBeUndefined();
    // Nothing is left to send for it.
    expect(h.mail(["waiting"])).toEqual([]);
    const late = h.specChats.decide(SPEC, decision("question", { timeoutMs: 5 }), "workflow-1");
    await expect(late).resolves.toBeUndefined();
    expect(h.mail(["waiting"])).toEqual([]);
    expect(h.mail(["settled"])).toHaveLength(2);
    expect(h.chat.specDecisions.size).toBe(0);
    h.endTurn();
    await settle(h);
    expect(h.sent).toEqual([]);
  });

  it("starts a chat for a spec that has none, and keeps to that one", async () => {
    const h = harness();
    const answer = h.specChats.decide(OTHER, decision("question"), "workflow-2");
    await vi.waitFor(() => expect(h.created).toEqual([OTHER]));
    const other = h.specChats.find(OTHER);
    expect(other).toBeDefined();
    expect(other).not.toBe(h.chat);
    await vi.waitFor(() => expect(h.sent.map(({ session }) => session)).toEqual([other]));
    if (other) h.endTurn(other);
    await expect(answer).resolves.toBeUndefined();
    // A spec has one chat: later decisions go to the same one.
    expect(h.specChats.find(OTHER)).toBe(other);
  });

  it("keeps the conversation available after Done and reopens a manually closed chat for attention", async () => {
    const h = harness();
    await h.specChats.moved(SPEC, "done", "Done", "Merged.");
    expect(h.chat.archived).toBeFalsy();
    expect(await h.specChats.open(SPEC)).toBe(h.chat);
    expect(h.created).toEqual([]);
    h.chat.archived = true;
    // A closed chat hears of nothing but Needs attention.
    await h.specChats.moved(SPEC, "factory-deploying", "Deploying", "");
    expect(h.mail(["waiting", "in_turn"])).toEqual([]);
    await h.specChats.moved(SPEC, "factory-attention", "Needs attention", "Checks failed.");
    expect(h.chat.archived).toBe(false);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]?.delivered).toContain("Needs attention");
    expect(h.sent[0]?.delivered).toContain("Checks failed.");
    // A spec without a chat gets none from a move.
    await h.specChats.moved(OTHER, "factory-review", "In review", "");
    expect(h.created).toEqual([]);
  });

  it("takes up a saved chat with no live session for its build's decision", async () => {
    const h = harness();
    h.chat.restored = true;
    h.chat.updatesPaused = true;
    const answer = h.specChats.decide(SPEC, decision("question"), "workflow-1");
    await vi.waitFor(() => expect(h.resumed).toEqual([h.chat]));
    expect(h.chat.updatesPaused).toBe(false);
    h.specChats.answer(h.chat, {
      decision: idOf(h.sent[0]?.delivered ?? ""),
      reply: { kind: "escalate" },
    });
    await expect(answer).resolves.toEqual({ kind: "escalate" });
  });

  it("says whether the chat that owns a workflow can take its question", async () => {
    const h = harness();
    // A spec's build goes to its spec's Work Owner.
    await expect(h.specChats.takesQuestion({ specId: SPEC })).resolves.toBe(true);
    // A workflow a project chat started goes to that chat, found by its run id.
    const plain = h.live(h.coordinator.create(), OTHER);
    plain.spec = undefined;
    await expect(h.specChats.takesQuestion({ chatId: `chat-${OTHER}` })).resolves.toBe(true);
    // A chat that no longer exists cannot, and no chat is started for it.
    await expect(h.specChats.takesQuestion({ chatId: "gone" })).resolves.toBe(false);
    expect(h.created).toEqual([]);
    // Nothing is posted here: the question goes through `mailbox-questions.ts`.
    expect(h.mail(["waiting", "in_turn"])).toEqual([]);
    expect(h.sent).toHaveLength(0);
  });

  it("reports a Work Owner a person's Stop holds as unreachable, and posts nothing (REQ-4.4)", async () => {
    const h = harness();
    h.chat.updatesPaused = true;
    await expect(h.specChats.takesQuestion({ specId: SPEC })).resolves.toBe(false);
    await expect(
      h.specChats.moved(SPEC, "factory-attention", "Needs attention", "Push failed.", () => true),
    ).resolves.toBe("unreachable");
    expect(h.mail(["waiting", "in_turn"])).toEqual([]);
    // Once it is let go again, the Needs attention note reaches its mailbox as a Factory note.
    h.chat.updatesPaused = false;
    await expect(
      h.specChats.moved(SPEC, "factory-attention", "Needs attention", "Push failed.", () => true),
    ).resolves.toBe("reachable");
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]?.delivered).toContain("Push failed.");
    // An offer no longer wanted is busy, and posts nothing.
    await expect(
      h.specChats.moved(SPEC, "factory-attention", "Needs attention", "Again.", () => false),
    ).resolves.toBe("busy");
    expect(h.mail(["waiting"])).toEqual([]);
    // A spec with no Work Owner cannot be reached either.
    await expect(
      h.specChats.moved(OTHER, "factory-attention", "Needs attention", "", () => true),
    ).resolves.toBe("unreachable");
  });

  it("withdraws a Needs attention note the router no longer wants before its turn", async () => {
    const h = harness();
    const run = h.running();
    let wanted = true;
    const stopId = `spec:${SPEC}:attention:123`;
    await expect(
      h.specChats.moved(
        SPEC,
        "factory-attention",
        "Needs attention",
        "Push failed.",
        () => wanted,
        stopId,
      ),
    ).resolves.toBe("reachable");
    expect(h.mail(["waiting"])[0]?.key).toBe(`note:${stopId}`);
    await h.specChats.moved(SPEC, "factory-review", "In review", "Back in review.");
    expect(h.mail(["waiting"])).toHaveLength(2);
    // The stop was settled while the turn ran: only the later note is sent.
    wanted = false;
    h.endTurn();
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]?.delivered).toMatch(/^--- Mail \(1\) ---/);
    expect(h.sent[0]?.delivered).toContain("Back in review.");
    expect(h.mail(["settled"]).map((row) => row.text)).toEqual([
      expect.stringContaining("Push failed."),
    ]);
    expect(run?.turns).toBe(3);
  });

  it("withdraws the Work Owner's waiting items at Done, and retains the chat", async () => {
    const h = harness();
    h.running();
    await h.specChats.moved(SPEC, "factory-deploying", "Deploying", "Merged.");
    await h.specChats.agentMessage(h.chat, relayAsks(SPEC, "Check the deploy."));
    await h.specChats.gateRequest(SPEC, "Write the plan.", {
      specId: SPEC,
      stage: "plan",
      revision: 2,
    });
    expect(h.mail(["waiting"])).toHaveLength(3);
    await h.specChats.moved(SPEC, "done", "Done", "Shipped.");
    expect(h.chat.archived).toBeFalsy();
    expect(h.mail(["waiting"])).toEqual([]);
    expect(h.mail(["settled"])).toHaveLength(3);
    await settle(h);
    expect(h.chat.archived).toBeFalsy();
  });

  it("posts a message from Relay on and lists the project's Work Owners", async () => {
    const h = harness();
    h.chat.title = "Export command";
    const delivered = await h.specChats.agentMessage(
      h.chat,
      relayAsks(SPEC, "Write the Design step."),
    );
    expect(delivered).toBe("now");
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]?.delivered).toContain("--- Message from relay ---");
    expect(h.sent[0]?.delivered).toContain("Write the Design step.");
    const listed = h.specChats.list();
    expect(listed.chats).toEqual([
      { specId: SPEC, title: "Export command", chatId: `chat-${SPEC}`, status: "working" },
    ]);
    expect(listed.more).toBe(0);
    // While mail waits, a further message is queued behind it.
    const queued = await h.specChats.agentMessage(h.chat, relayAsks(SPEC, "And the Plan step."));
    expect(queued).toBe("queued");
  });
});

describe.skipIf(!sqliteAvailable())("Factory line gate requests to a Work Owner", () => {
  const REQUEST = "--- Factory line ---\nWrite the Design step of the spec, then stop.";
  const check = (specId = SPEC, revision = 3): SpecGateCheck => ({
    specId,
    stage: "design",
    revision,
  });

  it("starts a Work Owner for a spec that has none and sends the request as the line's", async () => {
    const h = harness();
    await expect(h.specChats.gateRequest(OTHER, REQUEST, check(OTHER))).resolves.toBe(true);
    expect(h.created).toEqual([OTHER]);
    const other = h.specChats.find(OTHER);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]?.session).toBe(other);
    expect(h.sent[0]?.delivered).toContain("> Write the Design step of the spec, then stop.");
    // Saved with its re-check as data, in the sender key.
    expect(h.mail(["in_turn"], OTHER)).toMatchObject([
      { from: "code60", kind: "request", key: `gate:${OTHER}:design:3` },
    ]);
    // Shown as automatic activity from the Factory line, never as a person's message.
    const sender = automaticSender("spec.gate-request", undefined, undefined);
    expect(sender).toMatchObject({ automatic: true, from: { kind: "system", role: "line" } });
    expect(sender.part?.promptId).toBe("spec.gate-request");
  });

  it("reopens a closed Work Owner rather than starting another", async () => {
    const h = harness();
    h.chat.archived = true;
    await expect(h.specChats.gateRequest(SPEC, REQUEST, check())).resolves.toBe(true);
    expect(h.chat.archived).toBe(false);
    expect(h.saved).toHaveBeenCalledWith(h.chat);
    expect(h.created).toEqual([]);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]?.session).toBe(h.chat);
  });

  it("takes a turn of its own when the Work Owner is free, and never touches a running turn", async () => {
    const h = harness();
    await h.specChats.gateRequest(SPEC, REQUEST, check());
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    // Mail that comes during the request's turn is not added to it.
    await h.specChats.moved(SPEC, "factory-review", "In review", "Pull request #4 opened.");
    expect(h.mail(["waiting"])).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.delivered).toMatch(/^--- Mail \(1\) ---/);
    expect(h.runs.get(h.chat)?.run).toMatchObject({ status: "running", turns: 3, stopping: false });
    h.endTurn();
    await vi.waitFor(() => expect(h.sent).toHaveLength(2));
    expect(h.sent[1]?.delivered).toContain("In review");
    expect(h.sent[1]?.delivered).not.toContain("Write the Design step");
  });

  it("withdraws a request no longer wanted, or whose check throws, without a turn", async () => {
    const h = harness();
    const run = h.running();
    await h.specChats.gateRequest(SPEC, REQUEST, check(SPEC, 3));
    await h.specChats.gateRequest(SPEC, `${REQUEST} (2)`, check(SPEC, 4));
    await h.specChats.moved(SPEC, "factory-review", "In review", "");
    expect(h.mail(["waiting"])).toHaveLength(3);
    // The step was written, or the database went, while the turn ran.
    h.gates.wanted = ({ revision }) => {
      if (revision === 4) throw new Error("the database is gone");
      return false;
    };
    h.endTurn();
    // Both requests go without a turn; the note behind them is sent.
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]?.delivered).toMatch(/^--- Mail \(1\) ---/);
    expect(h.sent[0]?.delivered).toContain("In review");
    expect(h.mail(["settled"])).toHaveLength(2);
    expect(run?.turns).toBe(3);
  });

  it("asks no one when the request is already not wanted", async () => {
    const h = harness();
    h.gates.wanted = () => false;
    await expect(h.specChats.gateRequest(OTHER, REQUEST, check(OTHER))).resolves.toBe(false);
    expect(h.created).toEqual([]);
    expect(h.mail(["waiting"], OTHER)).toEqual([]);
    // A request names its own spec.
    await expect(h.specChats.gateRequest(SPEC, REQUEST, check(OTHER))).rejects.toThrow(
      "another spec",
    );
  });

  it("takes up a saved Work Owner for a wanted request, and not for a stale one", async () => {
    const h = harness();
    h.chat.restored = true;
    await expect(h.specChats.gateRequest(SPEC, REQUEST, check(SPEC, 3))).resolves.toBe(true);
    await vi.waitFor(() => expect(h.resumed).toEqual([h.chat]));
    h.endTurn();
    // The step is written while a closed, saved Work Owner is being reopened: nothing is sent.
    h.chat.restored = true;
    h.chat.archived = true;
    h.saved.mockImplementationOnce(async () => {
      h.gates.wanted = () => false;
    });
    await expect(h.specChats.gateRequest(SPEC, REQUEST, check(SPEC, 4))).resolves.toBe(true);
    expect(h.chat.archived).toBe(false);
    await settle(h);
    expect(h.resumed).toHaveLength(1);
    expect(h.mail(["waiting"])).toEqual([]);
  });
});
