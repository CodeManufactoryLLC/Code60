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
 * client writes the failure with `signInRequiredMessage`; chat, workflows and alerts recognise it
 * with `isSignInRequired` and offer the way back instead of a retry that would fail again.
 */
const marker = "is not signed in.";

export function signInRequiredMessage(agentName: string): string {
  const name = agentName.charAt(0).toUpperCase() + agentName.slice(1);
  return `${name} ${marker} Sign in through its own command-line tool or add its key on the Providers page, then try again.`;
}

/** Whether a failure reason, possibly wrapped in other text, says the provider needs sign-in. */
export function isSignInRequired(reason: string | null | undefined): boolean {
  return !!reason?.includes(marker);
}
