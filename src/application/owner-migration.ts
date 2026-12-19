import { basename } from "node:path";
import {
  type Actor,
  formatOwner,
  type OwnerAddress,
  ownerAddressSchema,
  type WorkflowOrigin,
} from "../bridge/index.js";

/**
 * What Code60 knows about its conversations when it reads a record saved before owners existed
 * (REQ-2.1): the owner address of each id a conversation is known by now. Relay and each open
 * Custom Assistant by its conversation id and its chat's run id, and each loaded project chat by
 * its run id (`spec:<specId>` for a Work Owner). An id not listed is not guessed at.
 */
export interface OwnerDirectory {
  conversations: ReadonlyMap<string, OwnerAddress>;
}

/** What `ownerDirectory` reads of a project chat. */
interface ChatFacts {
  chat?: { runs(): readonly { id: string }[] } | undefined;
  chatDirectory?: string | null | undefined;
  saved?: { runId?: string | null | undefined; directoryId?: string | undefined } | undefined;
  spec?: { id?: string | undefined } | undefined;
}

/**
 * The directory from the application conversations' ids (undefined until Relay's is open) and
 * the loaded projects' chats; undefined while Relay is not known yet.
 */
export function ownerDirectory(
  application: ReadonlyMap<string, OwnerAddress> | undefined,
  projects: readonly { state: { conversations: { sessions: readonly ChatFacts[] } } }[],
): OwnerDirectory | undefined {
  if (!application) return undefined;
  const conversations = new Map(application);
  for (const project of projects)
    for (const session of project.state.conversations.sessions) {
      const runId = session.chat?.runs()[0]?.id ?? session.saved?.runId ?? undefined;
      const owner = runId
        ? address(session.spec?.id ? `spec:${session.spec.id}` : `chat:${runId}`)
        : undefined;
      if (!runId || !owner) continue;
      // A chat's workers name it by its folder's id (their first prompt's sender).
      const folder = session.chatDirectory
        ? basename(session.chatDirectory)
        : session.saved?.directoryId;
      for (const id of [runId, folder])
        if (id && !conversations.has(id)) conversations.set(id, owner);
    }
  return { conversations };
}

/** What an older record saved about where it came from, as each kind of record saves it. */
export type OwnerSource =
  /** A spec: it is always its own Work Owner's. */
  | { kind: "spec"; specId: string }
  /** A workflow: the origin it saved, if any. */
  | { kind: "workflow"; origin: WorkflowOrigin | undefined }
  /**
   * A worker: whether Relay's execution host started it (`owner: "relay"` on its run record),
   * and the agent that wrote its first prompt.
   */
  | {
      kind: "worker";
      owner?: "relay" | undefined;
      firstPromptSender?: { from: Actor; onBehalfOf?: Actor | undefined } | undefined;
    };

/** The address when `text` is a valid owner address; undefined otherwise. */
const address = (text: string): OwnerAddress | undefined => {
  const parsed = ownerAddressSchema.safeParse(text);
  return parsed.success ? parsed.data : undefined;
};

/**
 * The owner address of a record saved without one, from the fields saved today (REQ-2.1), or
 * undefined when there is none to derive: a scheduled workflow, or nothing to go on. A record
 * with no owner sends its attention items to the person (REQ-1.5, REQ-2.2).
 */
export function deriveOwner(source: OwnerSource, known: OwnerDirectory): OwnerAddress | undefined {
  if (source.kind === "spec") return address(`spec:${source.specId}`);
  if (source.kind === "workflow") {
    const origin = source.origin;
    if (origin?.kind === "factory") return address(`spec:${origin.specId}`);
    // A chat id no conversation is known by now is not guessed at: it could be Relay's or an
    // assistant's earlier run, and a saved owner never changes (REQ-1.6).
    if (origin?.kind === "chat") return known.conversations.get(origin.chatId);
    return undefined;
  }
  // A worker names the agent that dispatched it: Relay or a Custom Assistant (through Relay's
  // execution host, `owner: "relay"`), or a project chat by its folder's id.
  const from = source.firstPromptSender?.from;
  if (from?.kind !== "agent") return undefined;
  const relayed = source.owner === "relay";
  if (relayed && from.role === "relay") return formatOwner({ kind: "relay" });
  const owner = from.id ? known.conversations.get(from.id) : undefined;
  if (relayed && from.role === "assistant")
    return owner?.startsWith("assistant:") ? owner : undefined;
  if (!relayed && from.role === "chat")
    return owner?.startsWith("chat:") || owner?.startsWith("spec:") ? owner : undefined;
  return undefined;
}

/**
 * The host's resolver for older worker runs (`attachRunOwnerResolver`): undefined while the
 * directory is not known yet, so nothing is guessed at.
 */
export function runOwnerResolver(directory: () => OwnerDirectory | undefined) {
  return (record: {
    owner?: "relay" | undefined;
    firstPromptSender?: { from: Actor; onBehalfOf?: Actor | undefined } | undefined;
  }): OwnerAddress | undefined => {
    const known = directory();
    if (!known) return undefined;
    return deriveOwner(
      { kind: "worker", owner: record.owner, firstPromptSender: record.firstPromptSender },
      known,
    );
  };
}

/**
 * Whether `source` needs the directory to derive its owner: a chat-started workflow does. Such a
 * record that finds no owner now may find one later, when its conversation is open.
 */
export function needsDirectory(source: OwnerSource): boolean {
  return (
    (source.kind === "workflow" && source.origin?.kind === "chat") ||
    (source.kind === "worker" &&
      (source.firstPromptSender?.from.role === "assistant" ||
        source.firstPromptSender?.from.role === "chat"))
  );
}
