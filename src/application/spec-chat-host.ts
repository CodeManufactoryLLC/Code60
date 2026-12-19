import { mailSender, type PromptSender } from "../core/index.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { HostChatsPorts } from "./host-chats.js";
import { SpecChats } from "./spec-chats.js";
import { captureTask } from "./task-context.js";

/** What the Work Owners take from the project chats that own them. */
export interface SpecChatHost {
  startChat(session: ChatSession): Promise<void>;
  sendTask(
    session: ChatSession,
    text: string,
    origin: PromptSender,
    taskId: string | null,
    deliveredText: string | undefined,
  ): Promise<{ dispatched: Promise<boolean> }>;
  ensureChatHistory(session: ChatSession): Promise<void>;
  saveChat(session: ChatSession): Promise<unknown>;
  persistChatSoon(session: ChatSession): void;
  continueChat(
    session: ChatSession,
    text: string,
    origin: PromptSender,
    deliveredText: string | undefined,
    taskId: string,
  ): Promise<void>;
}

type Ports = Pick<
  HostChatsPorts,
  "projects" | "exclusive" | "database" | "activePrompts" | "changed"
>;

/** The project's Work Owners, created and taken up through the project chats that own them. */
export function hostSpecChats(chats: SpecChatHost, portsOf: () => Ports): SpecChats {
  // The host's ports are read once they exist, not while it is constructed.
  const ports: Ports = {
    get projects() {
      return portsOf().projects;
    },
    get database() {
      return portsOf().database;
    },
    exclusive: (operation) => portsOf().exclusive(operation),
    activePrompts: () => portsOf().activePrompts(),
    changed: () => portsOf().changed(),
  };
  const specChats: SpecChats = new SpecChats({
    conversations: () => ports.projects.current.state.conversations,
    create: (specId) => ports.exclusive(() => createSpecChat(specChats, chats, ports, specId)),
    resume: (session, text, delivered) =>
      ports.exclusive(() => resumeSpecChat(chats, ports, session, text, delivered)),
    save: async (session) => {
      await chats.saveChat(session);
    },
    changed: () => ports.changed(),
  });
  return specChats;
}

/**
 * Starts the Work Owner for a spec that has none, as New chat does, but leaves the project's
 * current chat as it was: the person did not ask to look at it.
 */
async function createSpecChat(
  specChats: SpecChats,
  chats: SpecChatHost,
  ports: Ports,
  specId: string,
): Promise<ChatSession> {
  const existing = specChats.find(specId);
  if (existing) return existing;
  if (!ports.database) throw new Error("Connect to a database first");
  const conversations = ports.projects.current.state.conversations;
  const previous = conversations.current;
  const session = conversations.create();
  conversations.current = previous;
  session.spec = { id: specId };
  await chats.startChat(session);
  if (!session.run) {
    conversations.sessions = conversations.sessions.filter((entry) => entry !== session);
    throw new Error(session.chatError ?? "The spec's Work Owner could not start.");
  }
  return session;
}

/**
 * Sends a Work Owner one batch of its mail as an automatic turn, recorded as the mailbox's, with
 * `delivered` as what the agent is sent. A saved Work Owner with no live session is taken up
 * again for it, as a person's message would: the Factory needs it. False when the chat did not
 * take the turn.
 */
async function resumeSpecChat(
  chats: SpecChatHost,
  ports: Ports,
  session: ChatSession,
  text: string,
  delivered: string,
): Promise<boolean> {
  const run = session.run;
  if (!run) throw new Error("This Work Owner has no session to take up.");
  if (session.chat && !session.restored) {
    // Worker results in the batch keep their originating task (`ChatSession.mailTask`).
    const taskId = session.mailTask ?? null;
    return (await chats.sendTask(session, text, mailSender(), taskId, delivered)).dispatched;
  }
  await chats.ensureChatHistory(session);
  const task = captureTask(
    text.split("\n").find((line) => line.trim() && !line.startsWith("---")) ?? "Spec update",
    run.turns + 1,
    ports.projects.current.state.workspace?.dir ?? null,
  );
  session.tasks.push(task);
  try {
    await chats.saveChat(session);
    await chats.continueChat(session, text, mailSender(), delivered, task.id);
    return true;
  } catch (cause) {
    session.tasks = session.tasks.filter((entry) => entry !== task);
    chats.persistChatSoon(session);
    throw cause;
  }
}
