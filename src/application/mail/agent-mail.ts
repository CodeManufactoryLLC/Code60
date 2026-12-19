import { parseAddress } from "../../bridge/index.js";
import { agentMessageSender, type PromptSender } from "../../core/index.js";
import type { MailRecord } from "../mailbox-store.js";

/**
 * Messages and replies one agent sends another (`code60_send`, `code60_reply`; Agent Comms Part
 * 4) in the lasting mailbox (Part 3, KB-ARCH-009). `AgentMessages` posts each record once, from
 * the sender's own address and with a key naming the record, so the mailbox gives the same row
 * back to a second post. The receiver takes each one as a turn of its own, rendered with its
 * catalogued `agent.message` or `agent.reply` wrapper and sent as that agent's words.
 */

/** Whether the mail is a first message or the reply to one. */
export type AgentMailKind = "message" | "reply";

const AGENT_KEY = "agent:";

/** The sender key an agent message or reply is posted with: its record's id. */
export const agentMailKey = (kind: AgentMailKind, recordId: string): string =>
  `${AGENT_KEY}${kind}:${recordId}`;

/**
 * The agent message a mail row carries, read from its sender and key; undefined for any other
 * mail. Only a conversation Code60 stamped as a messaging sender (Relay or a Work Owner) sends one.
 */
export function agentMail(
  row: Pick<MailRecord, "from" | "key">,
): { kind: AgentMailKind; recordId: string } | undefined {
  if (!row.key?.startsWith(AGENT_KEY)) return undefined;
  const [kind, recordId, ...rest] = row.key.slice(AGENT_KEY.length).split(":");
  if ((kind !== "message" && kind !== "reply") || !recordId || rest.length > 0) return undefined;
  try {
    parseAddress(row.from);
  } catch {
    return undefined;
  }
  return { kind, recordId };
}

/** An agent message's own turn: its wrapper's text, from the agent that sent it. */
export interface AgentTurn {
  text: string;
  sender: PromptSender;
}

/**
 * The turn for a batch the mailbox took, when it is one agent message or reply that no earlier
 * turn may have carried; undefined otherwise. Mail sent again after a restart goes as the
 * mailbox's own batch, which marks it as a possible repeat.
 */
export function agentTurn(rows: readonly MailRecord[]): AgentTurn | undefined {
  const [row] = rows;
  if (!row || rows.length !== 1 || row.repeat) return undefined;
  const mail = agentMail(row);
  if (!mail) return undefined;
  return { text: row.text, sender: agentMessageSender(parseAddress(row.from), mail.kind) };
}
