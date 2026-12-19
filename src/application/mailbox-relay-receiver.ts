import type { MailAddress } from "../bridge/index.js";
import type { PromptSender } from "../core/index.js";
import type { MailReceiverResult } from "./mailbox.js";
import type { RelayService } from "./relay-service.js";

/** The part of a Relay or Custom Assistant conversation its mailbox uses. */
type RelayMailTarget = Pick<RelayService, "mailState" | "deliverMail">;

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
  /** Who the mail turn is sent as: automatic, labelled as mail, never as the person. */
  sender: PromptSender;
  systemTurns?: SystemTurns | undefined;
}

/**
 * The mailbox receiver of Relay (`relay`) or a Custom Assistant (`assistant:<id>`). Its mail goes
 * as one automatic turn after system briefs and before worker results, only when the conversation
 * is free. It is `unreachable` (a failed try) while a person's Stop holds the conversation, no
 * system turns are left today or escalation is off; any other address is `unwired`.
 */
export async function relayMailReceiver(
  deps: RelayMailDeps,
  address: MailAddress,
): Promise<MailReceiverResult> {
  if (address !== "relay" && !address.startsWith("assistant:")) return "unwired";
  const refused = deps.systemTurns?.refused();
  if (refused) return { unreachable: refused };
  const target = await deps.target(address);
  if (target === "gone" || "unreachable" in target) return target;
  const state = target.mailState();
  if (typeof state === "object") return state;
  return {
    free: () => target.mailState() === "free",
    deliver: async (text) => {
      const turn = await target.deliverMail(text, deps.sender);
      if (turn.accepted) deps.systemTurns?.used();
      return turn;
    },
  };
}
