import { describe, expect, it, vi } from "vitest";
import { renderAgentMessage } from "../bridge/index.js";
import { mailSender, type Orchestrator, type PromptSender, type RunView } from "../core/index.js";
import {
  type ChatMail,
  type ChatSession,
  ConversationCoordinator,
} from "./conversation-coordinator.js";
import { agentMailKey, postAutomatic } from "./mail/post.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import { hostSpecChats, type SpecChatHost } from "./spec-chat-host.js";

const SPEC = "01900000-0000-4000-8000-0000000000b1";

/** The Work Owners of one project, over a real coordinator and a fake host of project chats. */
function harness(options: { starts?: boolean; continues?: boolean; takes?: boolean } = {}) {
  const posts: MailPost[] = [];
  const mail = {
    post: (post: MailPost) => {
      posts.push(post);
      return { ...post, id: `mail-${posts.length}` } as MailRecord;
    },
    open: () => [],
    // The coordinator's own pass may look after a test is done: nothing is due.
    due: () => false,
    kick: () => {},
  } as unknown as ChatMail;
  const coordinator = new ConversationCoordinator({
    directory: () => "/project",
    view: () => undefined,
    closing: () => false,
    changed: () => {},
    formatUpdates: JSON.stringify,
    deliver: () => Promise.resolve(true),
    mail: () => mail,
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
  return { coordinator, host, specChats, continued, changed, posts };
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

  it("posts a message from Relay to the spec's mailbox and sends nothing itself", async () => {
    const { coordinator, specChats, host, continued, posts } = harness();
    const session = restored(coordinator);
    const text = renderAgentMessage({
      id: "m-1",
      from: { type: "relay" },
      kind: "request",
      text: "Add a --since requirement.",
    });
    const result = await specChats.agentMessage(session, (mail) =>
      postAutomatic(
        "agent.message",
        `spec:${SPEC}`,
        { text, key: agentMailKey("agent.message", "m-1", { type: "relay" }) },
        mail,
      ),
    );
    expect(result).toBe("queued");
    expect(posts).toMatchObject([
      { from: "code60", to: `spec:${SPEC}`, kind: "request", trust: "data" },
    ]);
    expect(posts[0]?.text).toContain("Add a --since requirement.");
    // The mailbox takes the saved chat up for it at its next free turn, not this call.
    expect(continued).toEqual([]);
    expect(host.sendTask).not.toHaveBeenCalled();
  });

  it("drops the task again when the saved chat cannot be taken up", async () => {
    const { coordinator, specChats, host } = harness({ continues: false });
    const session = restored(coordinator);
    await expect(specChats.mail(session, "Mail from Relay", "--- Mail (1) ---")).rejects.toThrow(
      "The provider refused the turn.",
    );
    expect(session.tasks).toEqual([]);
    expect(host.persistChatSoon).toHaveBeenCalledWith(session);
  });

  it("sends a live chat its mail as an automatic turn, with the batch alone as what the agent gets", async () => {
    const { specChats, host } = harness();
    const session = await specChats.open(SPEC);
    expect(await specChats.mail(session, "Mail from Relay", "--- Mail (1) ---")).toBe(true);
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
    expect(session.tasks.map((task) => [task.title, task.turn])).toEqual([["Mail from Relay", 5]]);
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
