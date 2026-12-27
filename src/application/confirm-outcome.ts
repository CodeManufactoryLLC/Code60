import type { ConfirmationId, ConfirmOutcome } from "../bridge/index.js";

/** Dialogs that may be able to tell a refusal from no answer at all. */
export interface OutcomeDialogs {
  confirm(presentation: ConfirmationId, detail: string): Promise<boolean>;
  confirmOutcome?(presentation: ConfirmationId, detail: string): Promise<ConfirmOutcome>;
}

/** Asks through `dialogs` and says how it ended; dialogs that cannot tell report a refusal. */
export async function confirmOutcome(
  dialogs: OutcomeDialogs,
  presentation: ConfirmationId,
  detail: string,
): Promise<ConfirmOutcome> {
  if (dialogs.confirmOutcome) return dialogs.confirmOutcome(presentation, detail);
  return (await dialogs.confirm(presentation, detail)) ? "accepted" : "declined";
}
