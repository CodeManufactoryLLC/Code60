/**
 * The text of a message shown to people as a sentence: trimmed, starting with a capital and ending
 * with a period when it ends without punctuation. Many backend errors are written as fragments
 * ("set up the primary first"), and every surface that shows one passes it through here so all
 * errors read the same way.
 */
export function asSentence(text: string): string {
  const trimmed = text.trim();
  // A plain lowercase first word starts the sentence; an identifier such as `events.jsonl` or
  // `code60-agent` keeps its spelling.
  const opened = /^[a-z]+(?=[\s,;:]|$)/.test(trimmed)
    ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
    : trimmed;
  if (!opened || /[.!?…:]["')\]]?$/.test(opened)) return opened;
  return `${opened}.`;
}

/**
 * The words every surface uses when a provider refuses to work until someone signs in. The agent
 * client writes the failure with `signInRequiredMessage`; chat and alerts recognise it
 * with `isSignInRequired` and offer the way back instead of a retry that would fail again.
 */
const marker = "is not signed in.";

export function signInRequiredMessage(agentName: string): string {
  const name = agentName.charAt(0).toUpperCase() + agentName.slice(1);
  return `${name} ${marker} On the Providers page, choose Sign in again from its actions or add its key, then try again.`;
}

/**
 * The words for a provider that refuses work because the account's allowance is used up. It is
 * signed in and connected, so this never reads as a sign-in problem. `resetsAt` is the provider's
 * own time, already checked by the caller.
 */
export function usageLimitMessage(agentName: string, resetsAt?: string): string {
  const name = agentName.charAt(0).toUpperCase() + agentName.slice(1);
  const when = resetsAt ? `after ${resetsAt}` : "when the limit resets";
  return `${name} has hit a usage limit. Try again ${when}, or use another provider.`;
}

/** Whether a failure reason, possibly wrapped in other text, says the provider needs sign-in. */
export function isSignInRequired(reason: string | null | undefined): boolean {
  return !!reason?.includes(marker);
}
