import {
  isMailAddress,
  MAILBOX_LIMITS,
  type MailAddress,
  type MailSender,
  type parseMailAddress,
} from "../bridge/index.js";
import type { ChatMail, ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";
import { pickChatMail } from "./mail/chat-mail.js";
import type { MailReceiverResult } from "./mailbox.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";

/** A parsed `chat:<runId>` or `spec:<specId>` address. */
type ChatAddress = Extract<ReturnType<typeof parseMailAddress>, { kind: "chat" | "spec" }>;

/** An open project as the chat mailboxes need it: its chats, and whether it was closed. */
export interface ChatMailProject {
  closed: boolean;
  state: {
    conversations: Pick<
      ConversationCoordinator,
      "sessions" | "mailFree" | "deliverMail" | "specChats" | "worker"
    >;
  };
}

/** What the chat mailboxes take from the host: the open projects and the mail. */
export interface ChatMailPorts<Project extends ChatMailProject = ChatMailProject> {
  projects(): Project[];
  /** Runs an operation in one project's scope. */
  run<T>(project: Project, operation: () => T): T;
  list(address: MailAddress, states?: readonly MailRecord["state"][]): MailRecord[];
  post(post: MailPost): MailRecord;
  settle(target: string | { from: string; key: string }): unknown;
  kick(address: MailAddress): void;
  closed(address: MailAddress): Promise<void>;
  /** What the person calls a sender. */
  label(sender: MailSender): string;
  now?(): Date;
}

/** Given for a chat or Work Owner whose project is not loaded: a failed try, tried again later. */
export const PROJECT_NOT_OPEN = "project not open";

/** The line a batch of mail is labelled with in the chat: "Mail from Relay". */
export function mailLabel(senders: readonly string[]): string {
  const names = [...new Set(senders.map((name) => name.replace(/\s+/g, " ").trim()))];
  return `Mail from ${names.filter(Boolean).join(", ") || "Code60"}`;
}

/** The mailbox addresses that reach a chat: its own, and its spec's when it is a Work Owner. */
export function chatMailAddresses(session: Pick<ChatSession, "spec" | "run">): MailAddress[] {
  const addresses = [
    ...(session.spec?.id ? [`spec:${session.spec.id}`] : []),
    ...(session.run?.id ? [`chat:${session.run.id}`] : []),
  ];
  return addresses.filter(isMailAddress);
}

/**
 * Project chats and Work Owners as mail receivers. `spec:<id>` is that spec's Work Owner, opened
 * through `SpecChats.open` (reopened when it was closed, resumed when it is saved history);
 * `chat:<runId>` is the chat with that run among the open projects' chats. Each batch is one
 * automatic turn labelled "Mail from <sender>", never a message the person sent.
 */
export class ChatMailReceivers<Project extends ChatMailProject = ChatMailProject>
  implements ChatMail
{
  /** Chats that ended for good in this process: their mail is passed on, never sent. */
  private readonly gone = new Set<MailAddress>();

  constructor(private readonly ports: ChatMailPorts<Project>) {}

  /** What stands behind a `chat:` or `spec:` address right now. */
  async receiver(address: MailAddress, parsed: ChatAddress): Promise<MailReceiverResult> {
    if (this.gone.has(address)) return "gone";
    const found = this.find(parsed);
    // A chat's mailbox is known only while its project is loaded, so this is tried again.
    if (!found) return { unreachable: PROJECT_NOT_OPEN };
    const { project } = found;
    const conversations = project.state.conversations;
    const session =
      parsed.kind === "spec"
        ? await this.ports.run(project, () => conversations.specChats().open(parsed.specId))
        : found.session;
    return {
      free: () => !project.closed && conversations.mailFree(session),
      // The chat's routes rank and group its mail (REQ-3.1, REQ-3.2), even while it piles up.
      pick: (due) =>
        pickChatMail(
          due,
          parsed.kind === "spec" ? `spec:${parsed.specId}` : `chat:${parsed.runId}`,
          (runId) => conversations.worker(runId)?.taskId ?? undefined,
        ),
      deliver: (text) =>
        conversations.deliverMail(session, () =>
          this.ports.run(project, () =>
            conversations.specChats().mail(session, this.label(address), text),
          ),
        ),
    };
  }

  due(session: ChatSession): boolean {
    const now = (this.ports.now?.() ?? new Date()).getTime();
    try {
      // Any due message, not only the oldest: the chat picks past one in backoff. A spent
      // message is passed on by the same look.
      return chatMailAddresses(session).some((address) =>
        this.ports
          .list(address, ["waiting"])
          .some(
            (row) =>
              row.tries >= MAILBOX_LIMITS.tries ||
              !row.nextTryAt ||
              Date.parse(row.nextTryAt) <= now,
          ),
      );
    } catch {
      // A mailbox that cannot be read holds nothing back: the chat's other updates go on, and
      // the mailbox reports its own failure when it is next asked to send.
      return false;
    }
  }

  post(post: MailPost): MailRecord {
    return this.ports.post(post);
  }

  open(session: ChatSession): MailRecord[] {
    return chatMailAddresses(session).flatMap((address) =>
      this.ports.list(address, ["waiting", "in_turn"]),
    );
  }

  list(address: MailAddress, states?: readonly MailRecord["state"][]): MailRecord[] {
    return this.ports.list(address, states);
  }

  settle(target: string | { from: string; key: string }): void {
    this.ports.settle(target);
  }

  kick(session: ChatSession): void {
    for (const address of chatMailAddresses(session)) this.ports.kick(address);
  }

  /**
   * The chat was replaced or deleted. A Work Owner keeps its `spec:` mailbox, since that address
   * opens the spec's chat again; mail for the chat's own address is passed on.
   */
  closed(session: ChatSession): void {
    const id = session.run?.id;
    const address = id ? `chat:${id}` : undefined;
    if (!address || !isMailAddress(address)) return;
    this.gone.add(address);
    // The mailbox records a failure to pass mail on; the rows stay waiting for the next look.
    void this.ports.closed(address).catch(() => {});
  }

  private find(parsed: ChatAddress) {
    for (const project of this.ports.projects()) {
      if (project.closed) continue;
      const session = project.state.conversations.sessions.find((entry) =>
        parsed.kind === "spec" ? entry.spec?.id === parsed.specId : entry.run?.id === parsed.runId,
      );
      if (session) return { project, session };
    }
    return undefined;
  }

  /** The label of the batch a turn is about to carry: the senders of the mail it took. */
  private label(address: MailAddress): string {
    const rows = this.ports.list(address, ["in_turn"]);
    return mailLabel(rows.map((row) => this.ports.label(row.from)));
  }
}
