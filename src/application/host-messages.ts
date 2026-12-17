import {
  authoredPart,
  catalogPart,
  createHelperLedger,
  type DescribedText,
  measuredPart,
  type PromptSender,
  privateRecordFs,
  readDeliveredText,
  recordHelperTurns,
  SYSTEM,
  timerWakeSender,
  workerUpdatesSender,
} from "../core/index.js";
import { code60Paths } from "../platform/index.js";

type RecordFs = Parameters<typeof readDeliveredText>[0];
type Agents = Parameters<typeof recordHelperTurns>[0];

/**
 * What the application host adds so a prompt can be read back later: who sent an automatic
 * prompt, the parts of a chat's prompt context, the helper ledger, and the delivered text.
 */

/** The sender of an automatic prompt to a project chat: a timer wake or its workers' updates. */
export function automaticSender(
  kind: "wakes" | "updates" | undefined,
  template: string | undefined,
  taskId: string | undefined,
): PromptSender {
  return kind === "wakes"
    ? timerWakeSender()
    : workerUpdatesSender("worker.updates.project", template, taskId);
}

/** A chat's prompt context with its parts: the contract, the chat's rules, then project knowledge. */
export function describedChatContext(
  contract: string,
  rules: string,
  awareness: string,
): DescribedText {
  return {
    text: `${contract}${rules}\n\n${awareness}`,
    parts: [
      measuredPart(
        catalogPart(
          "contract.operating",
          { kind: "contract", author: SYSTEM, authority: "may-instruct" },
          contract,
        ),
        contract,
      ),
      ...(rules === "" ? [] : [measuredPart(authoredPart(SYSTEM, "contract"), rules)]),
      measuredPart(
        catalogPart("context.desktop-awareness", {
          kind: "memory",
          author: SYSTEM,
          authority: "data-only",
        }),
        awareness.length + 2,
      ),
    ],
  };
}

/** `deps`, with every one-turn helper started through its agents recorded in the helper ledger. */
export function keepingHelperTurns<T extends { agents: Agents }>(
  deps: T,
  fs: RecordFs,
  env: NodeJS.ProcessEnv,
): T {
  recordHelperTurns(deps.agents, createHelperLedger(fs, code60Paths(env).helperTurns));
  return deps;
}

/**
 * The text one prompt delivered, by the hash its envelope names. Chats, Relay, workflows and
 * helpers each keep their own record store, so every store this backend opened is asked; the
 * helper ledger and the workflow store use the private filesystem, so it is asked as well.
 */
export async function deliveredTextOf(fs: RecordFs, sha256: string): Promise<string | null> {
  return (
    (await readDeliveredText(fs, sha256)) ??
    (await readDeliveredText(privateRecordFs(), sha256)) ??
    null
  );
}
