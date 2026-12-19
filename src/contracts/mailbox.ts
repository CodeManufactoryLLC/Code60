import { z } from "zod";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * Conversation mailboxes: one lasting mailbox per conversation, one message format, and the limits
 * a mailbox is held to. This file is the contract only; the store and the delivery scheduler read
 * it.
 *
 * A mailbox address names one conversation:
 *
 * - `relay`: Relay.
 * - `assistant:<id>`: a Custom Assistant.
 * - `chat:<runId>`: a project chat.
 * - `spec:<specId>`: that spec's Work Owner.
 * - `worker:<runId>`: a worker.
 *
 * The first four are the owner addresses of Agent Comms Part 2 (`OwnerAddress`), written in the
 * same form; once Part 2 is merged, build them from its contract instead of repeating the pattern
 * here.
 *
 * Two more forms name a sender that is not a conversation: `workflow:<id>` and `code60`. They can
 * send mail but have no mailbox, so they are never a `to` address.
 */
const ID = "[A-Za-z0-9][A-Za-z0-9._-]{0,127}";
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const ADDRESS_PATTERN = new RegExp(
  `^(?:relay|assistant:${ID}|chat:${ID}|spec:${UUID}|worker:${ID})$`,
);
const SENDER_ONLY_PATTERN = new RegExp(`^(?:code60|workflow:${UUID})$`);
/** Longest address text: the longest prefix and a full id. */
const ADDRESS_LIMIT = 140;

/** A conversation that has a mailbox. */
export type MailAddress =
  | "relay"
  | `assistant:${string}`
  | `chat:${string}`
  | `spec:${string}`
  | `worker:${string}`;

/** Who a message is from: a conversation, a workflow, or Code60 itself. */
export type MailSender = MailAddress | `workflow:${string}` | "code60";

const ADDRESS_MESSAGE =
  "A mailbox address must be relay, assistant:<id>, chat:<runId>, spec:<specId> or worker:<runId>";
const SENDER_MESSAGE =
  "A mail sender must be relay, assistant:<id>, chat:<runId>, spec:<specId>, worker:<runId>, workflow:<id> or code60";

const isAddress = (value: unknown): value is MailAddress =>
  typeof value === "string" && value.length <= ADDRESS_LIMIT && ADDRESS_PATTERN.test(value);

export const mailAddressSchema = z.custom<MailAddress>(isAddress, { message: ADDRESS_MESSAGE });

export const mailSenderSchema = z.custom<MailSender>(
  (value) =>
    isAddress(value) ||
    (typeof value === "string" && value.length <= ADDRESS_LIMIT && SENDER_ONLY_PATTERN.test(value)),
  { message: SENDER_MESSAGE },
);

export type ParsedMailAddress =
  | { kind: "relay" }
  | { kind: "assistant"; id: string }
  | { kind: "chat"; runId: string }
  | { kind: "spec"; specId: string }
  | { kind: "worker"; runId: string }
  | { kind: "workflow"; workflowId: string }
  | { kind: "code60" };

/** The kinds that are conversations, and so have a mailbox. */
export type ParsedMailbox = Exclude<ParsedMailAddress, { kind: "workflow" | "code60" }>;

/** Whether a parsed address names a conversation with a mailbox, not a sender-only form. */
export function hasMailbox(address: ParsedMailAddress): address is ParsedMailbox {
  return address.kind !== "workflow" && address.kind !== "code60";
}

/** Whether a text is the address of a mailbox. A sender-only form is not. */
export function isMailAddress(address: string): address is MailAddress {
  return isAddress(address);
}

/**
 * Splits an address into its kind and id. Reads every form a message's `from` can hold, the
 * sender-only ones included; check {@link hasMailbox} before treating the result as a mailbox.
 * Throws on anything else.
 */
export function parseMailAddress(address: string): ParsedMailAddress {
  const valid = mailSenderSchema.safeParse(address, { jitless: true });
  if (!valid.success) throw new Error(SENDER_MESSAGE);
  if (address === "relay" || address === "code60") return { kind: address };
  const colon = address.indexOf(":");
  const kind = address.slice(0, colon);
  const id = address.slice(colon + 1);
  if (kind === "assistant") return { kind, id };
  if (kind === "chat" || kind === "worker") return { kind, runId: id };
  if (kind === "spec") return { kind, specId: id };
  return { kind: "workflow", workflowId: id };
}

/** Builds the address text for a parsed mailbox. Throws when the id does not fit the form. */
export function formatMailAddress(address: ParsedMailbox): MailAddress;
/** Builds the address text for any parsed sender. Throws when the id does not fit the form. */
export function formatMailAddress(address: ParsedMailAddress): MailSender;
export function formatMailAddress(address: ParsedMailAddress): MailSender {
  const text = addressText(address);
  const valid = mailSenderSchema.safeParse(text, { jitless: true });
  if (!valid.success) throw new Error(SENDER_MESSAGE);
  return valid.data;
}

function addressText(address: ParsedMailAddress): string {
  switch (address.kind) {
    case "relay":
    case "code60":
      return address.kind;
    case "assistant":
      return `assistant:${address.id}`;
    case "chat":
    case "worker":
      return `${address.kind}:${address.runId}`;
    case "spec":
      return `spec:${address.specId}`;
    case "workflow":
      return `workflow:${address.workflowId}`;
  }
}

/**
 * The limits a mailbox is held to; a post that would pass one is refused. `text` is the longest
 * message text in characters; `waiting` and `bytes` bound one mailbox's undelivered messages and
 * its stored text; `batch` is the most messages one turn is sent. A failed delivery is tried again
 * `tries` times at most, waiting `firstDelayMs` and then twice as long each time up to
 * `maxDelayMs`. Finished messages are kept `keepDays` days, `keepFinished` per mailbox at most.
 */
export const MAILBOX_LIMITS = {
  text: 32_000,
  waiting: 500,
  bytes: 4 * 1024 * 1024,
  batch: 20,
  tries: 6,
  firstDelayMs: 5_000,
  maxDelayMs: 300_000,
  keepDays: 7,
  keepFinished: 1_000,
} as const;

/** Stamped in the mailbox store's `code60_meta` table as `mailbox:format`. */
export const MAILBOX_STORE_FORMAT = 1;

export const mailKindSchema = z.enum(["request", "question", "notice", "result"], {
  error: "A message's kind must be request, question, notice or result",
});
export type MailKind = z.infer<typeof mailKindSchema>;

/**
 * Whether the receiver may act on a message's text (`act`) or is shown it as untrusted data
 * (`data`). The code path that posts a message sets the mark; nothing reads it from the text.
 */
export const mailTrustSchema = z.enum(["act", "data"], {
  error: "A message's trust mark must be act or data",
});
export type MailTrust = z.infer<typeof mailTrustSchema>;

/**
 * The mark a message carries after it is passed on with `passed`: a `data` mark stays `data`
 * whatever the step asks for, so a mark can be lowered on the way and never raised.
 */
export function passedTrust(original: MailTrust, passed: MailTrust): MailTrust {
  return original === "act" && passed === "act" ? "act" : "data";
}

const TEXT_MESSAGE = `A message needs text of at most ${MAILBOX_LIMITS.text} characters`;
const KEY_MESSAGE = "A sender key must be 1 to 200 printable characters";

/** One message, in the one format every mailbox holds. */
export const mailMessageSchema = z.strictObject({
  /** Set by the store when it accepts the message. */
  id: z.uuid({ error: "A message id must be a UUID" }),
  from: mailSenderSchema,
  to: mailAddressSchema,
  kind: mailKindSchema,
  /** The id of the message this one replies to. */
  replyTo: z.uuid({ error: "A reply id must be a UUID" }).optional(),
  trust: mailTrustSchema,
  text: z
    .string({ error: TEXT_MESSAGE })
    .max(MAILBOX_LIMITS.text, TEXT_MESSAGE)
    .refine((text) => text.trim() !== "" && !text.includes("\0"), TEXT_MESSAGE),
  acceptedAt: z.iso.datetime({ error: "A message needs the time it was accepted" }),
  /**
   * Internal: a key the sender chose, so that posting the same message again while the first is
   * still open gives the first one back instead of a second copy.
   */
  key: z
    .string({ error: KEY_MESSAGE })
    .min(1, KEY_MESSAGE)
    .max(200, KEY_MESSAGE)
    .refine(
      (key) => [...key].every((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127),
      KEY_MESSAGE,
    )
    .optional(),
});
export type MailMessage = z.infer<typeof mailMessageSchema>;

/**
 * Where a message stands: `waiting` for its receiver's next free turn, `in_turn` while the turn
 * that carries it runs, `delivered` once that turn ended, `settled` once it was answered or
 * withdrawn, and `escalated` once it was passed to the next owner instead.
 */
export const mailStateSchema = z.enum(["waiting", "in_turn", "delivered", "settled", "escalated"]);
export type MailState = z.infer<typeof mailStateSchema>;
