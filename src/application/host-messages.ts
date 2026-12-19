import { assembleOperatingContract, renderChatRules } from "../bridge/index.js";
import {
  agentMessageSender,
  authoredPart,
  catalogPart,
  createHelperLedger,
  type DescribedText,
  mailSender,
  measuredPart,
  type PromptSender,
  privateRecordFs,
  readDeliveredText,
  recordHelperTurns,
  SYSTEM,
  scheduleRunSender,
  specChatSender,
  workerUpdatesSender,
} from "../core/index.js";
import { code60Paths } from "../platform/index.js";
import type { AgentMessageOrigin } from "./conversation-coordinator.js";

type RecordFs = Parameters<typeof readDeliveredText>[0];
type Agents = Parameters<typeof recordHelperTurns>[0];

/**
 * What the application host adds so a prompt can be read back later: who sent an automatic
 * prompt, the parts of a chat's prompt context, the helper ledger, and the delivered text.
 */

/**
 * What an automatic message carries: the workers' updates, the runs of the chat's schedules, or a
 * Work Owner's build decision or Factory note, a question a workflow the chat owns waits on, a
 * message or reply another agent sent, or a batch of mail from the chat's mailbox.
 */
export type AutomaticKind =
  | "updates"
  | "schedules"
  | "decision"
  | "factory-note"
  | "build-question"
  | "gate-request"
  | "agent-message"
  | "mailbox";

/** What an automatic message carries and, for an agent message, its stamped sender. */
export type AutomaticOrigin = [kind?: AutomaticKind, agent?: AgentMessageOrigin];

/** The sender of an automatic prompt to a project chat, by what it carries. */
export function automaticSender(
  template: string | undefined,
  taskId: string | undefined,
  kind?: AutomaticKind,
  agent?: AgentMessageOrigin,
): PromptSender {
  if (kind === "agent-message") {
    // The sender is the one Code60 stamped; an item without one was never a message.
    if (!agent) throw new Error("An agent message needs its stamped sender");
    return agentMessageSender(agent.from, agent.reply ? "reply" : "message");
  }
  if (
    kind === "decision" ||
    kind === "factory-note" ||
    kind === "build-question" ||
    kind === "gate-request"
  )
    return specChatSender(kind);
  if (kind === "mailbox") return mailSender();
  return kind === "schedules"
    ? scheduleRunSender()
    : workerUpdatesSender("worker.updates.project", template, taskId);
}

/**
 * A chat's prompt context with its parts: the contract, the chat's rules, its working-state
 * snapshot (`context.chat-state`, what it recorded with `code60_record_state`, as data), then
 * project knowledge, which stays last so live observations sit next to the request.
 */
function describedChatContext(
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

/** The prompt context of `chat`: its Operating Contract, its own rules, state and knowledge. */
export function chatContextOf(
  chat: Parameters<typeof renderChatRules>[0] & {
    workingState?: { snapshot(): string } | undefined;
  },
  contract: Parameters<typeof assembleOperatingContract>[0],
  awareness: string,
): DescribedText {
  const rules = renderChatRules(chat);
  const state = chat.workingState?.snapshot();
  return describedChatContext(assembleOperatingContract(contract), rules, awareness, state);
}
