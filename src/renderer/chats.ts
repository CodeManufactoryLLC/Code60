import type {
  DesktopRun,
  OrchestrationChat,
  OrchestrationChatAction,
  OrchestrationChatResult,
} from "../bridge/index.js";

/**
 * A chat request as the window makes it: a backend chat action, or `show`, which opens a chat in
 * this window. Showing a project chat loads its history first; the backend keeps no selection.
 */
export type ChatRequest = OrchestrationChatAction | { type: "show"; id: string };

/** Renderer event ownership; historical run IDs alone need not be globally unique. */
export const chatEventKey = (chat: OrchestrationChat): string =>
  chat.kind !== "relay" && chat.projectId
    ? `${chat.projectId}:${chat.run?.id ?? ""}`
    : (chat.run?.id ?? "");

/** How the window names a Relay agent's chat: by its agent, so the name holds across reconnects. */
export const relayChatKey = (customAgentId?: string): string => `relay:${customAgentId ?? ""}`;

/**
 * How the window names a chat it shows: a project chat by its project and run, a Relay chat by
 * its agent.
 */
export const shownChatKey = (chat: OrchestrationChat): string =>
  chat.kind === "relay" ? relayChatKey(chat.customAgentId) : chatEventKey(chat);

const PROJECT_VIEW = "project:";

/**
 * How the window names a project that has no chat to show: Relay's chat beside that project's
 * workers, files and reviews.
 */
export const projectViewKey = (projectId: string): string => `${PROJECT_VIEW}${projectId}`;

/** The project a `projectViewKey` names, else undefined. */
export const projectViewId = (shown: string | undefined): string | undefined =>
  shown?.startsWith(PROJECT_VIEW) ? shown.slice(PROJECT_VIEW.length) || undefined : undefined;

/**
 * The chat a `new` or `restart` reported making, as `chatEventKey` names it; undefined when the
 * action made none.
 */
export function openedChat(result: OrchestrationChatResult): string | undefined {
  return result?.type === "chat-opened" ? `${result.projectId}:${result.id}` : undefined;
}

export interface Conversation {
  id: string;
  label: string;
  role: "orchestrator" | "worker";
  parentId?: string;
}

const fallbackLabel = ({ record }: DesktopRun) => `${record.agent} / ${record.id.slice(-6)}`;

export function conversationTitle(
  chats: readonly OrchestrationChat[],
  chat: OrchestrationChat,
): string {
  if (chat.title) return chat.title;
  if (chat.kind === "relay") return "Relay";
  const peers = chats.filter(
    (other) => other.kind === chat.kind && other.projectId === chat.projectId,
  );
  return `Chat ${Math.max(0, peers.indexOf(chat)) + 1}`;
}

export const conversationId = (chat: OrchestrationChat): string | undefined =>
  chat.run?.id ?? (chat.kind === "relay" ? chat.conversationId : undefined);

/** A chat the window can show: not archived, unless replies still wait to be sent. */
export function canOpenChat(chat: OrchestrationChat, id: string | null): boolean {
  return conversationId(chat) === id && (!chat.archived || Boolean(chat.run?.pending.length));
}

/**
 * The chat that shows a project's run: the chat that is that run or started it, else the
 * project's chat the window can show that was opened most recently.
 */
export function projectChat(
  chats: readonly OrchestrationChat[],
  projectId: string,
  runId?: string,
): OrchestrationChat | undefined {
  const open = chats.filter(
    (chat) =>
      chat.kind !== "relay" &&
      chat.projectId === projectId &&
      canOpenChat(chat, conversationId(chat) ?? null),
  );
  return (
    (runId && open.find((chat) => chat.run?.id === runId || chat.workers?.includes(runId))) ||
    // The chat opened most recently, as the project was left.
    open.reduce<OrchestrationChat | undefined>(
      (latest, chat) =>
        !latest || (chat.selectedAt ?? 0) > (latest.selectedAt ?? 0) ? chat : latest,
      undefined,
    )
  );
}

/** How the window names a project it shows: by `projectChat`, else by the project itself. */
export function projectShownKey(
  chats: readonly OrchestrationChat[],
  projectId: string,
  runId?: string,
): string {
  const chat = projectChat(chats, projectId, runId);
  return chat ? chatEventKey(chat) : projectViewKey(projectId);
}

export function hasConversationRun(
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
  id: string | undefined,
): boolean {
  return (
    !!id && (chats.some((chat) => chat.run?.id === id) || runs.some((run) => run.record.id === id))
  );
}

export const builtinRelayId = (chats: readonly OrchestrationChat[]): string | undefined => {
  const relay = chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
  return relay && conversationId(relay);
};

/** The orchestrator's role name for a worker, or its provider and short run ID. */
export function workerLabel(chats: readonly OrchestrationChat[], run: DesktopRun): string {
  for (const chat of chats) {
    const label = chat.workerLabels?.[run.record.id];
    if (label) return label;
  }
  return fallbackLabel(run);
}

/**
 * Ownership comes only from the current chat snapshots, never agent names or liveness. Three
 * kinds of worker are hidden whatever their status, unless selected or owned by a visible chat:
 * those of an archived chat, those a chat retired by a rewind or restart, and Relay workers that
 * their own conversation no longer lists (an earlier generation). Finished workers outside a
 * current orchestrator are hidden unless selected; other unowned runs stay at the root.
 */
export function conversations(
  chats: readonly OrchestrationChat[],
  runs: readonly DesktopRun[],
  selectedId?: string,
): Conversation[] {
  const result: Conversation[] = [];
  const owned = new Set<string>();
  const hidden = new Set(
    chats.flatMap((chat) => [
      ...(chat.archived ? (chat.workers ?? []) : []),
      ...(chat.retiredWorkers ?? []),
    ]),
  );
  const relays = new Set(
    chats.flatMap((chat) =>
      chat.kind === "relay" && chat.conversationId ? [chat.conversationId] : [],
    ),
  );
  const available = new Map(runs.map((run) => [run.record.id, run]));
  for (const chat of chats) {
    const chatId = conversationId(chat);
    if (!chatId || chat.archived) continue;
    result.push({
      id: chatId,
      label: conversationTitle(chats, chat),
      role: "orchestrator",
    });
    for (const id of chat.workers ?? []) {
      if (!available.has(id) || owned.has(id)) continue;
      const run = available.get(id);
      if (!run) continue;
      owned.add(id);
      result.push({
        id,
        label: chat.workerLabels?.[id] || fallbackLabel(run),
        role: "worker",
        parentId: chatId,
      });
    }
  }
  for (const run of runs) {
    if (
      owned.has(run.record.id) ||
      (run.record.id !== selectedId &&
        (hidden.has(run.record.id) ||
          (run.relay && relays.has(run.relay.conversationId)) ||
          (run.view?.status ?? run.record.status) === "finished"))
    )
      continue;
    result.push({ id: run.record.id, label: workerLabel(chats, run), role: "worker" });
  }
  return result;
}

export interface OpenChat {
  id: string;
  serial: number;
  compose?: boolean;
  eventIndex?: number;
}

/** Preserve manual collapse until the owner gains a new child. */
export function reconcileDisclosure(
  previous: Readonly<Record<string, readonly string[]>>,
  next: readonly Conversation[],
  collapsed: ReadonlySet<string>,
): Set<string> {
  const result = new Set(collapsed);
  const parents = new Set(
    next.filter((entry) => entry.role === "orchestrator").map(({ id }) => id),
  );
  for (const id of result) if (!parents.has(id)) result.delete(id);
  for (const entry of next) {
    if (entry.parentId && !previous[entry.parentId]?.includes(entry.id))
      result.delete(entry.parentId);
  }
  return result;
}

/** Application conversations share a null directory, so presentation needs their explicit owner. */
export function isSelectedConversation(
  chat: OrchestrationChat | undefined,
  selected: OrchestrationChat | undefined,
): boolean {
  if (chat?.kind === "relay" || selected?.kind === "relay")
    return (
      chat?.kind === "relay" &&
      selected?.kind === "relay" &&
      chat.customAgentId === selected.customAgentId &&
      chat.conversationId === selected.conversationId
    );
  return chat?.directory === selected?.directory;
}
