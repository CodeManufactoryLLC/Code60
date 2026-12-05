import { z } from "zod";

const relayMessageReadSchema = z.strictObject({
  conversationId: z.string().uuid(),
  source: z.string().uuid(),
  cursor: z.string().uuid().optional(),
});
export type RelayMessageRead = z.infer<typeof relayMessageReadSchema>;
export interface RelayMessageSource {
  text: string;
  cursor: string | null;
}
export function parseRelayMessageRead(value: unknown): RelayMessageRead {
  const result = relayMessageReadSchema.safeParse(value, { jitless: true });
  if (!result.success) throw new Error("Invalid Relay source request");
  return result.data;
}

/** Messages one scroll-back page reads from Relay's saved conversation. */
export const RELAY_HISTORY_PAGE_SIZE = 50;
/** Saved messages the live conversation scrolls back through before it stops loading. */
export const RELAY_HISTORY_DISPLAY_LIMIT = 500;

const relayHistoryReadSchema = z.strictObject({
  conversationId: z.string().uuid(),
  /** An opaque cursor from the previous page; null reads the page just before this connection. */
  before: z.string().uuid().nullable(),
});
export type RelayHistoryRead = z.infer<typeof relayHistoryReadSchema>;
export interface RelayHistoryMessage {
  id: string;
  role: "human" | "assistant" | "activity";
  at: string;
  text: string;
  /** Only the newest part of an oversized message; the original stays on disk. */
  partial?: boolean;
}
export interface RelayHistoryPage {
  /** Oldest first, all saved before the current connection's live conversation. */
  messages: RelayHistoryMessage[];
  /** Reads the next older page; null once the start of the saved conversation is reached. */
  cursor: string | null;
  /** History saving failed at some point, so messages may be missing. */
  incomplete: boolean;
  /** The saved conversation could not be read further back. */
  damaged: boolean;
}
export function parseRelayHistoryRead(value: unknown): RelayHistoryRead {
  const result = relayHistoryReadSchema.safeParse(value, { jitless: true });
  if (!result.success) throw new Error("Invalid Relay history request");
  return result.data;
}
