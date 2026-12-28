import { randomUUID } from "node:crypto";
import {
  type AgentAddress,
  COMMS_LIMITS,
  COMMS_UNTRUSTED_NOTICE,
  type CommsCampaignsResult,
  type CommsDelivery,
  type CommsReplyResult,
  type CommsSendResult,
  type CommsToolArgs,
  formatAddress,
  type MailAddress,
  type OwnerAddress,
  parseAddress,
  renderAgentMessage,
  renderAgentReply,
  replyAllowed,
  routeAllows,
} from "../bridge/index.js";
import { type AgentMailRoute, agentMailKey, postAutomatic } from "./mail/post.js";
import type { MailPost, MailRecord } from "./mailbox-store.js";
import type { ActiveCampaign, AgentMessageRecord, AgentMessageStore } from "./plugins/index.js";

/**
 * The conversation that calls a messaging tool, as Code60 knows it from its own state: the
 * built-in Relay, a Custom Assistant with the campaign it belongs to, a side chat of a campaign,
 * or a project chat with the campaign it leads when it is a Work Owner. Never built from a
 * tool's arguments or from message text.
 */
export type AgentCaller =
  | { type: "relay" }
  | { type: "assistant"; id: string; campaignId?: string | undefined }
  | { type: "side"; id: string; campaignId: string }
  | { type: "chat"; campaignId?: string | undefined };

/** The caller's address. A conversation without one can send nothing and is sent nothing. */
function addressOf(caller: AgentCaller): AgentAddress | undefined {
  if (caller.type === "relay") return { type: "relay" };
  if (caller.type === "chat" && caller.campaignId)
    return { type: "campaign", id: caller.campaignId };
  if (caller.type === "assistant" && caller.campaignId) return { type: "assistant", id: caller.id };
  if (caller.type === "side") return { type: "side", id: caller.id };
  return undefined;
}

/** A saved address; undefined for one an earlier Code60 wrote for a spec's chat. */
function savedAddress(value: string): AgentAddress | undefined {
  try {
    return parseAddress(value);
  } catch {
    return undefined;
  }
}

/** What the service needs from the application host. */
export interface AgentMessagesPorts {
  /** The records in the connected database. Throws when none is connected. */
  store(): AgentMessageStore;
  /** The campaigns that are not archived. */
  campaigns(): ActiveCampaign[];
  /** Opens a known project, so its Work Owners can take a message. */
  open(projectId: string): Promise<void>;
  /**
   * Runs `operation` with a Work Owner's mail address and mailbox, and whether its next turn is
   * free. Undefined when its project is not open or its chat has not started.
   */
  workOwner<T>(
    campaign: { project: string; id: string },
    operation: (to: OwnerAddress, mail: { post(post: MailPost): MailRecord }, free: boolean) => T,
  ): T | undefined;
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

const noSideChat = (id: string, verb: "sent" | "delivered") =>
  `No open side chat of your campaign has the id ${id}, so nothing was ${verb}. It may be archived or deleted.`;

/** The mailbox of an assistant or a side chat, which runs as an assistant's conversation does. */
const agentMailbox = (id: string): OwnerAddress => `assistant:${id}`;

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
  constructor(private readonly ports: AgentMessagesPorts) {}

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  /**
   * `code60_send`. `project` is the caller's own project, which a message to Relay is recorded
   * under. Refuses, with nothing recorded or delivered, a send no route allows and a campaign
   * that is unknown, archived or has no started Work Owner.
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
      !routeAllows(from.type, to.type, args.kind) ||
      // An assistant or a side chat reaches the Work Owner of its own campaign, never another's.
      ((caller.type === "assistant" || caller.type === "side") &&
        to.type === "campaign" &&
        to.id !== caller.campaignId)
    )
      throw new Error(
        `The route is not open: ${from ? formatAddress(from) : "this conversation"} may not send a ${args.kind} to ${formatAddress(to)}. Nothing was sent. Relay and Work Owners can message one another, and a Work Owner and its own assistants and side chats.`,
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
    let folder = project;
    if (to.type === "campaign") {
      const campaign = this.ports.campaigns().find(({ id }) => id === to.id);
      if (!campaign)
        throw new Error(
          `No open campaign has the id ${to.id}, so nothing was sent. It may be archived.`,
        );
      await this.ports.open(campaign.projectId);
      if (!this.ports.workOwner(campaign, () => true))
        throw new Error(
          `The Work Owner of "${campaign.title}" has not started, so nothing was sent. The person starts it by writing in the campaign.`,
        );
      folder = campaign.project;
    }
    if (to.type === "assistant") {
      const campaign = this.campaignWith(to.id);
      if (!campaign || from.type !== "campaign" || campaign.id !== from.id)
        throw new Error(
          `No assistant of your campaign has the id ${to.id}, so nothing was sent. It may be archived.`,
        );
      folder = campaign.project;
    }
    if (to.type === "side") {
      const campaign = this.campaignWith(to.id, true);
      if (!campaign || from.type !== "campaign" || campaign.id !== from.id)
        throw new Error(noSideChat(to.id, "sent"));
      folder = campaign.project;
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
    const delivered = this.deliver(record);
    // Records an earlier delivery left behind are offered again now.
    this.requeue();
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
    const from = savedAddress(message.from);
    const to = savedAddress(message.to);
    if (!from || !to || !replyAllowed(replier, { from, to })) throw new Error(NOT_YOURS);
    // A side chat that was archived or deleted since it asked takes no answer.
    if (from.type === "side" && !this.campaignWith(from.id, true))
      throw new Error(noSideChat(from.id, "delivered"));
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
    const delivered = this.deliver(record);
    // Records an earlier delivery left behind are offered again now.
    this.requeue();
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

  /** `code60_list_campaigns`: whom Relay can message, and what each still has to answer. */
  listCampaigns(): CommsCampaignsResult {
    this.refresh();
    const store = this.ports.store();
    const now = this.now();
    return {
      untrusted: true,
      notice: COMMS_UNTRUSTED_NOTICE,
      campaigns: this.ports.campaigns().map(({ id, title, project, working, pulls }) => {
        const address = formatAddress({ type: "campaign", id });
        const open = store
          .openFor(address)
          .filter((record) => record.to === address)
          .slice(0, COMMS_LIMITS.open)
          .map((record) => ({
            messageId: record.id,
            kind: record.kind,
            ageSeconds: Math.max(0, Math.floor((now - record.createdAt) / 1000)),
          }));
        const pullRequests = pulls
          .slice(0, COMMS_LIMITS.pullRequests)
          .map(({ number, title, base, state, updatedAt }) => ({
            number,
            title,
            base,
            state,
            readAt: updatedAt,
          }));
        return { address, title, project, working, open, pullRequests };
      }),
    };
  }

  /**
   * Posts again every record whose mail no turn took and that no longer waits in a mailbox: after
   * a restart, when a project opens, and after a delivery that failed. Records whose mail was
   * delivered are marked so first.
   */
  requeue(): void {
    try {
      for (const record of this.refresh()) {
        // Mail delivered since `refresh` read it counts too, so it is never posted twice.
        if (!this.mailOf(record, true)) this.deliver(record);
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
      // Sent to or by a spec's chat of an earlier Code60, which nothing can take any more.
      if (!savedAddress(record.to) || !savedAddress(record.from)) continue;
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
    const key = agentMailKey(routeOf(record), record.id, parseAddress(record.from));
    const to = parseAddress(record.to);
    let rows: MailRecord[];
    try {
      const address: MailAddress | undefined =
        to.type === "relay"
          ? "relay"
          : to.type !== "campaign"
            ? agentMailbox(to.id)
            : this.ports.workOwner(
                { project: this.projectOf(record, to.id), id: to.id },
                (at) => at,
              );
      rows = address ? this.ports.mail.list(address) : [];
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
   * The open campaign an assistant belongs to, or with `side` a side chat; undefined once either
   * is archived, and for an id of the other kind.
   */
  private campaignWith(agentId: string, side = false): ActiveCampaign | undefined {
    return this.ports
      .campaigns()
      .find(({ assistants }) =>
        assistants.some((agent) => agent.id === agentId && !!agent.side === side),
      );
  }

  /** A reply is recorded under its message's project, so a Work Owner's own is looked up. */
  private projectOf(record: AgentMessageRecord, id: string): string {
    return this.ports.campaigns().find((entry) => entry.id === id)?.project ?? record.project;
  }

  /**
   * Posts a written record to its receiver's mailbox. Queued is also the answer when the mailbox
   * cannot take it now: the record stays undelivered and `requeue` posts it again.
   */
  private deliver(record: AgentMessageRecord): CommsDelivery {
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
    const post = (address: OwnerAddress, mail: { post(post: MailPost): MailRecord }) =>
      record.repliesTo === undefined
        ? postAutomatic("agent.message", address, payload, mail)
        : postAutomatic("agent.reply", address, payload, mail);
    try {
      if (to.type === "relay") {
        const free = this.ports.relayFree();
        post("relay", this.ports.mail);
        return free ? "now" : "queued";
      }
      if (to.type === "assistant" || to.type === "side") {
        // Its mailbox opens an assistant or a side chat that is closed.
        if (this.campaignWith(to.id, to.type === "side"))
          post(agentMailbox(to.id), this.ports.mail);
        return "queued";
      }
      const campaign = this.ports.campaigns().find(({ id }) => id === to.id);
      // An archived campaign is not woken; its messages wait until it is opened again.
      if (!campaign) return "queued";
      const posted = this.ports.workOwner(campaign, (address, mail, free) => {
        post(address, mail);
        return free;
      });
      return posted ? "now" : "queued";
    } catch {
      return "queued";
    }
  }
}

/** The mail route a record goes by: a reply's own, or a message's. */
const routeOf = (record: AgentMessageRecord): AgentMailRoute =>
  record.repliesTo === undefined ? "agent.message" : "agent.reply";
