import { type PromptSender, type PromptTemplates, renderPrompt } from "../contracts/index.js";
import { personButtonSender } from "./person-senders.js";
import type { FinalRunStatus, StopReason } from "./types.js";

/** ACP stop reasons where the agent hit a limit rather than finishing or failing. */
export type LimitStop = "max_tokens" | "max_turn_requests";

/** How one turn ended. `limited` is a turn outcome only; it is never a run status. */
export type TurnOutcome = FinalRunStatus | "limited";

export function isLimitStop(reason: StopReason): reason is LimitStop {
  return reason === "max_tokens" || reason === "max_turn_requests";
}

/** The limit's name as it appears in reasons and in the continue prompt. */
export function limitName(reason: LimitStop): string {
  return reason === "max_tokens" ? "output token limit" : "turn request limit";
}

/**
 * Maps an ACP stop reason to the turn's outcome and the reason recorded with it. The switch is
 * exhaustive, so a stop reason added to `stopReasonSchema` fails the build until it is classified.
 */
export function classifyStop(
  reason: StopReason,
  turn: number,
): { status: TurnOutcome; reason?: string } {
  switch (reason) {
    case "end_turn":
      return { status: "finished" };
    case "cancelled":
      return { status: "cancelled", reason: "the turn was cancelled" };
    case "refusal":
      return { status: "failed", reason: `turn ${turn} was refused by the agent (refusal)` };
    case "max_tokens":
    case "max_turn_requests":
      return {
        status: "limited",
        reason: `turn ${turn} stopped at the ${limitName(reason)} (${reason})`,
      };
    default: {
      const unhandled: never = reason;
      throw new Error(`Unclassified stop reason: ${String(unhandled)}`);
    }
  }
}

/**
 * What the Continue button sends after a turn stopped at a limit: the same prompt, written by
 * Code60 and sent on the person's behalf. The page names only the limit, never the words.
 */
export function continueByButton(
  reason: LimitStop,
  templates: Readonly<Pick<PromptTemplates, "task.continue-after-limit">>,
): { text: string; sender: PromptSender } {
  return {
    text: renderContinue(reason, templates),
    sender: personButtonSender("task.continue-after-limit", templates["task.continue-after-limit"]),
  };
}

/** The automatic continue prompt sent to the same session after a turn stops at a limit. */
export function renderContinue(
  reason: LimitStop,
  templates: Readonly<Pick<PromptTemplates, "task.continue-after-limit">>,
): string {
  return renderPrompt("task.continue-after-limit", templates["task.continue-after-limit"], {
    limit: limitName(reason),
  });
}
