import {
  assembleOperatingContract,
  type MailRouteId,
  mailReceiver,
  renderChatRules,
} from "../bridge/index.js";
import {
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
} from "../core/index.js";
import { code60Paths } from "../platform/index.js";
import { routeSender } from "./mail/senders.js";

type RecordFs = Parameters<typeof readDeliveredText>[0];
type Agents = Parameters<typeof recordHelperTurns>[0];

/**
 * What the application host adds so a prompt can be read back later: who sent an automatic
 * prompt, the parts of a chat's prompt context, the helper ledger, and the delivered text.
 */

/**
 * The sender of an automatic prompt to a project chat or Work Owner: the one the route table
 * names for the route (`MAIL_ROUTES`), with `template` as the active template of the route's
 * prompt; or, for `mailbox`, the mailbox's own sender of a batch of mail. Throws for a route
 * sent as a person's own request, which has no automatic sender.
 */
export function automaticSender(
  route: MailRouteId | "mailbox",
  template: string | undefined,
  taskId: string | undefined,
): PromptSender {
  if (route === "mailbox") return mailSender();
  const kind = mailReceiver(route, "chat") ? "chat" : "spec";
  const sender = routeSender(route, kind, { template: () => template, taskId });
  if (!sender) throw new Error(`Route ${route} is sent as a person's own request`);
  return sender;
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
 * The text one prompt delivered, by the hash its envelope names. Chats, Relay and
 * helpers each keep their own record store, so every store this backend opened is asked; the
 * helper ledger uses the private filesystem, so it is asked as well.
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
    /** A workstream's own text in place of the Operating Contract, when it has any. */
    ownContract?: string | undefined;
  },
  contract: Parameters<typeof assembleOperatingContract>[0],
  awareness: string,
): DescribedText {
  const rules = renderChatRules(chat);
  const state = chat.workingState?.snapshot();
  const operating = chat.ownContract?.trim() || assembleOperatingContract(contract);
  return describedChatContext(operating, rules, awareness, state);
}
