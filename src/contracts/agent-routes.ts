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
 * The address of one conversation: `relay` for the built-in Relay, `workstream:<id>` for the Work
 * Owner of that workstream, and `assistant:<id>` for an assistant in a workstream. Parsed, never
 * free text.
 */
export type AgentAddress =
  { type: "relay" } | { type: "workstream"; id: string } | { type: "assistant"; id: string };
export type AddressType = AgentAddress["type"];

export const ADDRESS_TYPES = [
  "relay",
  "workstream",
  "assistant",
] as const satisfies readonly AddressType[];

/** The address forms, as an error or a tool description names them. */
export const ADDRESS_FORMS = "relay, workstream:<id> or assistant:<id>";

const ID_ADDRESS =
  /^(workstream|assistant):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Parses an address. Throws an error that names the bad form. */
export function parseAddress(value: string): AgentAddress {
  if (typeof value !== "string") throw new Error(`An address is text: ${ADDRESS_FORMS}`);
  const text = value.trim();
  if (text === "relay") return { type: "relay" };
  const [, type, id] = ID_ADDRESS.exec(text) ?? [];
  if (id) return { type: type === "assistant" ? "assistant" : "workstream", id: id.toLowerCase() };
  const prefix = ["workstream", "assistant"].find((kind) => text.startsWith(`${kind}:`));
  if (prefix)
    throw new Error(
      `Unknown address ${JSON.stringify(text.slice(0, 80))}: ${prefix}: is followed by the ${prefix}'s id (a UUID)`,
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
 * An assistant in a workstream and its own Work Owner message one another; which workstream an
 * assistant is in, the host checks. A conversation with no address (a project chat that is not a
 * Work Owner, a Custom Assistant outside workstreams) can send nothing.
 *
 * Reply is not a row: any conversation may reply to a message it was sent, addressed to that
 * message's sender (`replyAllowed`).
 */
export const AGENT_ROUTES: readonly AgentRoute[] = [
  { from: "relay", to: "workstream", kinds: MESSAGE_KINDS },
  { from: "workstream", to: "relay", kinds: MESSAGE_KINDS },
  { from: "workstream", to: "workstream", kinds: MESSAGE_KINDS },
  { from: "assistant", to: "workstream", kinds: MESSAGE_KINDS },
  { from: "workstream", to: "assistant", kinds: MESSAGE_KINDS },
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
