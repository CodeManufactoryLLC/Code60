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
  scheduleRunSender,
  workerUpdatesSender,
} from "../core/index.js";
import { code60Paths } from "../platform/index.js";

type RecordFs = Parameters<typeof readDeliveredText>[0];
type Agents = Parameters<typeof recordHelperTurns>[0];

/**
 * What the application host adds so a prompt can be read back later: who sent an automatic
 * prompt, the parts of a chat's prompt context, the helper ledger, and the delivered text.
 */

/** The sender of an automatic prompt to a project chat: a schedule run or its workers' updates. */
/** What an automatic message carries: the workers' updates or the runs of the chat's schedules. */
export type AutomaticKind = "updates" | "schedules";

export function automaticSender(
  kind: AutomaticKind | undefined,
  template: string | undefined,
  taskId: string | undefined,
): PromptSender {
  return kind === "schedules"
    ? scheduleRunSender()
    : workerUpdatesSender("worker.updates.project", template, taskId);
}

/**
 * A chat's prompt context with its parts: the contract, the chat's rules, its working-state
 * snapshot (`context.chat-state`, what it recorded with `code60_record_state`, as data), then
 * project knowledge, which stays last so live observations sit next to the request.
 */
export function describedChatContext(
  contract: string,
  rules: string,
  awareness: string,
  state?: string,
): DescribedText {
  const head = withWorkingState(
    {
      text: `${contract}${rules}`,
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
      ],
    },
    state,
  );
  return {
    text: `${head.text}\n\n${awareness}`,
    parts: [
      ...head.parts,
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

/** A prompt context followed by a chat's working-state snapshot, when it has one. */
export function withWorkingState(
  context: DescribedText,
  snapshot: string | undefined,
): DescribedText {
  if (snapshot === undefined) return context;
  return {
    text: `${context.text}\n\n${snapshot}`,
    parts: [
      ...context.parts,
      measuredPart(
        catalogPart("context.chat-state", {
          kind: "memory",
          author: SYSTEM,
          authority: "data-only",
        }),
        snapshot.length + 2,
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
