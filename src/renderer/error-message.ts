import { asSentence } from "../bridge/index.js";

/** Shown when a failure carries no message of its own. */
export const genericErrorMessage = "Action failed.";

/**
 * The text to show for a caught failure: the backend's own message when there is one, else the
 * caller's fallback, read as a sentence. Never `String(cause)`, which would prefix "Error:".
 */
export function errorMessage(cause: unknown, fallback = genericErrorMessage): string {
  const text = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  return asSentence(text) || asSentence(fallback);
}

/**
 * A request's response was lost and the backend could not be asked how it ended, so it may or
 * may not have run. Callers must neither retry it blindly nor treat it as refused.
 */
export class UnknownOutcomeError extends Error {
  constructor() {
    super("Connection lost before Code60 confirmed this action. Check the chat before retrying.");
  }
}
