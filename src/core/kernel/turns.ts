import type { AgentSession, StopReason } from "../../agents/index.js";

export interface OutputCollector {
  /** The agent's message text so far. */
  text(): string;
  dispose(): void;
}

/**
 * Collects message text up to `limit` characters. A chunk that would exceed the limit is dropped
 * and reported through `onOverflow`, which typically aborts the turn.
 */
export function collectOutput(
  session: AgentSession,
  limit: number,
  onOverflow: () => void,
  onText?: (chunk: string) => void,
): OutputCollector {
  let text = "";
  const dispose = session.onUpdate((update) => {
    if (update.type !== "message") return;
    if (text.length + update.text.length > limit) onOverflow();
    else {
      text += update.text;
      onText?.(update.text);
    }
  });
  return { text: () => text, dispose };
}

export interface TurnOptions {
  /** Error for an aborted turn. Defaults to the signal's reason. */
  abortError?: () => unknown;
  /** Error for an agent that exits mid-turn. Without it, exit is left to the prompt itself. */
  exitError?: () => unknown;
}

/**
 * Sends one prompt and resolves with its stop reason. Rejects as soon as `signal` aborts, even if
 * the agent never answers, and never reads completion from agent text.
 */
export async function promptTurn(
  session: AgentSession,
  prompt: string,
  signal: AbortSignal,
  options: TurnOptions = {},
): Promise<StopReason> {
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(options.abortError ? options.abortError() : signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const { exitError } = options;
  try {
    return await Promise.race([
      session.prompt(prompt),
      aborted,
      ...(exitError
        ? [
            session.exited.then(() => {
              throw exitError();
            }),
          ]
        : []),
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
