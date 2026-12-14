import type {
  CustomAgentSummary,
  DesktopRun,
  OpenProject,
  OrchestrationChat,
} from "../bridge/index.js";
import { type ChatMoveKind, chatMove, chatOrder, orderChatEntries } from "./chat-history-order.js";
import { type Conversation, conversationId, conversations } from "./chats.js";
import type { ItemSource } from "./item-commands.js";
import type { NavigationTarget } from "./navigation-tree.js";
import { projectConversations } from "./navigation-tree.js";
import { pathLabel } from "./path-label.js";

type ChatHistoryTarget = NavigationTarget | { kind: "new-session"; projectId: string };

export interface ChatHistoryItem {
  id: string;
  label: string;
  rawLabel: string;
  kind: "relay" | "custom-agent" | "project-chat" | "worker" | "new-project-session";
  target: ChatHistoryTarget;
  groupLabel: string;
  selected: boolean;
  disabled: boolean;
  canManage: boolean;
  projectId?: string | undefined;
  projectPath?: string | undefined;
  /** For a worker row, the chat it is nested under; absent for unowned workers. */
  parentId?: string | undefined;
  /** Provider that runs this conversation, from its own run snapshot; absent before one starts. */
  agent?: string | undefined;
  /**
   * Shows the spinner. An orchestrator row (Relay, Custom Assistant, project chat) is working while
   * its own run, or a worker it owns (the workers nested under it), is starting or taking a turn,
   * so a chat monitoring its subagents still spins. Worker rows never are. A run waiting on an
   * approval is not working.
   */
  working: boolean;
  unread: number;
  approvals: number;
}

export interface ChatHistorySection {
  id: string;
  title: string;
  kind: "relay" | "custom-agents" | "project";
  projectId?: string | undefined;
  projectPath?: string | undefined;
  items: ChatHistoryItem[];
}

export interface ChatHistoryModelInput {
  chats: readonly OrchestrationChat[];
  runs: readonly DesktopRun[];
  openProjects: readonly OpenProject[] | undefined;
  customAgents: readonly CustomAgentSummary[];
  selectedId: string | undefined;
  chatOpen: boolean;
  database: string | null;
  pending: boolean;
  unreadById?: Readonly<Record<string, number>> | undefined;
}

/**
 * The visible row label. Unread replies show as a dot beside the row instead of text, and their
 * count reaches assistive technology through `unreadLabel`; approvals still read "(N waiting)".
 */
function itemLabel(rawLabel: string, role: "orchestrator" | "worker", approvals: number): string {
  const base = role === "worker" ? `↳ ${rawLabel}` : rawLabel;
  return approvals > 0 ? `${base} (${approvals} waiting)` : base;
}

/** The unread count spoken after a row's name; only agent rows (never workers) carry one. */
export function unreadLabel(item: Pick<ChatHistoryItem, "kind" | "unread">): string | undefined {
  return item.kind !== "worker" && item.unread > 0 ? `, ${item.unread} unread` : undefined;
}

/**
 * Spec chats open beside their spec on the Specs page, so the history leaves them and the workers
 * they own or retired out of every section. They are dropped after `conversations` builds the
 * entries, so an untitled project chat keeps the same "Chat N" label it has elsewhere.
 */
function specConversationIds(chats: readonly OrchestrationChat[]): Set<string> {
  const ids = new Set<string>();
  for (const chat of chats) {
    if (!chat.spec) continue;
    const id = conversationId(chat);
    if (id) ids.add(id);
    for (const worker of [...(chat.workers ?? []), ...(chat.retiredWorkers ?? [])]) ids.add(worker);
  }
  return ids;
}

export function buildChatHistorySections({
  chats,
  runs,
  openProjects,
  customAgents,
  selectedId,
  chatOpen,
  database,
  pending,
  unreadById = {},
}: ChatHistoryModelInput): ChatHistorySection[] {
  const sections: ChatHistorySection[] = [];
  const chatById = new Map(chats.map((chat) => [conversationId(chat), chat]));
  const runById = new Map(runs.map((run) => [run.record.id, run]));
  const specIds = specConversationIds(chats);
  const position = (id: string) => chatById.get(id)?.position;
  const listed = (entries: Conversation[]) =>
    entries.filter(
      (entry) => !specIds.has(entry.id) && !(entry.parentId && specIds.has(entry.parentId)),
    );

  const runStatus = (id: string) => {
    const worker = runById.get(id);
    return (chatById.get(id)?.run ?? worker?.view)?.status ?? worker?.record.status;
  };
  const busy = (id: string) => {
    const status = runStatus(id);
    return status === "running" || status === "queued";
  };

  const toItem = (
    entry: Conversation,
    kind: ChatHistoryItem["kind"],
    groupLabel: string,
    project: OpenProject | undefined,
    busyOwners: ReadonlySet<string>,
  ): ChatHistoryItem => {
    const chat = chatById.get(entry.id);
    const worker = runById.get(entry.id);
    const view = chat?.run ?? worker?.view;
    const approvals = view?.pending.length ?? 0;
    const unread = entry.role === "worker" ? 0 : (unreadById[entry.id] ?? 0);
    const selected = chatOpen && entry.id === selectedId;
    const disabled = pending || (!database && chat?.kind !== "relay" && !worker?.relay);
    const canManage = entry.role === "orchestrator" && chat?.kind !== "relay" && !disabled;
    return {
      id: entry.id,
      rawLabel: entry.label,
      label: itemLabel(entry.label, entry.role, approvals),
      kind: entry.role === "worker" ? "worker" : kind,
      target: { kind: "conversation", id: entry.id },
      ...(entry.parentId ? { parentId: entry.parentId } : {}),
      groupLabel,
      selected,
      disabled,
      canManage,
      projectId: project?.id ?? chat?.projectId,
      projectPath: project?.path,
      agent: chat?.run?.agent ?? worker?.record.agent ?? worker?.view?.agent,
      working: entry.role === "orchestrator" && (busy(entry.id) || busyOwners.has(entry.id)),
      unread,
      approvals,
    };
  };

  /**
   * Rows for one section's entries. A worker lights its owner only through the `parentId` that
   * nests it there, so orphan runs and workers of hidden spec chats light no row.
   */
  const toItems = (
    entries: readonly Conversation[],
    kind: ChatHistoryItem["kind"],
    groupLabel: string,
    project?: OpenProject,
  ): ChatHistoryItem[] => {
    const busyOwners = new Set(
      entries.flatMap((entry) =>
        entry.role === "worker" && entry.parentId && busy(entry.id) ? [entry.parentId] : [],
      ),
    );
    return entries.map((entry) => toItem(entry, kind, groupLabel, project, busyOwners));
  };

  // 1. Built-in Relay and its workers
  const relay = chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
  if (relay) {
    const relayRuns = runs.filter((run) => run.relay?.conversationId === relay.conversationId);
    const entries = listed(conversations([relay], relayRuns, selectedId));
    if (entries.length > 0) {
      sections.push({
        id: "history-relay",
        title: "Relay",
        kind: "relay",
        items: toItems(entries, "relay", "Relay"),
      });
    }
  }

  // 2. Custom Assistants (alphabetically sorted) and their workers
  const activeCustomAgents = customAgents
    .filter((agent) => !agent.archived)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
  if (activeCustomAgents.length > 0) {
    const items: ChatHistoryItem[] = [];
    for (const agent of activeCustomAgents) {
      const chat = chats.find((entry) => entry.customAgentId === agent.id);
      const id = chat && conversationId(chat);
      if (chat && id) {
        const agentRuns = runs.filter((run) => run.relay?.conversationId === chat.conversationId);
        const entries = listed(conversations([chat], agentRuns, selectedId));
        items.push(...toItems(entries, "custom-agent", "Custom Assistants"));
      } else {
        items.push({
          id: `custom-agent:${agent.id}`,
          rawLabel: agent.name,
          label: agent.name,
          kind: "custom-agent",
          target: { kind: "custom-agent", id: agent.id },
          groupLabel: "Custom Assistants",
          selected: false,
          disabled: pending,
          canManage: false,
          working: false,
          unread: 0,
          approvals: 0,
        });
      }
    }
    if (items.length > 0) {
      sections.push({
        id: "history-custom-agents",
        title: "Custom Assistants",
        kind: "custom-agents",
        items,
      });
    }
  }

  // 3. Project chats and workers grouped by open project
  if (openProjects) {
    for (const project of openProjects) {
      const title = pathLabel(project.path);
      const entries = orderChatEntries(
        listed(projectConversations(project, chats, runs, selectedId)),
        position,
      );
      const items: ChatHistoryItem[] = toItems(entries, "project-chat", title, project);
      if (items.length === 0) {
        items.push({
          id: `new-session:${project.id}`,
          rawLabel: "New Session",
          label: "New Session",
          kind: "new-project-session",
          target: { kind: "new-session", projectId: project.id },
          groupLabel: title,
          selected: false,
          disabled: pending || !database,
          canManage: false,
          projectId: project.id,
          projectPath: project.path,
          working: false,
          unread: 0,
          approvals: 0,
        });
      }
      sections.push({
        id: `history-project-${project.id}`,
        title,
        kind: "project",
        projectId: project.id,
        projectPath: project.path,
        items,
      });
    }
  } else {
    const projectEntries = orderChatEntries(
      listed(
        conversations(
          chats.filter((chat) => chat.kind !== "relay"),
          runs.filter((run) => !run.relay),
          selectedId,
        ),
      ),
      position,
    );
    if (projectEntries.length > 0) {
      sections.push({
        id: "history-projects",
        title: "Projects",
        kind: "project",
        items: toItems(projectEntries, "project-chat", "Projects"),
      });
    }
  }

  return sections;
}

export function filterChatHistoryItems(
  sections: readonly ChatHistorySection[],
  query: string,
): ChatHistoryItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const matches: ChatHistoryItem[] = [];
  for (const section of sections) {
    for (const item of section.items) {
      if (item.kind === "new-project-session") continue;
      const haystack = [item.rawLabel, item.label, item.groupLabel, item.projectPath ?? ""]
        .join(" ")
        .toLowerCase();
      if (haystack.includes(normalized)) matches.push(item);
    }
  }
  return matches;
}

/**
 * The conversation rows as keyboard items: letters on a focused row, the palette's item group and
 * previous or next conversation all read these actions
 * (ad-hoc-plans/keyboard-shortcut-system-plan.md, sections 4.3 and 4.4).
 */
export function conversationItemSource(
  sections: () => readonly ChatHistorySection[],
  pending: () => boolean,
  handlers: {
    rename(item: ChatHistoryItem): void;
    archive(item: ChatHistoryItem): void;
    open(item: ChatHistoryItem): void;
    /** Moves a project chat within its project (Alt+Up, Alt+Down). */
    move?(item: ChatHistoryItem, kind: ChatMoveKind): void;
  },
): ItemSource {
  const items = () =>
    sections().flatMap((section) =>
      section.items.filter((item) => item.kind !== "new-project-session" && !item.disabled),
    );
  return {
    kind: "conversation",
    describe: (itemId) => {
      const item = items().find((entry) => entry.id === itemId);
      if (!item) return undefined;
      const reason = pending() ? "Wait for the current action to finish" : undefined;
      const action = (command: string, label: string, run: (item: ChatHistoryItem) => void) => ({
        command,
        label,
        disabled: reason !== undefined,
        reason,
        run: () => run(item),
      });
      const order = handlers.move && item.canManage ? reorderable(sections(), item.id) : undefined;
      const move = (kind: ChatMoveKind, command: string, label: string) => {
        const blocked = !order || !chatMove(order.ids, item.id, kind);
        return {
          ...action(command, label, (entry) => handlers.move?.(entry, kind)),
          ...(reason === undefined && blocked
            ? {
                disabled: true,
                reason: kind === "up" ? "Already the first chat" : "Already the last chat",
              }
            : {}),
        };
      };
      return {
        title: item.rawLabel,
        actions: item.canManage
          ? [
              action("conversation.rename", "Rename", handlers.rename),
              action("conversation.archive", "Archive", handlers.archive),
              ...(order
                ? [
                    move("up", "conversation.move-up", "Move up"),
                    move("down", "conversation.move-down", "Move down"),
                  ]
                : []),
            ]
          : [],
      };
    },
    order: () =>
      items().map((item) => ({
        id: item.id,
        selected: item.selected,
        open: () => handlers.open(item),
      })),
  };
}

/**
 * The project and chat order a project chat row can be moved within: only rows of an open
 * project's section, since a reorder names its project.
 */
export function reorderable(
  sections: readonly ChatHistorySection[],
  itemId: string,
): { sectionId: string; projectId: string; ids: string[] } | undefined {
  for (const section of sections) {
    const item = section.items.find((entry) => entry.id === itemId);
    if (!item) continue;
    if (section.kind !== "project" || !section.projectId || item.kind !== "project-chat")
      return undefined;
    return { sectionId: section.id, projectId: section.projectId, ids: chatOrder(section.items) };
  }
  return undefined;
}
