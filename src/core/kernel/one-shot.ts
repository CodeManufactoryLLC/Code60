import type { AgentSpec, Agents, PermissionRequest, StopReason } from "../../agents/index.js";
import {
  agentActor,
  findPromptCatalogEntry,
  type HelperTurn,
  type InternalPromptId,
  SYSTEM,
  type UsageHelperKind,
} from "../../contracts/index.js";
import { catalogPart, MessageDraft, textDigest } from "./message.js";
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
   * change reviewer uses message IDs, and `step`, the count of tool calls and thoughts so far, to
   * distinguish progress from the final answer.
   * The returned text and the ledger still include the whole stream.
   */
  onText?:
    | ((chunk: string, messageId: string | null | undefined, step: number) => void)
    | undefined;
  /** The template this prompt was built from, when a person may have edited it. */
  template?: string | undefined;
  /**
   * False keeps only the envelope and the hash of the prompt, not its text or the reply. For
   * helpers whose input is a transcript the run records already hold, such as memory extraction.
   */
  keepText?: boolean | undefined;
}

/** Where helper turns are recorded: the record store's blobs and its helper ledger. */
export interface HelperLedger {
  putBlob(text: string): Promise<string>;
  appendHelperTurn(turn: HelperTurn): Promise<void>;
}

const ledgers = new WeakMap<Agents, HelperLedger>();

/** Has every helper turn started through `agents` recorded in `ledger`. */
export function recordHelperTurns(agents: Agents, ledger: HelperLedger): void {
  ledgers.set(agents, ledger);
}

/** Gives a wrapper around `agents` the same helper ledger. */
export function inheritHelperLedger(from: Agents, to: Agents): void {
  const ledger = ledgers.get(from);
  if (ledger) ledgers.set(to, ledger);
}

export interface OneShotResult {
  stopReason: StopReason;
  text: string;
}

/**
 * One isolated agent turn: start, deny every permission but those `allow` names, send one
 * prompt, collect a bounded reply, then always stop the agent. No run record, workspace or
 * conversation state; when a helper ledger is attached to `agents`, the turn is recorded there. Callers own deadlines and error wording through `signal` and the options.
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
  let stopReason: StopReason | undefined;
  try {
    signal.throwIfAborted();
    const allow = options.allow;
    bindPermissions(session, allow ? (request) => (allow(request) ? "allow" : "deny") : denyAll);
    output = collectOutput(session, options.outputLimit, options.onOverflow, options.onText);
    stopReason = await promptTurn(session, prompt, signal, options);
    signal.throwIfAborted();
    return { stopReason, text: output.text() };
  } finally {
    const reply = output?.text() ?? "";
    output?.dispose();
    recordTurn(ledgers.get(agents), spec, prompt, options, stopReason, reply);
    await closeSession(session, STOP_GRACE_MS);
  }
}

/** Writes one helper turn to the ledger. Recording never delays or fails the helper. */
function recordTurn(
  ledger: HelperLedger | undefined,
  spec: AgentSpec,
  prompt: string,
  options: OneShotOptions,
  stopReason: StopReason | undefined,
  reply: string,
): void {
  if (!ledger) return;
  const keep = options.keepText !== false;
  const usage = spec.usage;
  const message = new MessageDraft()
    .append(
      catalogPart(
        options.promptId,
        { kind: "instruction", author: SYSTEM, authority: "may-instruct" },
        options.template,
      ),
      prompt,
    )
    .seal(
      {
        channel: "helper",
        intent: "ask",
        from: SYSTEM,
        to: agentActor(options.helperKind === "factory-review" ? "reviewer" : "helper"),
        trace: {
          traceId: usage?.workflowId ?? usage?.conversationId ?? usage?.runId ?? options.promptId,
          ...(usage?.workflowId === undefined ? {} : { workflowId: usage.workflowId }),
          ...(usage?.conversationId === undefined ? {} : { chatId: usage.conversationId }),
          ...(usage?.runId === undefined ? {} : { runId: usage.runId }),
        },
      },
      prompt,
    );
  const turn: HelperTurn = {
    at: new Date().toISOString(),
    promptId: options.promptId,
    helperKind: options.helperKind,
    ...(stopReason === undefined ? {} : { stopReason }),
    message,
    textKept: keep,
    ...(keep && reply !== "" ? { reply: { sha256: textDigest(reply), chars: reply.length } } : {}),
  };
  void (async () => {
    if (keep)
      await Promise.all([ledger.putBlob(prompt), reply === "" ? "" : ledger.putBlob(reply)]);
    await ledger.appendHelperTurn(turn);
  })().catch(() => {
    // The ledger is an inspection record: a store that cannot take it must not fail a title,
    // an overview or a review. The store reports its own write failures where it can.
  });
}
