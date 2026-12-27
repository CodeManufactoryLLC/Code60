import {
  type AgentAddress,
  formatAddress,
  isDecisionAnswerText,
  MAIL_ROUTES,
  type MailRouteId,
  mailReceiver,
  type OwnerAddress,
  parseAddress,
  parseOwner,
} from "../../bridge/index.js";
import type { MailPost, MailRecord } from "../mailbox-store.js";

/**
 * Posts one automatic message to its receiver's lasting mailbox (Agent Comms Part 3,
 * KB-ARCH-009), from `code60`, with the kind and trust the route table names. Part 3's `Mailbox`
 * delivers it: at the conversation's next free turn, batched with other waiting mail, marked
 * delivered when that turn ends, tried again with a growing wait, and passed along the owner
 * chain to the person's Inbox when its tries are spent. The text is rendered by the route, as
 * before. A key makes the post repeatable: the same key while the first is open gives it back.
 * Throws when the route never goes to that kind of conversation, or the mailbox refused it.
 */
export function postAutomatic(
  route: MailRouteId,
  to: OwnerAddress,
  payload: { text: string; key?: string },
  mailbox: { post(post: MailPost): MailRecord },
): MailRecord {
  if (!mailReceiver(route, parseOwner(to).kind))
    throw new Error(`Route ${route} does not go to ${to}`);
  const { kind, trust } = MAIL_ROUTES[route];
  return mailbox.post({
    from: "code60",
    to,
    kind,
    trust,
    text: payload.text,
    ...(payload.key === undefined ? {} : { key: payload.key }),
  });
}

/**
 * Posts something a campaign tells one of its agents. An answer the person gave on a card goes as
 * their answer (`decision.answer`), ahead of what Code60 reports by itself; anything else is a
 * campaign update, which is information only. The text is Code60's own either way: no agent or
 * page writes what a campaign posts.
 */
export function postCampaign(
  to: OwnerAddress,
  payload: { text: string; key: string },
  mailbox: { post(post: MailPost): MailRecord },
): MailRecord {
  return isDecisionAnswerText(payload.text)
    ? postAutomatic(
        "decision.answer",
        to,
        { text: payload.text, key: `answer:${payload.key}` },
        mailbox,
      )
    : postAutomatic(
        "campaign.event",
        to,
        { text: payload.text, key: `campaign:${payload.key}` },
        mailbox,
      );
}

/** The routes of a message or reply between agents (`code60_send`, `code60_reply`). */
export type AgentMailRoute = "agent.message" | "agent.reply";

const AGENT_KEYS: Record<AgentMailRoute, string> = {
  "agent.message": "agent-message:",
  "agent.reply": "agent-reply:",
};

/**
 * The sender key a message between agents is posted with: its record's id, which a repeated post
 * of the same record finds again, and the address Code60 stamped as its sender, which the turn is
 * recorded from.
 */
export const agentMailKey = (route: AgentMailRoute, recordId: string, from: AgentAddress): string =>
  `${AGENT_KEYS[route]}${recordId}:${formatAddress(from)}`;

/** The message between agents a mail row carries; undefined for any other mail. */
export function agentMailOf(
  row: Pick<MailRecord, "from" | "key">,
): { route: AgentMailRoute; recordId: string; from: AgentAddress } | undefined {
  if (row.from !== "code60" || !row.key) return undefined;
  for (const route of Object.keys(AGENT_KEYS) as AgentMailRoute[]) {
    const prefix = AGENT_KEYS[route];
    if (!row.key.startsWith(prefix)) continue;
    const rest = row.key.slice(prefix.length);
    const split = rest.indexOf(":");
    if (split <= 0) return undefined;
    try {
      return { route, recordId: rest.slice(0, split), from: parseAddress(rest.slice(split + 1)) };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Whether mail is withdrawn, never passed to the person, when its conversation cannot take it: a
 * message or reply another agent sent a Work Owner, whose record is offered again
 * (`AgentMessages.requeue`), a brief, which is of no use later, and anything an earlier Code60 left
 * for a spec's chat.
 */
export function withdrawnWhenSpent(row: Pick<MailRecord, "from" | "to" | "key">): boolean {
  if (row.to.startsWith("spec:")) return true;
  return row.to.startsWith("chat:") && (!!agentMailOf(row) || isBriefMail(row));
}

/** How the sender key of a brief starts. Each request has its own: a delivered key is not sent again. */
export const BRIEF_MAIL = "brief:";

/**
 * A brief the person asked a Work Owner for. They asked, so it goes past the campaign's daily
 * limit and a chat they stopped earlier.
 */
export const isBriefMail = (row: Pick<MailRecord, "from" | "key">): boolean =>
  row.from === "code60" && !!row.key?.startsWith(BRIEF_MAIL);
