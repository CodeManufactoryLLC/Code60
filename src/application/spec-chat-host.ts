import type { PromptSender } from "../core/index.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { HostChatsPorts } from "./host-chats.js";
import { automaticSender } from "./host-messages.js";
import { SpecChats } from "./spec-chats.js";
import { captureTask } from "./task-context.js";

/** Who sends an automatic message to a chat: worker updates, a wake, or a spec chat's lane. */
export type AutomaticKind = Parameters<typeof automaticSender>[0];

/** What the spec chats take from the project chats that own them. */
export interface SpecChatHost {
  startChat(session: ChatSession): Promise<void>;
  sendAutomatic(session: ChatSession, text: string, taskId?: string, kind?: AutomaticKind): unknown;
  ensureChatHistory(session: ChatSession): Promise<void>;
  saveChat(session: ChatSession): Promise<unknown>;
  persistChatSoon(session: ChatSession): void;
  continueChat(
    session: ChatSession,
    text: string,
    origin: PromptSender,
    deliveredText: undefined,
    taskId: string,
  ): Promise<void>;
}

type Ports = Pick<
  HostChatsPorts,
  "projects" | "exclusive" | "database" | "activePrompts" | "changed"
>;

/** The project's spec chats, created and taken up through the project chats that own them. */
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
    resume: (session, text, kind) =>
      ports.exclusive(() => resumeSpecChat(chats, ports, session, text, kind)),
    save: async (session) => {
      await chats.saveChat(session);
    },
    changed: () => ports.changed(),
  });
  return specChats;
}

/**
 * Starts a chat for a spec that has none, as New chat does, but leaves the project's current
 * chat as it was: the person did not ask to look at it.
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
    throw new Error(session.chatError ?? "The spec's chat could not start.");
  }
  return session;
}

/**
 * Takes up a saved spec chat that has no live session, with an automatic message as its next
 * turn, as a person's message would. Its updates go on afterwards: the Factory needs it.
 */
async function resumeSpecChat(
  chats: SpecChatHost,
  ports: Ports,
  session: ChatSession,
  text: string,
  kind: AutomaticKind,
): Promise<void> {
  const run = session.run;
  if (!run) throw new Error("This spec chat has no session to take up.");
  if (session.chat && !session.restored) {
    await chats.sendAutomatic(session, text, undefined, kind);
    return;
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
    const template = ports.activePrompts()["worker.updates.project"];
    await chats.continueChat(
      session,
      text,
      automaticSender(kind, template, task.id),
      undefined,
      task.id,
    );
  } catch (cause) {
    session.tasks = session.tasks.filter((entry) => entry !== task);
    chats.persistChatSoon(session);
    throw cause;
  }
}
