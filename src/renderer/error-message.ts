/** Shown when a failure carries no message of its own. */
export const genericErrorMessage = "Code60 could not complete this action. Try again.";

/**
 * The text to show for a caught failure: the backend's own message when there is one, else the
 * caller's fallback. Never `String(cause)`, which would prefix "Error:" to the message.
 */
export function errorMessage(cause: unknown, fallback = genericErrorMessage): string {
  if (cause instanceof Error) return cause.message.trim() || fallback;
  if (typeof cause === "string") return cause.trim() || fallback;
  return fallback;
}
