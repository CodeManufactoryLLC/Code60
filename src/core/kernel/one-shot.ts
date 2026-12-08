import type { AgentSpec, Agents, StopReason } from "../../agents/index.js";
import {
  findPromptCatalogEntry,
  type InternalPromptId,
  type UsageHelperKind,
} from "../../contracts/index.js";
import { bindPermissions, denyAll } from "./permissions.js";
import { closeSession } from "./sessions.js";
import { collectOutput, type OutputCollector, promptTurn, type TurnOptions } from "./turns.js";

/** Time the agent gets to exit after its one turn before it is killed. */
const STOP_GRACE_MS = 1_000;

export interface OneShotOptions extends TurnOptions {
  /**
   * The catalog entry this prompt is built from. Required so that no helper prompt reaches a
   * model without a catalog entry and eval coverage (EVAL-1.1.2).
   */
  promptId: InternalPromptId;
  /** Usage attribution for the helper surface. */
  helperKind: UsageHelperKind;
  /** Largest reply, in characters. */
  outputLimit: number;
  /** Called when a reply chunk would exceed `outputLimit`; the caller aborts `signal`. */
  onOverflow(): void;
}

export interface OneShotResult {
  stopReason: StopReason;
  text: string;
}

/**
 * One isolated agent turn (KB-ARCH-013 section 2.9): start, deny every permission, send one
 * prompt, collect a bounded reply, then always stop the agent. No run record, workspace or
 * conversation state. Callers own deadlines and error wording through `signal` and the options.
 */
export async function oneShot(
  agents: Agents,
  spec: AgentSpec,
  prompt: string,
  signal: AbortSignal,
  options: OneShotOptions,
): Promise<OneShotResult> {
  if (!findPromptCatalogEntry(options.promptId))
    throw new Error(`Unknown prompt catalog ID '${options.promptId}'`);
  signal.throwIfAborted();
  const session = await agents.start(
    { ...spec, usage: { ...spec.usage, surface: "helper", helperKind: options.helperKind } },
    signal,
  );
  let output: OutputCollector | undefined;
  try {
    signal.throwIfAborted();
    bindPermissions(session, denyAll);
    output = collectOutput(session, options.outputLimit, options.onOverflow);
    const stopReason = await promptTurn(session, prompt, signal, options);
    signal.throwIfAborted();
    return { stopReason, text: output.text() };
  } finally {
    output?.dispose();
    await closeSession(session, STOP_GRACE_MS);
  }
}
