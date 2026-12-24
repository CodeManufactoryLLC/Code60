import type { AgentSession, StopReason } from "../../agents/index.js";

export interface OutputCollector {
  /** The agent's message text so far. */
  text(): string;
  dispose(): void;
}

/**
 * Collects message text up to `limit` characters. A chunk that would exceed the limit is dropped
 * and reported through `onOverflow`, which typically aborts the turn. `onText` also gets the
 * number of tool calls and thoughts seen so far: text on either side of one is never one message.
 */
export function collectOutput(
  session: AgentSession,
  limit: number,
  onOverflow: () => void,
  onText?: (chunk: string, messageId: string | null | undefined, step: number) => void,
): OutputCollector {
  let text = "";
  let step = 0;
  const dispose = session.onUpdate((update) => {
    if (update.type === "toolCall" || update.type === "thought") step++;
    if (update.type !== "message") return;
    if (text.length + update.text.length > limit) onOverflow();
    else {
      text += update.text;
      onText?.(update.text, update.messageId, step);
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

/** Each session's exit state and the turns now waiting on it. */
const exits = new WeakMap<AgentSession, { exited: boolean; waiting: Set<() => void> }>();

/**
 * Calls `onExit` once the session exits, or at once if it already has. The session's exit promise
 * gets one listener for its whole life, however many turns wait on it; the returned function stops
 * the wait.
 */
function awaitExit(session: AgentSession, onExit: () => void): () => void {
  let exit = exits.get(session);
  if (!exit) {
    const created = { exited: false, waiting: new Set<() => void>() };
    const settle = () => {
      created.exited = true;
      for (const waiter of created.waiting) waiter();
      created.waiting.clear();
    };
    void session.exited.then(settle, settle);
    exits.set(session, created);
    exit = created;
  }
  if (exit.exited) {
    onExit();
    return () => {};
  }
  const { waiting } = exit;
  waiting.add(onExit);
  return () => waiting.delete(onExit);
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
  let stopWaiting = () => {};
  try {
    return await Promise.race([
      session.prompt(prompt),
      aborted,
      ...(exitError
        ? [
            new Promise<never>((_, reject) => {
              stopWaiting = awaitExit(session, () => {
                // A throwing error factory rejects only this turn, never the other waiters.
                try {
                  reject(exitError());
                } catch (error) {
                  reject(error);
                }
              });
            }),
          ]
        : []),
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    stopWaiting();
  }
}
