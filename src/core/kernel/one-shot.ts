import type { AgentSpec, Agents, PermissionRequest, StopReason } from "../../agents/index.js";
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
  /**
   * The only tool calls the turn may make, such as a read-only search its session was given;
   * every other permission request is denied. Absent: every request is denied.
   */
  allow?: ((request: PermissionRequest) => boolean) | undefined;
  /**
   * Opt-in: called with each reply chunk as it arrives, once it fits `outputLimit`. Only the
   * Factory reviewer passes it, so a person can watch the review; the result is still `text`.
   */
  onText?: ((chunk: string) => void) | undefined;
}

export interface OneShotResult {
  stopReason: StopReason;
  text: string;
}

/**
 * One isolated agent turn: start, deny every permission but those `allow` names, send one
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
    const allow = options.allow;
    bindPermissions(session, allow ? (request) => (allow(request) ? "allow" : "deny") : denyAll);
    output = collectOutput(session, options.outputLimit, options.onOverflow, options.onText);
    const stopReason = await promptTurn(session, prompt, signal, options);
    signal.throwIfAborted();
    return { stopReason, text: output.text() };
  } finally {
    output?.dispose();
    await closeSession(session, STOP_GRACE_MS);
  }
}
