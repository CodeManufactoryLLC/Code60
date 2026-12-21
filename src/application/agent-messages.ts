import { randomUUID } from "node:crypto";
import {
  type AgentAddress,
  COMMS_LIMITS,
  COMMS_UNTRUSTED_NOTICE,
  type CommsDelivery,
  type CommsReplyResult,
  type CommsSendResult,
  type CommsToolArgs,
  formatAddress,
  isMailAddress,
  type MailAddress,
  parseAddress,
  renderAgentMessage,
  renderAgentReply,
  replyAllowed,
  routeAllows,
  type SpecChatOpenRequest,
} from "../bridge/index.js";
import { type AgentMailRoute, agentMailKey, postAutomatic } from "./mail/post.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import type { AgentMessageRecord, AgentMessageStore } from "./plugins/index.js";
import type { SpecChats } from "./spec-chats.js";

/**
 * The conversation that calls a messaging tool, as Code60 knows it from its own state: the
 * built-in Relay, a Custom Assistant, or a project chat with the spec it owns when it is a Work
 * Owner. Never built from a tool's arguments or from message text.
 */
export type AgentCaller =
  | { type: "relay" }
  | { type: "assistant" }
  | { type: "chat"; specId?: string | undefined };

/** The caller's address. A conversation without one can send nothing and is sent nothing. */
function addressOf(caller: AgentCaller): AgentAddress | undefined {
  if (caller.type === "relay") return { type: "relay" };
  if (caller.type === "chat" && caller.specId) return { type: "spec", specId: caller.specId };
  return undefined;
}

/** What the service needs from the application host. */
export interface AgentMessagesPorts {
  /** The records in the connected database. Throws when none is connected. */
  store(): AgentMessageStore;
  /** The folder Code60 knows the open project at `folder` by, or undefined when it is not open. */
  project(folder: string): Promise<string | undefined>;
  /** Whether the spec exists in that project. */
  specExists(project: string, specId: string): boolean | Promise<boolean>;
  /**
   * Runs `operation` on the Work Owners of the open project, in that project's scope. Undefined
   * when the project is not open, so its Work Owners can take nothing now.
   */
  specChats<T>(
    project: string,
    operation: (chats: SpecChats) => Promise<T>,
  ): Promise<T | undefined>;
  /**
   * The conversations' lasting mailboxes (KB-ARCH-009), which deliver every message and reply at
   * its receiver's next free turn. `post` throws why the mailbox refused it.
   */
  mail: {
    post(post: MailPost): MailRecord;
    list(address: MailAddress): MailRecord[];
  };
  /** Whether the built-in Relay is idle with nothing waiting, so a message is its next turn. */
  relayFree(): boolean;
  now?(): number;
  changed?(): void;
}

const NOT_YOURS =
  "No message with that id was sent to this conversation, so nothing was delivered. Reply only to a message you were sent, with the id it arrived with.";

/**
 * Messages between agents (`code60_send`, `code60_reply`). Code60 stamps the sender from its own
 * state, asks the route table before anything else, writes the record and only then posts it to
 * the receiver's mailbox (`agent.message`, `agent.reply`), which delivers it at the receiver's
 * next free turn. A message is never delivered without a record. The mail's sender key names the
 * record, so a record posted again while its mail is open or delivered is not sent twice; the
 * record is marked delivered once its mail is, and a record whose mail was withdrawn or spent is
 * posted again by `requeue`.
 */
export class AgentMessages {
  private requeueing: Promise<void> | undefined;

  constructor(private readonly ports: AgentMessagesPorts) {}

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  /**
   * `code60_send`. `project` is the folder of the project the receiver's spec is in: a chat's own
   * project, or the one Relay named. Refuses, with nothing recorded or delivered, a send no route
   * allows and a spec the project does not have.
   */
  async send(
    caller: AgentCaller,
    project: string,
    args: CommsToolArgs<"code60_send">,
  ): Promise<CommsSendResult> {
    const from = addressOf(caller);
    const to = args.address;
    if (
      !from ||
      formatAddress(from) === formatAddress(to) ||
      !routeAllows(from.type, to.type, args.kind)
    )
      throw new Error(
        `The route is not open: ${from ? formatAddress(from) : "this conversation"} may not send a ${args.kind} to ${formatAddress(to)}. Nothing was sent. Relay and Work Owners can message one another within this project.`,
      );
    const store = this.ports.store();
    const sender = formatAddress(from);
    if (
      args.kind !== "notice" &&
      store.openFor(sender).filter((record) => record.from === sender).length >= COMMS_LIMITS.open
    )
      throw new Error(
        `${COMMS_LIMITS.open} of your requests and questions still wait for a reply, which is the limit. Nothing was sent. Wait for replies before you send another.`,
      );
    const folder = (await this.ports.project(project)) ?? project;
    if (to.type === "spec") {
      const known = await this.ports.specExists(folder, to.specId);
      if (!known)
        throw new Error(
          `No spec with the id ${to.specId} exists in this project, so nothing was sent. Take a spec's id from code60_list_specs or code60_factory_status.`,
        );
      // The Work Owner is started or reopened before the message is recorded and queued.
      const opened = await this.ports.specChats(folder, async (chats) => {
        await chats.open(to.specId);
        return true;
      });
      if (!opened)
        throw new Error("That project is not open, so its Work Owners can take no message now.");
    }
    const record = store.insert({
      id: randomUUID(),
      project: folder,
      from: sender,
      to: formatAddress(to),
      kind: args.kind,
      text: args.text,
      createdAt: this.now(),
    });
    const delivered = await this.deliver(record);
    // Records an earlier delivery left behind are offered again now.
    void this.requeue();
    this.ports.changed?.();
    return {
      untrusted: true,
      notice: COMMS_UNTRUSTED_NOTICE,
      messageId: record.id,
      address: record.to,
      delivered,
      next:
        args.kind === "notice"
          ? "A notice expects no reply. Go on with your work."
          : "The reply arrives later as a turn of its own that names this message id. Do not wait or poll for it: end your turn or go on with other work.",
    };
  }

  /**
   * `code60_reply`. Only the conversation a message was sent to may answer it, once; the reply
   * goes to that message's sender with the id and kind of the message it answers.
   */
  async reply(caller: AgentCaller, args: CommsToolArgs<"code60_reply">): Promise<CommsReplyResult> {
    const replier = addressOf(caller);
    const store = this.ports.store();
    const message = store.get(args.messageId);
    // An unknown id and another conversation's message read the same, so an id tells nothing.
    if (!replier || !message || message.repliesTo !== undefined) throw new Error(NOT_YOURS);
    if (!replyAllowed(replier, { from: parseAddress(message.from), to: parseAddress(message.to) }))
      throw new Error(NOT_YOURS);
    const answered = () =>
      new Error(
        "That message is already answered: a message takes one reply, and nothing more was delivered. Send a new message if there is more to say.",
      );
    if (message.answeredBy !== undefined) throw answered();
    const at = this.now();
    const record = store.insert({
      id: randomUUID(),
      project: message.project,
      from: message.to,
      to: message.from,
      kind: message.kind,
      text: args.text,
      repliesTo: message.id,
      createdAt: at,
    });
    // Nothing runs between the check above and here, so the one reply is this one.
    if (!store.markAnswered(message.id, record.id, at)) throw answered();
    const delivered = await this.deliver(record);
    // Records an earlier delivery left behind are offered again now.
    void this.requeue();
    this.ports.changed?.();
    return {
      untrusted: true,
      notice: COMMS_UNTRUSTED_NOTICE,
      messageId: record.id,
      answers: message.id,
      delivered,
      next: "The message is closed and its sender gets your reply as a turn of its own. Go on with your work.",
    };
  }

  /**
   * The requests and questions still waiting for a reply that the caller sent or was sent, oldest
   * first; in one project when `project` is given. None for a caller without an address.
   */
  openFor(caller: AgentCaller, project?: string): AgentMessageRecord[] {
    const address = addressOf(caller);
    if (!address) return [];
    this.refresh();
    return this.ports.store().openFor(formatAddress(address), project);
  }

  /**
   * The requests and questions sent to a spec's Work Owner that still wait for its reply, oldest
   * first and at most `COMMS_LIMITS.open`, as `code60_list_spec_chats` shows them. None when no
   * database is connected.
   */
  openRequests(specId: string): SpecChatOpenRequest[] {
    const address = formatAddress({ type: "spec", specId });
    let records: AgentMessageRecord[];
    try {
      this.refresh();
      records = this.ports.store().openFor(address);
    } catch {
      return [];
    }
    const now = this.now();
    return records
      .filter((record) => record.to === address)
      .slice(0, COMMS_LIMITS.open)
      .map((record) => ({
        messageId: record.id,
        kind: record.kind,
        ageSeconds: Math.max(0, Math.floor((now - record.createdAt) / 1000)),
      }));
  }

  /**
   * Posts again every record whose mail no turn took and that no longer waits in a mailbox: after
   * a restart, when a project opens, and after a delivery that failed. Records whose mail was
   * delivered are marked so first.
   */
  requeue(): Promise<void> {
    if (this.requeueing) return this.requeueing;
    const pass = this.offerUndelivered().finally(() => {
      if (this.requeueing === pass) this.requeueing = undefined;
    });
    this.requeueing = pass;
    return pass;
  }

  private async offerUndelivered(): Promise<void> {
    try {
      for (const record of this.refresh()) {
        // Mail delivered since `refresh` read it counts too, so it is never posted twice.
        if (this.mailOf(record, true)) continue;
        const to = parseAddress(record.to);
        // A spec deleted since is not given a new Work Owner for a message it cannot use.
        if (to.type === "spec" && !(await this.ports.specExists(record.project, to.specId)))
          continue;
        await this.deliver(record);
      }
    } catch {
      // No database is connected, or it closed: the records wait for the next call.
    }
  }

  /**
   * Marks delivered every record whose mail a turn took and ended, and gives back the records
   * still undelivered. A mailbox that cannot be read marks nothing.
   */
  private refresh(): AgentMessageRecord[] {
    const store = this.ports.store();
    const undelivered: AgentMessageRecord[] = [];
    let marked = false;
    for (const record of store.undelivered()) {
      const mail = this.mailOf(record, true);
      if (mail?.state === "delivered") {
        store.markDelivered(record.id, Date.parse(mail.finishedAt ?? "") || this.now());
        marked = true;
      } else undelivered.push(record);
    }
    if (marked) this.ports.changed?.();
    return undelivered;
  }

  /**
   * The record's mail, while it waits, is in a turn or (with `delivered`) was delivered;
   * undefined once it was withdrawn, passed on or never posted.
   */
  private mailOf(record: AgentMessageRecord, delivered = false): MailRecord | undefined {
    if (!isMailAddress(record.to)) return undefined;
    const key = agentMailKey(routeOf(record), record.id, parseAddress(record.from));
    let rows: MailRecord[];
    try {
      rows = this.ports.mail.list(record.to);
    } catch {
      return undefined;
    }
    return rows.find(
      (row) =>
        row.from === "code60" &&
        row.key === key &&
        (row.state === "waiting" ||
          row.state === "in_turn" ||
          (delivered && row.state === "delivered")),
    );
  }

  /**
   * Posts a written record to its receiver's mailbox, opening a Work Owner that is closed first.
   * Queued is also the answer when the mailbox cannot take it now: the record stays undelivered
   * and `requeue` posts it again.
   */
  private async deliver(record: AgentMessageRecord): Promise<CommsDelivery> {
    const from = parseAddress(record.from);
    const to = parseAddress(record.to);
    const route = routeOf(record);
    const text =
      record.repliesTo === undefined
        ? renderAgentMessage({ id: record.id, from, kind: record.kind, text: record.text })
        : renderAgentReply({
            id: record.id,
            from,
            kind: record.kind,
            text: record.text,
            answers: record.repliesTo,
          });
    const payload = { text, key: agentMailKey(route, record.id, from) };
    try {
      if (to.type === "relay") {
        const now = this.ports.relayFree();
        post(route, "relay", payload, this.ports.mail);
        return now ? "now" : "queued";
      }
      const delivery = await this.ports.specChats(record.project, async (chats) =>
        chats.agentMessage(await chats.open(to.specId), (mail) =>
          post(route, `spec:${to.specId}`, payload, mail),
        ),
      );
      return delivery ?? "queued";
    } catch {
      return "queued";
    }
  }
}

/** The mail route a record goes by: a reply's own, or a message's. */
const routeOf = (record: AgentMessageRecord): AgentMailRoute =>
  record.repliesTo === undefined ? "agent.message" : "agent.reply";

/** Posts a message or reply between agents, each route named as the route table names it. */
function post(
  route: AgentMailRoute,
  to: "relay" | `spec:${string}`,
  payload: { text: string; key: string },
  mail: { post(post: MailPost): MailRecord },
): MailRecord {
  return route === "agent.reply"
    ? postAutomatic("agent.reply", to, payload, mail)
    : postAutomatic("agent.message", to, payload, mail);
}
