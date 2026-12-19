import {
  MAIL_ROUTES,
  type MailRouteId,
  mailReceiver,
  type OwnerAddress,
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
