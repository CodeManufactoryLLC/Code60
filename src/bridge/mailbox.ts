import { z } from "zod";
import {
  isMailAddress,
  type MailAddress,
  type MailKind,
  mailAddressSchema,
  parseValue,
} from "../contracts/index.js";

const mailboxReadSchema = z.strictObject({ address: mailAddressSchema });
export type MailboxReadRequest = z.infer<typeof mailboxReadSchema>;

export const parseMailboxRead = (value: unknown): MailboxReadRequest =>
  parseValue(mailboxReadSchema, value);

/** How much of a waiting message's text the person is shown. */
export const MAILBOX_PREVIEW_CHARACTERS = 200;

/** One message waiting for a conversation, as the person is shown it. */
export interface WaitingMail {
  id: string;
  /** The sender's name, as the person knows it. */
  sender: string;
  kind: MailKind;
  acceptedAt: string;
  /** Failed tries so far. */
  tries: number;
  /** Not sent before this time; absent when it goes at the conversation's next free turn. */
  nextTryAt?: string;
  /** True while the conversation's running turn carries it. */
  inTurn: boolean;
  /** The first {@link MAILBOX_PREVIEW_CHARACTERS} characters. */
  text: string;
}

/** How many messages wait for a conversation; absent on a snapshot entry when none do. */
export interface MailboxSummary {
  waiting: number;
}

/**
 * The mailboxes of one conversation as the snapshot lists it: Relay's, a Custom Assistant's, or a
 * project chat's own, with its spec's when it is a Work Owner.
 */
export function chatMailAddresses(chat: {
  customAgentId?: string | undefined;
  kind?: "relay" | "project" | undefined;
  spec?: { id?: string | undefined } | undefined;
  run: { id: string } | null;
}): MailAddress[] {
  const addresses = chat.customAgentId
    ? [`assistant:${chat.customAgentId}`]
    : chat.kind === "relay"
      ? ["relay"]
      : [
          ...(chat.spec?.id ? [`spec:${chat.spec.id}`] : []),
          ...(chat.run ? [`chat:${chat.run.id}`] : []),
        ];
  return addresses.filter(isMailAddress);
}

/** A worker's mailbox. */
export function workerMailAddresses(runId: string): MailAddress[] {
  return [`worker:${runId}`].filter(isMailAddress);
}

/** The snapshot field for these mailboxes: absent when nothing waits. */
export function mailboxSummary(
  counts: ReadonlyMap<string, number>,
  addresses: readonly MailAddress[],
): { mailbox?: MailboxSummary } {
  const waiting = addresses.reduce((sum, address) => sum + (counts.get(address) ?? 0), 0);
  return waiting ? { mailbox: { waiting } } : {};
}
