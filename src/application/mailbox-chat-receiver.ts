import {
  isMailAddress,
  MAILBOX_LIMITS,
  type MailAddress,
  type MailSender,
  type parseMailAddress,
  type ScheduleInbox,
} from "../bridge/index.js";
import type { ChatMail, ChatSession, ConversationCoordinator } from "./conversation-coordinator.js";
import {
  isScheduleRunMail,
  legacyScheduleMailKey,
  scheduleMailRuns,
} from "./conversation-schedules.js";
import { pickChatMail } from "./mail/chat-mail.js";
import { isBriefMail } from "./mail/post.js";
import type { MailReceiverResult } from "./mailbox.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";

/** A parsed `chat:<runId>` address. */
type ChatAddress = Extract<ReturnType<typeof parseMailAddress>, { kind: "chat" }>;

/** An open project as the chat mailboxes need it: its chats, and whether it was closed. */
export interface ChatMailProject {
  closed: boolean;
  state: {
    conversations: Pick<
      ConversationCoordinator,
      "sessions" | "mailFree" | "deliverMail" | "sendMail" | "worker"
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

/** Given for a chat whose project is not loaded: a failed try, tried again later. */
export const PROJECT_NOT_OPEN = "project not open";

/** The line a batch of mail is labelled with in the chat: "Mail from Relay". */
export function mailLabel(senders: readonly string[]): string {
  const names = [...new Set(senders.map((name) => name.replace(/\s+/g, " ").trim()))];
  return `Mail from ${names.filter(Boolean).join(", ") || "Code60"}`;
}

/** The mailbox addresses that reach a chat: its own, once it has started. */
export function chatMailAddresses(session: Pick<ChatSession, "run">): MailAddress[] {
  return (session.run?.id ? [`chat:${session.run.id}`] : []).filter(isMailAddress);
}

/**
 * Project chats, Work Owners included, as mail receivers. `chat:<runId>` is the chat with that run
 * among the open projects' chats. Each batch is one automatic turn labelled "Mail from <sender>",
 * never a message the person sent.
 */
export class ChatMailReceivers<Project extends ChatMailProject = ChatMailProject>
  implements ChatMail
{
  /** Chats that ended for good in this process: their mail is passed on, never sent. */
  private readonly gone = new Set<MailAddress>();

  constructor(private readonly ports: ChatMailPorts<Project>) {}

  /** What stands behind a `chat:` address right now. */
  async receiver(address: MailAddress, parsed: ChatAddress): Promise<MailReceiverResult> {
    if (this.gone.has(address)) return "gone";
    const found = this.find(parsed);
    // A chat's mailbox is known only while its project is loaded, so this is tried again.
    if (!found) return { unreachable: PROJECT_NOT_OPEN };
    const { project, session } = found;
    await this.dropStaleRuns(address, session);
    const conversations = project.state.conversations;
    return {
      free: () => !project.closed && conversations.mailFree(session),
      // The chat's routes rank and group its mail (REQ-3.1, REQ-3.2), even while it piles up.
      pick: (due) =>
        pickChatMail(
          due,
          `chat:${parsed.runId}`,
          (runId) => conversations.worker(runId)?.taskId ?? undefined,
          !!session.campaign,
        ),
      deliver: (text) =>
        conversations.deliverMail(session, () =>
          this.ports.run(project, () => conversations.sendMail(session, this.label(address), text)),
        ),
    };
  }

  /**
   * Asks the scheduler, right before delivery, whether each waiting `schedule.run` message still
   * carries only runs that wait: one with a run of a schedule paused or ended since is settled, so
   * it never goes, and the runs still due are posted again. Its runs are read from its key, never
   * its text. A message from an earlier Code60, whose key names no schedules, goes only when it
   * carries exactly the runs the scheduler has waiting; otherwise it is posted again from them.
   * When the scheduler cannot be asked, the mail goes as before.
   */
  private async dropStaleRuns(address: MailAddress, session: ChatSession): Promise<void> {
    const schedules = session.schedules;
    const rows = this.ports.list(address, ["waiting"]).filter(isScheduleRunMail);
    if (!schedules || !rows.length) return;
    let runs: ScheduleInbox["runs"];
    try {
      runs = (await schedules.inbox()).runs;
    } catch {
      return;
    }
    const waiting = new Set(runs.map((run) => run.scheduleId));
    const legacy = runs.length ? legacyScheduleMailKey(runs) : undefined;
    let dropped = false;
    for (const row of rows) {
      const carried = scheduleMailRuns(row.key);
      if (carried ? carried.every((id) => waiting.has(id)) : row.key === legacy) continue;
      this.ports.settle(row.id);
      dropped = true;
    }
    if (dropped) schedules.onDue?.();
  }

  asked(session: ChatSession): boolean {
    return this.waits(session, isBriefMail);
  }

  due(session: ChatSession): boolean {
    return this.waits(session, () => true);
  }

  private waits(session: ChatSession, wanted: (row: MailRecord) => boolean): boolean {
    const now = (this.ports.now?.() ?? new Date()).getTime();
    try {
      // Any due message, not only the oldest: the chat picks past one in backoff. A spent
      // message is passed on by the same look.
      return chatMailAddresses(session).some((address) =>
        this.ports
          .list(address, ["waiting"])
          .some(
            (row) =>
              wanted(row) &&
              (row.tries >= MAILBOX_LIMITS.tries ||
                !row.nextTryAt ||
                Date.parse(row.nextTryAt) <= now),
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

  /** The chat was replaced or deleted: mail for its address is passed on. */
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
      const session = project.state.conversations.sessions.find(
        (entry) => entry.run?.id === parsed.runId,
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
