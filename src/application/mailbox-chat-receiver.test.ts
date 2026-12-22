import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PROMPT_TEMPLATES,
  type MailAddress,
  type MailSender,
  parseMailAddress,
} from "../bridge/index.js";
import {
  MAIL_SENDER_ID,
  mailSender,
  type Orchestrator,
  type RunEvent,
  type RunView,
} from "../core/index.js";
import { privateDirectory } from "../platform/index.js";
import type { AlertInput } from "./alerts.js";
import { type ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";
import { sendChatMail } from "./host-chat-mail.js";
import { automaticSender } from "./host-messages.js";
import { postAutomatic } from "./mail/post.js";
import { Mailbox } from "./mailbox.js";
import {
  ChatMailReceivers,
  chatMailAddresses,
  mailLabel,
  PROJECT_NOT_OPEN,
} from "./mailbox-chat-receiver.js";
import { MAIL_PERSON, type MailPost, openMailboxStore } from "./mailbox-store.js";
import { sqliteAvailable } from "./projects.js";

const CHAT: MailAddress = "chat:run-chat";
const WORKFLOW = `workflow:${randomUUID()}` as const;
const LABELS: Record<string, string> = { relay: "Relay", [WORKFLOW]: "Workflow" };

type Listener = (event: RunEvent) => void;

/** A chat session the test drives: a turn starts when something is sent and ends when told. */
interface FakeChat {
  run: RunView;
  listeners: Set<Listener>;
}

let root: string;
let cleanups: (() => void)[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "code60-chat-mail-"));
  await privateDirectory(root);
  cleanups = [];
});

afterEach(async () => {
  for (const cleanup of cleanups) cleanup();
  await rm(root, { recursive: true, force: true });
});

/**
 * One open project on a real coordinator, the real mail send and a real mailbox. Everything sent to
 * a chat is logged by its lane, so a test reads the order turns were taken in.
 */
function harness() {
  const log: {
    lane: string;
    session: ChatSession;
    text: string;
    delivered: string | undefined;
  }[] = [];
  const chats = new Map<ChatSession, FakeChat>();
  const alerts: AlertInput[] = [];
  const saved = vi.fn(async () => {});
  const drained = vi.fn();
  const project = { closed: false, state: { conversations: undefined as never } } as {
    closed: boolean;
    state: { conversations: ConversationCoordinator };
  };
  let refuse = false;

  const begin = (session: ChatSession) => {
    const chat = chats.get(session);
    if (!chat) return;
    chat.run.status = "running";
    chat.run.turns += 1;
  };
  const live = (session: ChatSession, id: string) => {
    const chat: FakeChat = {
      run: { id, status: "idle", turns: 2, stopping: false } as RunView,
      listeners: new Set(),
    };
    chats.set(session, chat);
    session.chat = {
      runs: () => [chat.run],
      onEvent: (listener: Listener) => {
        chat.listeners.add(listener);
        return () => chat.listeners.delete(listener);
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
    label: (sender: MailSender) => LABELS[sender] ?? sender,
  });
  const coordinator = new ConversationCoordinator({
    directory: () => "/project",
    view: () => undefined,
    closing: () => false,
    changed: () => {},
    formatUpdates: (updates) => `- Worker ${JSON.stringify(updates)}`,
    deliver: () => Promise.resolve(true),
    drainQueue: drained,
    mail: () => receivers,
    sendMail: (session, label, batch) =>
      sendChatMail(
        {
          sendTask: async (session, text, _origin, _taskId, delivered) => ({
            dispatched: Promise.resolve(take(session, text, delivered)),
          }),
          ensureChatHistory: async () => {},
          saveChat: saved,
          persistChatSoon: () => {},
          continueChat: async (session, text, _origin, delivered) => {
            session.restored = false;
            live(session, session.run?.id ?? "run-resumed");
            take(session, text, delivered);
          },
        },
        {
          projects: { current: project },
          exclusive: (operation: () => Promise<unknown>) => operation(),
          activePrompts: () => DEFAULT_PROMPT_TEMPLATES,
          changed: () => {},
        } as unknown as Parameters<typeof sendChatMail>[1],
        session,
        label,
        batch,
      ),
  });
  project.state.conversations = coordinator;
  cleanups.push(() => coordinator.stop());
  const take = (session: ChatSession, text: string, delivered: string | undefined) => {
    if (refuse) return false;
    log.push({ lane: "mailbox", session, text, delivered });
    begin(session);
    return true;
  };

  const store = openMailboxStore(join(root, `${randomUUID()}.sqlite`), { exists: () => true });
  const mailbox = new Mailbox(
    store,
    {
      receiver: async (address) => {
        const parsed = parseMailAddress(address);
        if (parsed.kind !== "chat") return "unwired";
        return receivers.receiver(address, parsed);
      },
      spent: async () => "default",
      next: () => null,
      alert: (input) => alerts.push(input),
      clearAlert: () => {},
      changed: () => {},
      label: (address) => LABELS[address] ?? address,
      target: () => undefined,
    },
    // Held messages are woken by the test, never by a clock.
    { timers: { set: () => undefined, clear: () => {} } },
  );
  cleanups.push(() => mailbox.close());

  const chat = live(coordinator.current, "run-chat");
  /** Ends the chat's turn, as its session reports it. */
  const endTurn = (session = chat, outcome: "finished" | "failed" = "finished") => {
    const state = chats.get(session);
    if (!state) throw new Error("The chat has no session");
    state.run.status = "idle";
    const turn = state.run.turns;
    for (const listener of [...state.listeners])
      listener({ type: "turnEnd", turn, stopReason: "end_turn", outcome } as RunEvent);
    coordinator.scheduleUpdates();
  };
  const busy = (session = chat) => begin(session);
  const post = (to: MailAddress, overrides: Partial<MailPost> = {}) =>
    mailbox.post({ from: "relay", to, kind: "request", trust: "act", text: "Hello", ...overrides });
  const lanes = () => log.map((entry) => entry.lane);
  return {
    alerts,
    busy,
    chat,
    chats,
    coordinator,
    drained,
    endTurn,
    lanes,
    live,
    log,
    mailbox,
    post,
    project,
    receivers,
    refuse: (value: boolean) => {
      refuse = value;
    },
    saved,
  };
}

describe.skipIf(!sqliteAvailable())("project chats as mail receivers", () => {
  it("takes a Work Owner's waiting mail by its routes' order, one item per turn, then worker results", async () => {
    const h = harness();
    h.chat.workstream = { id: randomUUID() };
    h.busy();
    const feedback = postAutomatic(
      "review.feedback",
      CHAT,
      { text: "Rename the helper.", key: "feedback:review:batch" },
      h.mailbox,
    );
    const mail = h.post(CHAT);
    // A worker's result is posted to the Work Owner's mailbox behind them.
    h.coordinator.register("worker-1", h.chat, "/project", "fake");
    h.coordinator.trackWorker({
      type: "status",
      runId: "worker-1",
      at: "2026-12-19",
      status: "finished",
      reason: "the agent exited while idle",
    });
    await h.mailbox.settled();
    // The chat is in a turn: nothing is sent, nothing is cancelled and no try is counted.
    expect(h.log).toEqual([]);
    expect(h.mailbox.get(mail.id)).toMatchObject({ state: "waiting", tries: 0 });

    // The feedback goes alone first, then Relay's message, then the worker's result: each turn
    // carries one of them, in the routes' order (REQ-3.1, REQ-3.2).
    const expected = ["Rename the helper.", "Hello", '"runId":"worker-1"'];
    for (const [index, text] of expected.entries()) {
      h.endTurn();
      await vi.waitFor(() => expect(h.log).toHaveLength(index + 1));
      const turn = h.log[index];
      expect(turn?.delivered ?? turn?.text).toContain(text);
      for (const other of expected.filter((entry) => entry !== text))
        expect(turn?.text).not.toContain(other);
    }
    // Only mail another conversation sent goes as the mailbox's batch; a route sends its own text.
    expect(h.log.map((turn) => turn.delivered?.split("\n")[0])).toEqual([
      undefined,
      expect.stringMatching(/^--- Mail \(1\) ---/),
      undefined,
    ]);
    h.endTurn();
    await vi.waitFor(() =>
      expect(h.mailbox.list(CHAT, ["delivered"]).map((row) => [row.from, row.kind])).toEqual([
        ["code60", "request"],
        ["relay", "request"],
        ["code60", "result"],
      ]),
    );
    expect(h.mailbox.get(feedback.id)?.state).toBe("delivered");
  });

  it("lets a waiting human message go first", async () => {
    const h = harness();
    h.chat.queue = [{ id: "queued-1", text: "Do this first", state: "queued" } as never];
    const mail = h.post(CHAT);
    await h.mailbox.settled();
    expect(h.log).toEqual([]);
    expect(h.mailbox.get(mail.id)).toMatchObject({ state: "waiting", tries: 0 });

    h.coordinator.scheduleUpdates();
    expect(h.drained).toHaveBeenCalledWith(h.chat);
    // The person's message took its turn; the mail goes at the next free one.
    h.chat.queue = [];
    h.busy();
    h.endTurn();
    await vi.waitFor(() => expect(h.lanes()).toEqual(["mailbox"]));
  });

  it("marks mail delivered only when its turn ends, and sends it again after a failed turn", async () => {
    const h = harness();
    const mail = h.post(CHAT);
    await vi.waitFor(() => expect(h.lanes()).toEqual(["mailbox"]));
    expect(h.mailbox.get(mail.id)?.state).toBe("in_turn");

    h.endTurn(h.chat, "failed");
    await vi.waitFor(() => expect(h.mailbox.get(mail.id)?.state).toBe("waiting"));
    expect(h.mailbox.get(mail.id)).toMatchObject({ tries: 1, repeat: true });
    expect(h.mailbox.tries(mail.id).at(-1)?.reason).toBe("The turn ended early: failed");

    // The retry is held for its wait; once due, the chat's next free turn carries it.
    const again = h.post(CHAT, { text: "Second" });
    await h.mailbox.settled();
    expect(h.lanes()).toEqual(["mailbox"]);
    expect(h.mailbox.get(again.id)?.state).toBe("waiting");
  });

  it("delivers mail that arrived during a turn when that turn ends", async () => {
    const h = harness();
    const first = h.post(CHAT);
    await vi.waitFor(() => expect(h.lanes()).toEqual(["mailbox"]));
    const second = h.post(CHAT, { text: "While you were busy" });
    await h.mailbox.settled("relay");
    expect(h.lanes()).toEqual(["mailbox"]);

    h.endTurn();
    await vi.waitFor(() => expect(h.lanes()).toEqual(["mailbox", "mailbox"]));
    expect(h.mailbox.get(first.id)?.state).toBe("delivered");
    expect(h.log[1]?.delivered).toContain("While you were busy");
    // One message is in one batch only, so it is never sent twice.
    expect(h.log[1]?.delivered).not.toContain("Hello");
    h.endTurn();
    await vi.waitFor(() => expect(h.mailbox.get(second.id)?.state).toBe("delivered"));
  });

  it("takes up a restored chat for its mail", async () => {
    const h = harness();
    h.chat.chat = undefined;
    h.chat.restored = true;
    h.chat.updatesPaused = true;
    h.chat.historyRun = { id: "run-chat", status: "finished", turns: 2 } as RunView;

    const mail = h.post(CHAT, { from: WORKFLOW, kind: "question", text: "Which branch?" });
    await vi.waitFor(() => expect(h.lanes()).toEqual(["mailbox"]));
    expect(h.saved).toHaveBeenCalledWith(h.chat);
    expect(h.chat).toMatchObject({ restored: false, updatesPaused: false });
    expect(h.mailbox.get(mail.id)?.state).toBe("in_turn");

    h.endTurn();
    await vi.waitFor(() => expect(h.mailbox.get(mail.id)?.state).toBe("delivered"));
  });

  it("labels the turn as mail from its senders and sends the agent the batch alone", async () => {
    const h = harness();
    h.busy();
    h.post(CHAT, { text: "From Relay" });
    h.post(CHAT, { from: WORKFLOW, kind: "question", trust: "data", text: "From a workflow" });
    h.endTurn();
    await vi.waitFor(() => expect(h.lanes()).toEqual(["mailbox"]));

    const turn = h.log[0];
    expect(turn?.text.split("\n")[0]).toBe("Mail from Relay, Workflow");
    expect(turn?.delivered).toMatch(/^--- Mail \(2\) ---/);
    expect(turn?.text).toBe(`Mail from Relay, Workflow\n\n${turn?.delivered}`);
    expect(turn?.delivered).not.toContain("Mail from");

    // The turn is Code60's automatic activity from the mailbox, never the person's message.
    const sender = automaticSender("mailbox", undefined, undefined);
    expect(sender).toEqual(mailSender());
    expect(sender).toMatchObject({
      automatic: true,
      from: { kind: "system", id: MAIL_SENDER_ID },
      part: { promptId: "mailbox.batch", kind: "quoted", authority: "data-only" },
    });
    expect(sender.onBehalfOf).toBeUndefined();
  });

  it("counts a failed try when the chat's session ends or the turn is cancelled", async () => {
    const h = harness();
    const mail = h.post(CHAT);
    await vi.waitFor(() => expect(h.lanes()).toEqual(["mailbox"]));
    const state = h.chats.get(h.chat);
    if (!state) throw new Error("The chat has no session");
    state.run.status = "failed";
    for (const listener of [...state.listeners])
      listener({ type: "status", status: "failed", reason: "the agent exited" } as RunEvent);
    await vi.waitFor(() => expect(h.mailbox.get(mail.id)?.tries).toBe(1));
    expect(h.mailbox.tries(mail.id).at(-1)?.reason).toBe("the agent exited");
    expect(state.listeners.size).toBe(0);
    // An ended session is still tried, so the failure is counted and the mail moves on in time.
    expect(h.coordinator.mailFree(h.chat)).toBe(true);

    const other = harness();
    const stopped = other.post(CHAT);
    await vi.waitFor(() => expect(other.lanes()).toEqual(["mailbox"]));
    const run = other.chats.get(other.chat);
    if (!run) throw new Error("The chat has no session");
    run.run.status = "idle";
    for (const listener of [...run.listeners])
      listener({ type: "turnEnd", turn: 3, stopReason: "cancelled" } as RunEvent);
    await vi.waitFor(() => expect(other.mailbox.get(stopped.id)?.tries).toBe(1));
    expect(other.mailbox.tries(stopped.id).at(-1)?.reason).toBe("The turn ended early: cancelled");
  });

  it("counts a failed try when the chat does not take the turn", async () => {
    const h = harness();
    h.refuse(true);
    const mail = h.post(CHAT);
    await vi.waitFor(() => expect(h.mailbox.get(mail.id)?.tries).toBe(1));
    expect(h.mailbox.get(mail.id)?.state).toBe("waiting");
    expect(h.chat.mailDelivering).toBe(false);
  });

  it("holds mail while the person stopped the chat's updates", async () => {
    const h = harness();
    h.coordinator.pause(h.chat);
    const mail = h.post(CHAT);
    await h.mailbox.settled();
    expect(h.mailbox.get(mail.id)).toMatchObject({ state: "waiting", tries: 0 });

    h.coordinator.resume(h.chat);
    await vi.waitFor(() => expect(h.lanes()).toEqual(["mailbox"]));
  });

  it("gives a failed try for a project that is not open", async () => {
    const h = harness();
    h.project.closed = true;
    const mail = h.post(CHAT);
    await vi.waitFor(() => expect(h.mailbox.get(mail.id)?.tries).toBe(1));
    expect(h.mailbox.tries(mail.id).at(-1)?.reason).toBe(PROJECT_NOT_OPEN);
    expect(h.log).toEqual([]);
    expect(h.receivers.receiver(CHAT, { kind: "chat", runId: "run-chat" })).toEqual({
      unreachable: PROJECT_NOT_OPEN,
    });
  });

  it("passes a replaced chat's waiting mail on and reports the chat gone", async () => {
    const h = harness();
    h.busy();
    const mail = h.post(CHAT);
    await h.mailbox.settled();

    h.coordinator.replace(h.chat, "/project");
    await vi.waitFor(() => expect(h.mailbox.get(mail.id)?.state).toBe("escalated"));
    expect(h.mailbox.get(mail.id)?.escalatedTo).toBe(MAIL_PERSON);
    expect(h.alerts).toHaveLength(1);
    expect(h.log).toEqual([]);
    expect(await h.receivers.receiver(CHAT, { kind: "chat", runId: "run-chat" })).toBe("gone");
  });

  it("reaches a Work Owner by its chat alone, and a chat that never started by nothing", () => {
    const h = harness();
    h.chat.workstream = { id: randomUUID() };
    expect(chatMailAddresses(h.chat)).toEqual([CHAT]);
    expect(chatMailAddresses(h.coordinator.create())).toEqual([]);
    const closed = vi.spyOn(h.mailbox, "closed");
    h.receivers.closed(h.chat);
    expect(closed).toHaveBeenCalledExactlyOnceWith(CHAT);
  });

  it("names each sender once", () => {
    expect(mailLabel(["Relay", " Relay ", "Fix\nthe build"])).toBe(
      "Mail from Relay, Fix the build",
    );
    expect(mailLabel([])).toBe("Mail from Code60");
  });
});
