import { asSentence } from "../contracts/index.js";
import { diagnosticMessage } from "../platform/index.js";

/** Shown for a request the gateway could not read, such as a page built for another version. */
export const unreadableRequestMessage =
  "Could not read this request. Reload the page and try again.";

/** Shown for an unexpected failure whose own text is not meant for people. */
export const unexpectedFailureMessage = "Could not complete this action. Try again.";

/** JavaScript's own error types: they mean a defect or a malformed request, never a reason. */
const builtInErrors: readonly (abstract new (...args: never[]) => Error)[] = [
  TypeError,
  RangeError,
  ReferenceError,
  SyntaxError,
  EvalError,
  URIError,
];

function isSystemError(error: Error): boolean {
  const fields = error as Error & { code?: unknown; syscall?: unknown; errno?: unknown };
  return (
    typeof fields.code === "string" &&
    (typeof fields.syscall === "string" ||
      typeof fields.errno === "number" ||
      /^E[A-Z]+: /.test(error.message))
  );
}

/**
 * The message a failed request returns to the page. Code60's own errors already say what went
 * wrong in plain words, so they pass through (with credentials redacted). Validation dumps, file
 * system errors with paths, and defects in the code become a fixed message instead.
 */
export function publicErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return unexpectedFailureMessage;
  if (error.name === "ZodError") return unreadableRequestMessage;
  if (error instanceof SyntaxError) return unreadableRequestMessage;
  if (builtInErrors.some((type) => error.constructor === type)) return unexpectedFailureMessage;
  if (isSystemError(error)) return unexpectedFailureMessage;
  return asSentence(diagnosticMessage(error)) || unexpectedFailureMessage;
}
