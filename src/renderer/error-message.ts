import { asSentence } from "../bridge/index.js";

/** Shown when a failure carries no message of its own. */
export const genericErrorMessage = "Could not complete this action. Try again.";

/**
 * The text to show for a caught failure: the backend's own message when there is one, else the
 * caller's fallback, read as a sentence. Never `String(cause)`, which would prefix "Error:".
 */
export function errorMessage(cause: unknown, fallback = genericErrorMessage): string {
  const text = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  return asSentence(text) || asSentence(fallback);
}
