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
