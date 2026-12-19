import {
  type AgentAddress,
  formatAddress,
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
 * A Factory line gate's request to write a spec's next step, as the re-check its mail is saved
 * with: still current while the stage's gate is the system's and the spec is at `revision`.
 */
export interface SpecGateCheck {
  specId: string;
  stage: string;
  revision: number;
}

const GATE_KEY = "gate:";
const DECISION_KEY = "decision:";

/** The sender key a gate request is posted with: its re-check, saved with the mail as data. */
export const specGateKey = ({ specId, stage, revision }: SpecGateCheck): string =>
  `${GATE_KEY}${specId}:${stage}:${revision}`;

/** The re-check a gate request's mail was saved with; undefined for any other mail. */
export function specGateCheck(
  row: Pick<MailRecord, "from" | "to" | "key">,
): SpecGateCheck | undefined {
  if (row.from !== "code60" || !row.key?.startsWith(GATE_KEY)) return undefined;
  const [specId, stage, revision, ...rest] = row.key.slice(GATE_KEY.length).split(":");
  const number = Number(revision);
  if (!specId || !stage || rest.length > 0 || row.to !== `spec:${specId}`) return undefined;
  return Number.isSafeInteger(number) ? { specId, stage, revision: number } : undefined;
}

/** The sender key a build decision is posted with, so it is withdrawn once it is settled. */
export const specDecisionKey = (decisionId: string): string => `${DECISION_KEY}${decisionId}`;

/** The decision a Work Owner's mail carries; undefined for any other mail. */
export function specDecisionOf(row: Pick<MailRecord, "from" | "key">): string | undefined {
  if (row.from !== "code60" || !row.key?.startsWith(DECISION_KEY)) return undefined;
  return row.key.slice(DECISION_KEY.length) || undefined;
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

/** The key prefixes of a Work Owner's own items, which mean something only to that Work Owner. */
const WORK_OWNER_KEYS = [GATE_KEY, DECISION_KEY, "note:", ...Object.values(AGENT_KEYS)];

/** A sender key for a Factory note, so it can be withdrawn later. */
export const specItemKey = (kind: "note", id: string): string => `${kind}:${id}`;

/**
 * Whether mail is one of a Work Owner's own items: a build decision, a gate request, a Factory
 * note, or a message or reply another agent sent it. Such mail is withdrawn, never passed to
 * Relay or the person, when the Work Owner cannot take it: the build's default applies, the gate
 * asks again later, and a message's record is offered again (`AgentMessages.requeue`).
 */
export function workOwnerItem(row: Pick<MailRecord, "from" | "to" | "key">): boolean {
  return (
    row.from === "code60" &&
    row.to.startsWith("spec:") &&
    WORK_OWNER_KEYS.some((prefix) => row.key?.startsWith(prefix))
  );
}
