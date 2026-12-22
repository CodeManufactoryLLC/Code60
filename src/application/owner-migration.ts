import { basename } from "node:path";
import { type Actor, formatOwner, type OwnerAddress, ownerAddressSchema } from "../bridge/index.js";

/**
 * What Code60 knows about its conversations when it reads a record saved before owners existed
 * (REQ-2.1): the owner address of each id a conversation is known by now. Relay and each open
 * Custom Assistant by its conversation id and its chat's run id, and each loaded project chat by
 * its run id. An id not listed is not guessed at.
 */
export interface OwnerDirectory {
  conversations: ReadonlyMap<string, OwnerAddress>;
}

/** What `ownerDirectory` reads of a project chat. */
interface ChatFacts {
  chat?: { runs(): readonly { id: string }[] } | undefined;
  chatDirectory?: string | null | undefined;
  saved?: { runId?: string | null | undefined; directoryId?: string | undefined } | undefined;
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
      const owner = runId ? address(`chat:${runId}`) : undefined;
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

/**
 * What an older worker's record saved about where it came from: whether Relay's execution host
 * started it (`owner: "relay"` on its run record), and the agent that wrote its first prompt.
 */
export interface OwnerSource {
  owner?: "relay" | undefined;
  firstPromptSender?: { from: Actor; onBehalfOf?: Actor | undefined } | undefined;
}

/** The address when `text` is a valid owner address; undefined otherwise. */
const address = (text: string): OwnerAddress | undefined => {
  const parsed = ownerAddressSchema.safeParse(text);
  return parsed.success ? parsed.data : undefined;
};

/**
 * The owner address of a worker saved without one, from the fields saved today (REQ-2.1), or
 * undefined when there is none to derive. A record with no owner sends its attention items to
 * the person (REQ-1.5, REQ-2.2).
 */
export function deriveOwner(source: OwnerSource, known: OwnerDirectory): OwnerAddress | undefined {
  // A worker names the agent that dispatched it: Relay or a Custom Assistant (through Relay's
  // execution host, `owner: "relay"`), or a project chat by its folder's id.
  const from = source.firstPromptSender?.from;
  if (from?.kind !== "agent") return undefined;
  const relayed = source.owner === "relay";
  if (relayed && from.role === "relay") return formatOwner({ kind: "relay" });
  const owner = from.id ? known.conversations.get(from.id) : undefined;
  if (relayed && from.role === "assistant")
    return owner?.startsWith("assistant:") ? owner : undefined;
  if (!relayed && from.role === "chat") return owner?.startsWith("chat:") ? owner : undefined;
  return undefined;
}

/**
 * The host's resolver for older worker runs (`attachRunOwnerResolver`): undefined while the
 * directory is not known yet, so nothing is guessed at.
 */
export function runOwnerResolver(directory: () => OwnerDirectory | undefined) {
  return (record: OwnerSource): OwnerAddress | undefined => {
    const known = directory();
    return known && deriveOwner(record, known);
  };
}
