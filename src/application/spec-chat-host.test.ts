import { describe, expect, it, vi } from "vitest";
import { mailSender, type Orchestrator, type PromptSender, type RunView } from "../core/index.js";
import { type ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";
import { hostSpecChats, type SpecChatHost } from "./spec-chat-host.js";

const SPEC = "01900000-0000-4000-8000-0000000000b1";

/** The Work Owners of one project, over a real coordinator and a fake host of project chats. */
function harness(options: { starts?: boolean; continues?: boolean; takes?: boolean } = {}) {
  const coordinator = new ConversationCoordinator({
    directory: () => "/project",
    view: () => undefined,
    closing: () => false,
    changed: () => {},
    formatUpdates: JSON.stringify,
    deliver: () => Promise.resolve(true),
    sendAutomatic: async () => ({ dispatched: Promise.resolve(true) }),
  });
  const live = (session: ChatSession) => {
    const run = { id: `run-${session.spec?.id}`, status: "idle", turns: 3 } as RunView;
    session.chat = { runs: () => [run] } as Orchestrator;
  };
  const continued: {
    text: string;
    origin: PromptSender;
    taskId: string;
    delivered: string | undefined;
  }[] = [];
  const host = {
    startChat: vi.fn(async (session: ChatSession) => {
      if (options.starts === false) session.chatError = "No provider is ready.";
      else live(session);
    }),
    sendAutomatic: vi.fn(),
    sendTask: vi.fn(async () => ({ dispatched: Promise.resolve(options.takes !== false) })),
    ensureChatHistory: vi.fn(async () => {}),
    saveChat: vi.fn(async () => {}),
    persistChatSoon: vi.fn(),
    continueChat: vi.fn(async (session: ChatSession, text, origin, delivered, taskId) => {
      if (options.continues === false) throw new Error("The provider refused the turn.");
      continued.push({ text, origin, taskId, delivered });
      session.restored = false;
      live(session);
    }),
  } satisfies SpecChatHost;
  const changed = vi.fn();
  const ports = {
    projects: {
      current: { state: { conversations: coordinator, workspace: { dir: "/project" } } },
    },
    database: {},
    exclusive: <T>(operation: () => Promise<T>) => operation(),
    activePrompts: () => ({}),
    changed,
  };
  const specChats = hostSpecChats(host, () => ports as never);
  return { coordinator, host, specChats, continued, changed };
}

/** A Work Owner saved before a restart: it has a transcript but no live session. */
function restored(coordinator: ConversationCoordinator) {
  const session = coordinator.create();
  session.spec = { id: SPEC };
  session.restored = true;
  session.chat = {
    runs: () => [{ id: "run-saved", status: "idle", turns: 4 } as RunView],
  } as Orchestrator;
  return session;
}

describe("hostSpecChats", () => {
  it("starts a spec's Work Owner without changing the project's current chat", async () => {
    const { coordinator, specChats, host } = harness();
    const current = coordinator.current;
    const session = await specChats.open(SPEC);
    expect(host.startChat).toHaveBeenCalledWith(session);
    expect(session.spec).toEqual({ id: SPEC });
    expect(coordinator.current).toBe(current);
    expect(await specChats.open(SPEC)).toBe(session);
    expect(host.startChat).toHaveBeenCalledOnce();
  });

  it("removes a chat that could not start, with its reason", async () => {
    const { coordinator, specChats } = harness({ starts: false });
    const before = coordinator.sessions.length;
    await expect(specChats.open(SPEC)).rejects.toThrow("No provider is ready.");
    expect(coordinator.sessions).toHaveLength(before);
  });

  it("takes up a saved chat with Relay's message as its next turn, under a task of its own", async () => {
    const { coordinator, specChats, host, continued } = harness();
    const session = restored(coordinator);
    const delivered = await specChats.agentMessage(session, {
      text: "Add a --since requirement.",
      agent: { from: { type: "relay" }, reply: false },
    });
    expect(delivered).toBe("queued");
    expect(host.ensureChatHistory).toHaveBeenCalledWith(session);
    expect(host.saveChat).toHaveBeenCalledWith(session);
    expect(continued).toHaveLength(1);
    expect(continued[0]?.text).toContain("Add a --since requirement.");
    expect(continued[0]?.origin.part?.promptId).toBe("agent.message");
    expect(session.tasks.map((task) => [task.id, task.turn])).toEqual([[continued[0]?.taskId, 5]]);
    expect(session.tasks[0]?.title).not.toMatch(/^---/);
  });

  it("drops the task again when the saved chat cannot be taken up", async () => {
    const { coordinator, specChats, host } = harness({ continues: false });
    const session = restored(coordinator);
    await expect(
      specChats.agentMessage(session, {
        text: "Look into it.",
        agent: { from: { type: "relay" }, reply: false },
      }),
    ).rejects.toThrow("The provider refused the turn.");
    expect(session.tasks).toEqual([]);
    expect(host.persistChatSoon).toHaveBeenCalledWith(session);
  });

  it("sends a live chat its mail as an automatic turn, with the batch alone as what the agent gets", async () => {
    const { specChats, host } = harness();
    const session = await specChats.open(SPEC);
    expect(await specChats.mail(session, "Mail from Relay", "--- Mail (1) ---")).toBe(true);
    expect(host.sendAutomatic).not.toHaveBeenCalled();
    expect(host.sendTask).toHaveBeenCalledExactlyOnceWith(
      session,
      "Mail from Relay\n\n--- Mail (1) ---",
      mailSender(),
      null,
      "--- Mail (1) ---",
    );
  });

  it("says so when a live chat does not take its mail", async () => {
    const { specChats } = harness({ takes: false });
    const session = await specChats.open(SPEC);
    expect(await specChats.mail(session, "Mail from Relay", "--- Mail (1) ---")).toBe(false);
  });

  it("takes up a saved chat for its mail, under a task named by the mail's label", async () => {
    const { coordinator, specChats, continued } = harness();
    const session = restored(coordinator);
    session.updatesPaused = true;
    expect(await specChats.mail(session, "Mail from Relay", "--- Mail (1) ---")).toBe(true);
    expect(continued).toMatchObject([
      { text: "Mail from Relay\n\n--- Mail (1) ---", origin: mailSender() },
    ]);
    expect(continued[0]?.delivered).toBe("--- Mail (1) ---");
    expect(session.tasks.map((task) => task.title)).toEqual(["Mail from Relay"]);
    expect(session.updatesPaused).toBe(false);
  });

  it("opens the chat a spec has for New chat, unarchived, and none for a spec without one", async () => {
    const { coordinator, specChats, host, changed } = harness();
    expect(await specChats.reopen(SPEC)).toBeUndefined();
    const session = await specChats.open(SPEC);
    session.archived = true;
    expect(await specChats.reopen(SPEC)).toBe(session);
    expect(session.archived).toBe(false);
    expect(host.saveChat).toHaveBeenCalledWith(session);
    expect(coordinator.current).toBe(session);
    expect(changed).toHaveBeenCalled();
  });
});
