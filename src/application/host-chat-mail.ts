import { isOwnerAddress } from "../bridge/index.js";
import { mailSender, type PromptSender } from "../core/index.js";
import type { ChatSession } from "./conversation-coordinator.js";
import type { HostChatsPorts } from "./host-chats.js";
import { chatTurn } from "./mail/chat-mail.js";
import type { MailRecord } from "./mailbox-store.js";
import { captureTask } from "./task-context.js";

/** What sending a chat its mail takes from the project chats that own it. */
export interface ChatMailHost {
  sendTask(
    session: ChatSession,
    text: string,
    origin: PromptSender | undefined,
    taskId: string | null,
    deliveredText: string | undefined,
  ): Promise<{ dispatched: Promise<boolean> }>;
  ensureChatHistory(session: ChatSession): Promise<void>;
  saveChat(session: ChatSession): Promise<unknown>;
  persistChatSoon(session: ChatSession): void;
  continueChat(
    session: ChatSession,
    text: string,
    origin: PromptSender | undefined,
    deliveredText: string | undefined,
    taskId: string,
  ): Promise<unknown>;
}

type Ports = Pick<HostChatsPorts, "projects" | "exclusive" | "activePrompts" | "changed">;

/**
 * What a chat's turn carries for the batch its mailbox took: one route's mail as that route sent
 * it before the mailbox, with its own text and sender (REQ-2.1 to REQ-2.3); any other batch as
 * the mailbox's, labelled with its senders, with `delivered` as what the agent is sent.
 */
function mailTurn(
  ports: Ports,
  session: ChatSession,
  text: string,
  delivered: string,
): { text: string; delivered: string | undefined; sender: PromptSender | undefined } {
  let rows: MailRecord[] = [];
  try {
    rows = ports.projects.current.state.conversations
      .chatMail()
      .open(session)
      .filter((row) => row.state === "in_turn");
  } catch {
    rows = [];
  }
  const to = rows[0]?.to;
  const prompts = ports.activePrompts();
  const template = (id: string) => {
    const found: unknown = prompts[id as keyof typeof prompts];
    return typeof found === "string" ? found : undefined;
  };
  const turn =
    to && isOwnerAddress(to)
      ? chatTurn(rows, to, { template, taskId: session.mailTask })
      : undefined;
  return turn
    ? { text: turn.text, delivered: undefined, sender: turn.sender }
    : { text, delivered, sender: mailSender() };
}

/**
 * Sends a chat one batch of its mail as an automatic turn: `label` and the batch are what the
 * transcript shows, the batch alone is what the agent is sent. A saved chat with no live session
 * is taken up again for it, as a person's message would. False when the chat did not take it.
 */
export async function sendChatMail(
  chats: ChatMailHost,
  ports: Ports,
  session: ChatSession,
  label: string,
  batch: string,
): Promise<boolean> {
  // The turn is started under the controller lock, but the lock is never held until the agent has
  // it: a long chat first waits for a context handoff, which a model takes minutes to write, and
  // every other chat must open meanwhile. `mailDelivering` keeps this chat's own mail in order.
  const { dispatched } = await ports.exclusive(async () => {
    const run = session.run;
    if (!run) throw new Error("This chat has no session to take up.");
    const { text, delivered, sender } = mailTurn(ports, session, `${label}\n\n${batch}`, batch);
    if (session.chat && !session.restored) {
      // Worker results in the batch keep their originating task (`ChatSession.mailTask`).
      const taskId = session.mailTask ?? null;
      const receipt = await chats.sendTask(session, text, sender, taskId, delivered);
      // Attach a handler before releasing the controller queue.
      void receipt.dispatched.catch(() => {});
      return receipt;
    }
    await chats.ensureChatHistory(session);
    const task = captureTask(
      text.split("\n").find((line) => line.trim() && !line.startsWith("---")) ?? "Mail",
      run.turns + 1,
      ports.projects.current.state.workspace?.dir ?? null,
    );
    session.tasks.push(task);
    try {
      await chats.saveChat(session);
      await chats.continueChat(session, text, sender, delivered, task.id);
    } catch (cause) {
      session.tasks = session.tasks.filter((entry) => entry !== task);
      chats.persistChatSoon(session);
      throw cause;
    }
    session.updatesPaused = false;
    return { dispatched: Promise.resolve(true) };
  });
  const taken = await dispatched;
  if (taken) ports.changed();
  return taken;
}
