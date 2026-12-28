/**
 * Who may message whom. Conversations are named by address, a message has a kind, and
 * `AGENT_ROUTES` is the one table that says which sender may send which kinds to which receiver.
 * No role filter, tool handler or sender check holds a messaging rule of its own: they ask
 * `routeAllows`.
 *
 * Pure data and functions. This file must not construct Zod schemas (see `prompt-catalog.ts`).
 */

/** request: do something and reply; question: answer and reply; notice: for information only. */
export const MESSAGE_KINDS = ["request", "question", "notice"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const isMessageKind = (value: unknown): value is MessageKind =>
  (MESSAGE_KINDS as readonly unknown[]).includes(value);

/**
 * The address of one conversation: `relay` for the built-in Relay, `campaign:<id>` for the Work
 * Owner of that campaign, `assistant:<id>` for an assistant in a campaign and `side:<id>` for a
 * side chat in one. Parsed, never free text.
 */
export type AgentAddress =
  | { type: "relay" }
  | { type: "campaign"; id: string }
  | { type: "assistant"; id: string }
  | { type: "side"; id: string };
export type AddressType = AgentAddress["type"];

export const ADDRESS_TYPES = [
  "relay",
  "campaign",
  "assistant",
  "side",
] as const satisfies readonly AddressType[];

/** The address forms, as an error or a tool description names them. */
export const ADDRESS_FORMS = "relay, campaign:<id>, assistant:<id> or side:<id>";

/** What the id after each prefix is the id of, as an error names it. */
const ID_OWNERS = { campaign: "campaign", assistant: "assistant", side: "side chat" } as const;
type IdPrefix = keyof typeof ID_OWNERS;

const ID_ADDRESS =
  /^(campaign|assistant|side):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Parses an address. Throws an error that names the bad form. */
export function parseAddress(value: string): AgentAddress {
  if (typeof value !== "string") throw new Error(`An address is text: ${ADDRESS_FORMS}`);
  const text = value.trim();
  if (text === "relay") return { type: "relay" };
  const [, type, id] = ID_ADDRESS.exec(text) ?? [];
  if (id) return { type: type?.toLowerCase() as IdPrefix, id: id.toLowerCase() };
  const prefix = (Object.keys(ID_OWNERS) as IdPrefix[]).find((kind) => text.startsWith(`${kind}:`));
  if (prefix)
    throw new Error(
      `Unknown address ${JSON.stringify(text.slice(0, 80))}: ${prefix}: is followed by the ${ID_OWNERS[prefix]}'s id (a UUID)`,
    );
  throw new Error(`Unknown address ${JSON.stringify(text.slice(0, 80))}: use ${ADDRESS_FORMS}`);
}

export function formatAddress(address: AgentAddress): string {
  return address.type === "relay" ? "relay" : `${address.type}:${address.id}`;
}

export interface AgentRoute {
  from: AddressType;
  to: AddressType;
  kinds: readonly MessageKind[];
}

/**
 * Relay and Work Owners can contact one another directly. The host stamps the sender and resolves
 * the recipient.
 *
 * An assistant in a campaign and its own Work Owner message one another; which campaign an
 * assistant is in, the host checks. A conversation with no address (a project chat that is not a
 * Work Owner, a Custom Assistant outside campaigns) can send nothing.
 *
 * A side chat in a campaign and its own Work Owner message one another too, and a side chat
 * reaches no one else.
 *
 * Reply is not a row: any conversation may reply to a message it was sent, addressed to that
 * message's sender (`replyAllowed`).
 */
export const AGENT_ROUTES: readonly AgentRoute[] = [
  { from: "relay", to: "campaign", kinds: MESSAGE_KINDS },
  { from: "campaign", to: "relay", kinds: MESSAGE_KINDS },
  { from: "campaign", to: "campaign", kinds: MESSAGE_KINDS },
  { from: "assistant", to: "campaign", kinds: MESSAGE_KINDS },
  { from: "campaign", to: "assistant", kinds: MESSAGE_KINDS },
  { from: "side", to: "campaign", kinds: MESSAGE_KINDS },
  { from: "campaign", to: "side", kinds: MESSAGE_KINDS },
];

/** Whether the route table lets `from` send a message of `kind` to `to`. */
export function routeAllows(from: AddressType, to: AddressType, kind: MessageKind): boolean {
  return AGENT_ROUTES.some(
    (route) => route.from === from && route.to === to && route.kinds.includes(kind),
  );
}

const sameAddress = (a: AgentAddress, b: AgentAddress): boolean =>
  formatAddress(a) === formatAddress(b);

/**
 * Whether `replier` may reply to a message: only its receiver may, and the reply goes to its
 * sender. This holds for every address type, whatever the send routes are.
 */
export function replyAllowed(
  replier: AgentAddress,
  message: { from: AgentAddress; to: AgentAddress },
): boolean {
  return sameAddress(replier, message.to);
}
