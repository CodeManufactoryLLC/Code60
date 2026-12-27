import { describe, expect, it, vi } from "vitest";
import { type DecisionRef, MAIL_CUT_SHORT_NOTE, type QueuedMessage } from "../bridge/index.js";
import type { Orchestrator, RunView } from "../core/index.js";
import type { ChatCheckpoints } from "./chat-checkpoints.js";
import {
  ChatMessages,
  type ChatMessagesPorts,
  holdQueue,
  queueView,
  restoreQueue,
} from "./chat-messages.js";
import { ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";

const item = (text: string, state: QueuedMessage["state"] = "waiting"): QueuedMessage => ({
  id: `00000000-0000-4000-8000-00000000000${text.length}`,
  text,
  queuedAt: 1,
  state,
});

function harness(ports: Partial<ChatMessagesPorts> = {}) {
  const run = { id: "chat", status: "idle", turns: 1, stopping: false } as RunView;
  const coordinator = new ConversationCoordinator({
    directory: () => "/project",
    view: () => undefined,
    closing: () => false,
    changed: vi.fn(),
    formatUpdates: JSON.stringify,
    deliver: vi.fn(() => Promise.resolve(true)),
  });
  const session = coordinator.current;
  session.chat = { runs: () => [run] } as Orchestrator;
  session.queue = [item("queued")];
  const exclusive = vi.fn((operation: () => Promise<unknown>) => operation());
  const messages = new ChatMessages({
    exclusive: exclusive as <T>(operation: () => Promise<T>) => Promise<T>,
    settleImage: (_, operation) => operation(),
    conversations: () => coordinator,
    session: () => session,
    command: () => undefined,
    references: async () => "",
    checkpointWorkers: () => [],
    workspaceDir: () => "/project",
    ensureChatHistory: async () => {},
    chatCheckpoints: async () => session.checkpoints as ChatCheckpoints,
    saveChat: async () => {},
    persistChatSoon: vi.fn(),
    continueChat: async () => {},
    imageReplied: vi.fn(),
    cardAnswer: () => undefined,
    cardAnswerUnsent: () => {},
    continueButton: () => ({
      text: "Continue",
      sender: { channel: "request", from: { kind: "system" } },
    }),
    closing: () => false,
    changed: vi.fn(),
    ...ports,
  });
  return { run, coordinator, session, messages, exclusive };
}

describe("a turn the person started without typing it", () => {
  const ANSWER = "--- Answer on a card ---\n(the text Code60 wrote)";
  const ref: DecisionRef = {
    id: "01900000-0000-4000-8000-00000000d001",
    kind: "question",
    title: "Which colour?",
    outcome: "answered",
  };
  function ready(ports: Partial<ChatMessagesPorts> = {}) {
    const h = harness(ports);
    h.session.queue = [];
    h.session.checkpoints = {
      begin: async () => "checkpoint",
      abandon: async () => {},
      rewound: false,
    } as unknown as ChatCheckpoints;
    const send = vi.spyOn(h.coordinator, "send").mockResolvedValue(true);
    return { ...h, send };
  }

  it("sends the Continue button's words as Code60's, whatever text the page gave", async () => {
    const h = ready();
    await h.messages.sendPerson(h.session, {
      type: "send",
      id: "chat",
      text: "words a page made up",
      continueAfter: "max_tokens",
    });
    const [, shown, sender] = h.send.mock.calls[0] ?? [];
    expect(shown).toBe("Continue");
    expect(sender).toEqual({ channel: "request", from: { kind: "system" } });
  });

  it("sends a campaign card's answer as the decision it answers, and typed words as typed", async () => {
    const cardAnswer = vi.fn((text: string) => (text === ANSWER ? ref : undefined));
    const h = ready({ cardAnswer });
    h.session.campaign = { id: "w" } as never;
    await h.messages.sendPerson(h.session, { type: "send", id: "chat", text: ANSWER });
    expect(h.send.mock.calls[0]?.[2]).toMatchObject({
      onBehalfOf: { kind: "person" },
      part: { promptId: "context.decision-answer" },
    });
    h.run.status = "idle";
    await h.messages.sendPerson(h.session, { type: "send", id: "chat", text: "Use teal." });
    expect(h.send.mock.calls[1]?.[2]).toBeUndefined();
    // Outside a campaign no text is ever taken for an answer.
    h.session.campaign = undefined;
    cardAnswer.mockClear();
    await h.messages.sendPerson(h.session, { type: "send", id: "chat", text: ANSWER });
    expect(cardAnswer).not.toHaveBeenCalled();
  });

  it("queues the answer with its decision while a turn runs", async () => {
    const h = ready({ cardAnswer: () => ref });
    h.session.campaign = { id: "w" } as never;
    h.run.status = "running";
    await h.messages.sendPerson(h.session, { type: "send", id: "chat", text: ANSWER });
    expect(h.send).not.toHaveBeenCalled();
    expect(h.session.queue).toMatchObject([{ text: ANSWER, decision: ref }]);
  });

  it("gives the answer back when it was neither sent nor queued, so Send Again is still the answer", async () => {
    const cardAnswerUnsent = vi.fn();
    const h = ready({ cardAnswer: () => ref, cardAnswerUnsent });
    h.session.campaign = { id: "w" } as never;
    h.send.mockImplementation(() => {
      throw new Error("No provider");
    });
    await expect(
      h.messages.sendPerson(h.session, { type: "send", id: "chat", text: ANSWER }),
    ).rejects.toThrow("No provider");
    expect(cardAnswerUnsent).toHaveBeenCalledWith(ANSWER, ref);
  });
});

describe("chat message queue", () => {
  it("drains only between turns, never while held, interrupted, rewinding or undoing", () => {
    const h = harness();
    expect(h.messages.drainable(h.session)).toBe(true);
    const blocked: [string, () => void, () => void][] = [
      [
        "held",
        () => holdQueue(h.session),
        () => {
          h.session.queueHeld = false;
        },
      ],
      [
        "interrupting",
        () => {
          h.session.interrupting = true;
        },
        () => {
          h.session.interrupting = false;
        },
      ],
      [
        "rewinding",
        () => {
          h.session.rewinding = true;
        },
        () => {
          h.session.rewinding = false;
        },
      ],
      [
        "undoing",
        () => {
          h.session.checkpoints = {
            latest: { phase: "undoing" },
            pendingRewind: false,
          } as unknown as ChatCheckpoints;
        },
        () => {
          h.session.checkpoints = undefined;
        },
      ],
      [
        "interrupted Undo",
        () => {
          h.session.checkpoints = {
            latest: null,
            pendingRewind: true,
          } as unknown as ChatCheckpoints;
        },
        () => {
          h.session.checkpoints = undefined;
        },
      ],
      [
        "running",
        () => {
          h.run.status = "running";
        },
        () => {
          h.run.status = "idle";
        },
      ],
      [
        "stopping",
        () => {
          h.run.stopping = true;
        },
        () => {
          h.run.stopping = false;
        },
      ],
      [
        "restored with no saved run",
        () => {
          h.session.restored = true;
          h.session.chat = undefined;
        },
        () => {
          h.session.restored = false;
          h.session.chat = { runs: () => [h.run] } as Orchestrator;
        },
      ],
      [
        "stopped",
        () => {
          h.session.chat = undefined;
        },
        () => {
          h.session.chat = { runs: () => [h.run] } as Orchestrator;
        },
      ],
      [
        "sending",
        () => {
          h.session.deliveryPending = true;
        },
        () => {
          h.session.deliveryPending = false;
        },
      ],
    ];
    for (const [name, block, unblock] of blocked) {
      block();
      expect(h.messages.drainable(h.session), name).toBe(false);
      h.messages.drain(h.session);
      expect(h.exclusive, name).not.toHaveBeenCalled();
      unblock();
      expect(h.messages.drainable(h.session), name).toBe(true);
    }
    h.coordinator.stop();
  });

  it("sends queued messages ahead of the chat's mail", async () => {
    vi.useFakeTimers();
    const run = { id: "chat", status: "idle", stopping: false } as RunView;
    const deliver = vi.fn(() => Promise.resolve(true));
    const drainQueue = vi.fn((session: ChatSession) => {
      session.queue.shift();
      run.status = "running";
    });
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => ({ id: "worker", status: "idle", turns: 1, stopping: false }) as RunView,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver,
      drainQueue,
    });
    const session = coordinator.current;
    session.chat = { runs: () => [run] } as Orchestrator;
    session.queue = [item("first"), item("second")];
    coordinator.register("worker", session, "/project", "claude");
    coordinator.trackWorker({
      type: "status",
      runId: "worker",
      at: "2026-01-01",
      status: "idle",
      reason: "turn 1 ended",
    });
    expect(drainQueue).toHaveBeenCalledOnce();
    run.status = "idle";
    coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    // The queue still had a message when the chat went idle, so it took the turn.
    expect(drainQueue).toHaveBeenCalledTimes(2);
    expect(coordinator.mailFree(session)).toBe(false);
    run.status = "idle";
    // The queue is empty: the chat's mail (the worker's result) may take the next turn.
    expect(coordinator.mailFree(session)).toBe(true);
    coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(drainQueue).toHaveBeenCalledTimes(2);
    expect(deliver).not.toHaveBeenCalled();
    coordinator.stop();
    vi.useRealTimers();
  });

  it("tells the agent when Send now cut short a turn about an update, and only then", async () => {
    for (const carried of [true, false]) {
      const h = harness();
      h.session.queue = [];
      h.run.status = "running";
      h.session.chat = {
        runs: () => [h.run],
        cancelTurn: () => {
          h.run.status = "idle";
        },
        onEvent: () => () => {},
      } as unknown as Orchestrator;
      h.session.checkpoints = {
        begin: async () => "checkpoint",
        abandon: async () => {},
        rewound: false,
      } as unknown as ChatCheckpoints;
      vi.spyOn(h.coordinator, "mailInTurn").mockReturnValue(carried);
      const send = vi.spyOn(h.coordinator, "send").mockResolvedValue(true);
      await h.messages.interrupt("chat", undefined, { type: "send", id: "chat", text: "Wait" });
      const [, shown, , delivered] = send.mock.calls[0] ?? [];
      expect(shown).toBe("Wait");
      // The person's transcript shows their own words; only the agent gets the note.
      expect(delivered).toBe(carried ? `Wait\n\n${MAIL_CUT_SHORT_NOTE}` : undefined);
    }
  });

  it("lets a held queue wait without blocking the chat's mail", () => {
    const h = harness();
    expect(h.coordinator.mailFree(h.session)).toBe(false);
    holdQueue(h.session);
    // Worker results and schedule runs come by the chat's mailbox, which may take the turn.
    expect(h.coordinator.mailFree(h.session)).toBe(true);
    expect(h.session.queue).toHaveLength(1);
    h.coordinator.stop();
  });

  it("resumes a restarted chat's held queue: continues the saved run, then sends the rest in order", async () => {
    vi.useFakeTimers();
    const live = { id: "chat", status: "running", turns: 3, stopping: false } as RunView;
    const deliver = vi.fn(() => Promise.resolve(true));
    let messages!: ChatMessages;
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver,
      drainQueue: (session) => messages.drain(session),
    });
    const session = coordinator.current;
    // Restored after a restart: a saved run, no live provider session, two held messages.
    session.restored = true;
    session.historyRun = {
      id: "chat",
      status: "interrupted",
      turns: 2,
      stopping: false,
    } as RunView;
    restoreQueue(session, [
      { ...item("first"), id: "00000000-0000-4000-8000-000000000001" },
      { ...item("second"), id: "00000000-0000-4000-8000-000000000002" },
    ]);
    session.checkpoints = {
      begin: async () => "checkpoint",
      abandon: async () => {},
      rewound: false,
    } as unknown as ChatCheckpoints;
    const delivered: string[] = [];
    let failContinue = true;
    const continueChat = vi.fn(async (target: ChatSession, text: string) => {
      if (failContinue) throw new Error("Provider unavailable");
      delivered.push(text);
      target.chat = { runs: () => [live] } as Orchestrator;
      target.restored = false;
      return undefined;
    });
    vi.spyOn(coordinator, "send").mockImplementation(async (_target, text) => {
      delivered.push(text);
      live.status = "running";
      return true;
    });
    messages = new ChatMessages({
      exclusive: <T>(operation: () => Promise<T>) => operation(),
      settleImage: (_, operation) => operation(),
      conversations: () => coordinator,
      session: () => session,
      command: () => undefined,
      references: async () => "",
      checkpointWorkers: () => [],
      workspaceDir: () => "/project",
      ensureChatHistory: async () => {},
      chatCheckpoints: async () => session.checkpoints as ChatCheckpoints,
      saveChat: async () => {},
      persistChatSoon: vi.fn(),
      continueChat,
      imageReplied: vi.fn(),
      cardAnswer: () => undefined,
      cardAnswerUnsent: () => {},
      continueButton: () => ({
        text: "Continue",
        sender: { channel: "request", from: { kind: "system" } },
      }),
      closing: () => false,
      changed: vi.fn(),
    });
    // Before Resume nothing is sent, and the held queue does not block the chat's mail.
    coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(continueChat).not.toHaveBeenCalled();
    expect(messages.drainable(session)).toBe(false);
    expect(coordinator.mailFree(session)).toBe(true);
    // A failed continuation leaves both messages queued and held, ready to resume again.
    await messages.queueAction({ type: "resume-queue", id: "chat" });
    await vi.waitFor(() => expect(session.queueDraining).toBe(false));
    expect(continueChat).toHaveBeenCalledOnce();
    expect(session.queue.map((entry) => [entry.text, entry.state])).toEqual([
      ["first", "failed"],
      ["second", "held"],
    ]);
    expect(session.queueHeld).toBe(true);
    expect(coordinator.mailFree(session)).toBe(true);
    // Resume continues the saved run with the first message.
    failContinue = false;
    await messages.queueAction({ type: "resume-queue", id: "chat" });
    await vi.waitFor(() => expect(delivered).toEqual(["first"]));
    await vi.waitFor(() => expect(session.queueDraining).toBe(false));
    expect(session.queue.map((entry) => entry.text)).toEqual(["second"]);
    expect(coordinator.mailFree(session)).toBe(false);
    // The turn ends: the second message goes next, with no manual message in between.
    live.status = "idle";
    coordinator.scheduleUpdates();
    await vi.waitFor(() => expect(delivered).toEqual(["first", "second"]));
    await vi.waitFor(() => expect(session.queueDraining).toBe(false));
    expect(session.queue).toEqual([]);
    live.status = "idle";
    coordinator.scheduleUpdates();
    await vi.advanceTimersByTimeAsync(50);
    expect(delivered).toEqual(["first", "second"]);
    expect(continueChat).toHaveBeenCalledTimes(2);
    // The queue is empty, so incoming mail may take the next turn.
    expect(coordinator.mailFree(session)).toBe(true);
    coordinator.stop();
    vi.useRealTimers();
  });

  it("restores saved and restarted queues held, keeping a failure's error", () => {
    const session = new ChatSession(1);
    restoreQueue(session, [item("a"), { ...item("bb", "failed"), error: "Refused" }]);
    expect(session.queueHeld).toBe(true);
    expect(session.queue.map((entry) => [entry.state, entry.error])).toEqual([
      ["held", undefined],
      ["failed", "Refused"],
    ]);
    const coordinator = new ConversationCoordinator({
      directory: () => "/project",
      view: () => undefined,
      closing: () => false,
      changed: vi.fn(),
      formatUpdates: JSON.stringify,
      deliver: vi.fn(() => Promise.resolve(true)),
    });
    coordinator.current.queue = [item("c")];
    const replacement = coordinator.replace(coordinator.current, "/project");
    expect(replacement.queueHeld).toBe(true);
    expect(replacement.queue.map((entry) => entry.state)).toEqual(["held"]);
    restoreQueue(session);
    expect(session.queueHeld).toBe(false);
  });

  it("shows summary views a bounded preview without attached file text", () => {
    const session = new ChatSession(1);
    expect(queueView(session, true)).toEqual({});
    session.queue = [{ ...item("x".repeat(600)), files: [{ name: "a.md", text: "secret" }] }];
    const [summary] = queueView(session, true).queued ?? [];
    expect(summary?.text).toHaveLength(500);
    // Names only, so the tray can count attachments, and never the file text.
    expect(summary?.files).toEqual([{ name: "a.md", text: "" }]);
    expect(queueView(session, false).queued?.[0]?.files).toEqual([
      { name: "a.md", text: "secret" },
    ]);
  });
});
