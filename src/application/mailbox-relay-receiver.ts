import type { MailAddress } from "../bridge/index.js";
import type { PromptSender } from "../core/index.js";
import { relayMail } from "./mail/relay-mail.js";
import type { MailReceiverResult } from "./mailbox.js";
import type { MailRecord } from "./mailbox-store.js";
import type { RelayService } from "./relay-service.js";

/** The part of a Relay or Custom Assistant conversation its mailbox uses. */
type RelayMailTarget = Pick<RelayService, "mailState" | "deliverMail" | "mailChoice">;

/**
 * The turns Code60 may start in Relay or an assistant without a person asking: the switch that
 * allows them at all, and how many are left today. Mail turns are counted with the others.
 */
export interface SystemTurns {
  /** Why no such turn may start now (escalation is off, none are left today), or undefined. */
  refused(): string | undefined;
  /** One such turn started. */
  used(): void;
}

export interface RelayMailDeps {
  /** The conversation at `relay` or `assistant:<id>`; `gone` once it ended for good. */
  target(address: MailAddress): Promise<RelayMailTarget | "gone" | { unreachable: string }>;
  /** Who the mail turn of other conversations' mail is sent as: automatic, labelled as mail. */
  sender: PromptSender;
  systemTurns?: SystemTurns | undefined;
  /** The mail waiting at the address, so the conversation can choose its next turn. */
  waiting?(address: MailAddress): MailRecord[];
}

/**
 * The mailbox receiver of Relay (`relay`) or a Custom Assistant (`assistant:<id>`). The
 * conversation chooses each turn's mail (`RelayService.mailChoice`): its own automatic routes
 * (briefs first, then its plan and feedback, worker results, schedule runs, questions) as those
 * routes render them, and mail other conversations sent as one batch, only when it is free. Mail
 * from other conversations is `unreachable` (a failed try) while a person's Stop holds the
 * conversation, no system turns are left today or escalation is off, and only that mail is
 * counted as a system turn; Relay's own mail then waits with no try counted. Any other address
 * is `unwired`.
 */
export async function relayMailReceiver(
  deps: RelayMailDeps,
  address: MailAddress,
): Promise<MailReceiverResult> {
  if (address !== "relay" && !address.startsWith("assistant:")) return "unwired";
  const target = await deps.target(address);
  if (target === "gone") return target;
  // Only other conversations' mail takes the failed try; Relay's own waits for it.
  if ("unreachable" in target) {
    const waiting = deps.waiting?.(address) ?? [];
    return waiting.length
      ? {
          unreachable: target.unreachable,
          ids: waiting.filter((row) => !relayMail(row)).map((row) => row.id),
        }
      : target;
  }
  const refused = deps.systemTurns?.refused();
  const choice = target.mailChoice(deps.waiting?.(address) ?? [], refused);
  if ("unreachable" in choice) return choice;
  return {
    free: () => target.mailState() === "free",
    pick: (due) => {
      const next = target.mailChoice(due, deps.systemTurns?.refused());
      return "unreachable" in next ? [] : next.ids;
    },
    deliver: async (text) => {
      const turn = await target.deliverMail(text, deps.sender);
      if (turn.accepted && !turn.automatic) deps.systemTurns?.used();
      return { accepted: turn.accepted, ended: turn.ended };
    },
  };
}
