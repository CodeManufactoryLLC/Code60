import type {
  AgentHandle,
  AssistantHandle,
  CustomAgentSummary,
  DesktopRun,
  OpenProject,
  OrchestrationChat,
} from "../bridge/index.js";
import { type AgentActivity, agentActivity, isAtWork, monitoredAgents } from "./agent-activity.js";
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
  /** The Custom Assistant this row opens, for its Edit, Archive and Restore actions. */
  assistant?: AssistantRef | undefined;
  /** Provider that runs this conversation, from its own run snapshot; absent before one starts. */
  agent?: string | undefined;
  /** Randomly generated origami handle for project chats, workers, and custom assistants; absent for Relay. */
  handle?: AgentHandle | AssistantHandle | undefined;
  /** The run is starting or taking a turn; a run waiting on an approval is not working. */
  working: boolean;
  /** What its activity diamond names: its own turn, else agents it dispatched still at work. */
  activity: AgentActivity;
  unread: number;
  approvals: number;
}

/** A Custom Assistant as its history row's actions name it. */
export interface AssistantRef {
  id: string;
  revision: number;
  archived: boolean;
}

export interface ChatHistorySection {
  id: string;
  title: string;
  kind: "relay" | "custom-agents" | "archived-assistants" | "project";
  projectId?: string | undefined;
  projectPath?: string | undefined;
  items: ChatHistoryItem[];
}

export interface ChatHistoryModelInput {
  chats: readonly OrchestrationChat[];
  runs: readonly DesktopRun[];
  loadedProjects: readonly OpenProject[] | undefined;
  customAgents: readonly CustomAgentSummary[];
  selectedId: string | undefined;
  chatOpen: boolean;
  database: string | null;
  pending: boolean;
  unreadById?: Readonly<Record<string, number>> | undefined;
  /**
   * Assistants are managed here: their group shows with none yet, so New Assistant has a place,
   * and archived assistants show in their own group to restore.
   */
  manageAssistants?: boolean | undefined;
}

function itemLabel(
  rawLabel: string,
  role: "orchestrator" | "worker",
  unread: number,
  approvals: number,
): string {
  const base = role === "worker" ? `↳ ${rawLabel}` : rawLabel;
  const parts: string[] = [];
  if (unread > 0) parts.push(`${unread} unread`);
  if (approvals > 0) parts.push(`${approvals} waiting`);
  return parts.length > 0 ? `${base} (${parts.join(", ")})` : base;
}

export function buildChatHistorySections({
  chats,
  runs,
  loadedProjects,
  customAgents,
  selectedId,
  chatOpen,
  database,
  pending,
  unreadById = {},
  manageAssistants = false,
}: ChatHistoryModelInput): ChatHistorySection[] {
  const sections: ChatHistorySection[] = [];
  const chatById = new Map(chats.map((chat) => [conversationId(chat), chat]));
  const runById = new Map(runs.map((run) => [run.record.id, run]));

  const toItem = (
    entry: Conversation,
    kind: ChatHistoryItem["kind"],
    groupLabel: string,
    project?: OpenProject,
  ): ChatHistoryItem => {
    const chat = chatById.get(entry.id);
    const worker = runById.get(entry.id);
    const view = chat?.run ?? worker?.view;
    const status = view?.status ?? worker?.record.status;
    const approvals = view?.pending.length ?? 0;
    const unread = entry.role === "worker" ? 0 : (unreadById[entry.id] ?? 0);
    const selected = chatOpen && entry.id === selectedId;
    const disabled = pending || (!database && chat?.kind !== "relay" && !worker?.relay);
    const canManage = entry.role === "orchestrator" && chat?.kind !== "relay" && !disabled;
    const itemKind: ChatHistoryItem["kind"] = entry.role === "worker" ? "worker" : kind;
    const handle =
      itemKind === "worker"
        ? worker?.record.handle
        : itemKind === "project-chat"
          ? chat?.handle
          : undefined;
    return {
      id: entry.id,
      rawLabel: entry.label,
      label: itemLabel(entry.label, entry.role, unread, approvals),
      kind: itemKind,
      target: { kind: "conversation", id: entry.id },
      groupLabel,
      selected,
      disabled,
      canManage,
      projectId: project?.id ?? chat?.projectId,
      projectPath: project?.path,
      agent: chat?.run?.agent ?? worker?.record.agent ?? worker?.view?.agent,
      ...(handle ? { handle } : {}),
      working: isAtWork(status),
      activity: agentActivity(
        isAtWork(status),
        entry.role === "worker" ? 0 : monitoredAgents(chat, runs),
      ),
      unread,
      approvals,
    };
  };

  // 1. Built-in Relay and its workers
  const relay = chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
  if (relay) {
    const relayRuns = runs.filter((run) => run.relay?.conversationId === relay.conversationId);
    const entries = conversations([relay], relayRuns, selectedId);
    if (entries.length > 0) {
      sections.push({
        id: "history-relay",
        title: "Relay",
        kind: "relay",
        items: entries.map((entry) => toItem(entry, "relay", "Relay")),
      });
    }
  }

  // 2. Custom Assistants (alphabetically sorted) and their workers
  const byName = (a: CustomAgentSummary, b: CustomAgentSummary) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
    a.name.localeCompare(b.name) ||
    a.id.localeCompare(b.id);
  const ref = (agent: CustomAgentSummary): AssistantRef => ({
    id: agent.id,
    revision: agent.revision,
    archived: agent.archived,
  });
  const agentRow = (agent: CustomAgentSummary, groupLabel: string): ChatHistoryItem => ({
    id: `custom-agent:${agent.id}`,
    rawLabel: agent.name,
    label: agent.name,
    kind: "custom-agent",
    target: { kind: "custom-agent", id: agent.id },
    groupLabel,
    selected: false,
    disabled: pending,
    canManage: false,
    assistant: ref(agent),
    ...(agent.handle ? { handle: agent.handle } : {}),
    working: false,
    activity: { kind: "idle" },
    unread: 0,
    approvals: 0,
  });
  const activeCustomAgents = customAgents.filter((agent) => !agent.archived).sort(byName);
  if (activeCustomAgents.length > 0 || manageAssistants) {
    const items: ChatHistoryItem[] = [];
    for (const agent of activeCustomAgents) {
      const chat = chats.find((entry) => entry.customAgentId === agent.id);
      const id = chat && conversationId(chat);
      if (chat && id) {
        const agentRuns = runs.filter((run) => run.relay?.conversationId === chat.conversationId);
        const entries = conversations([chat], agentRuns, selectedId);
        for (const entry of entries) {
          const item = toItem(entry, "custom-agent", "Custom Assistants");
          items.push(
            item.kind === "worker"
              ? item
              : {
                  ...item,
                  assistant: ref(agent),
                  ...(agent.handle ? { handle: agent.handle } : {}),
                },
          );
        }
      } else {
        items.push(agentRow(agent, "Custom Assistants"));
      }
    }
    sections.push({
      id: "history-custom-agents",
      title: "Custom Assistants",
      kind: "custom-agents",
      items,
    });
  }
  const archivedCustomAgents = manageAssistants
    ? customAgents.filter((agent) => agent.archived).sort(byName)
    : [];
  if (archivedCustomAgents.length > 0) {
    sections.push({
      id: "history-archived-assistants",
      title: "Archived Assistants",
      kind: "archived-assistants",
      items: archivedCustomAgents.map((agent) => agentRow(agent, "Archived Assistants")),
    });
  }

  // 3. Project chats and workers grouped by open project
  if (loadedProjects) {
    for (const project of loadedProjects) {
      const title = pathLabel(project.path);
      const entries = projectConversations(project, chats, runs, selectedId);
      const items: ChatHistoryItem[] = entries.map((entry) =>
        toItem(entry, "project-chat", title, project),
      );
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
          activity: { kind: "idle" },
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
    const projectEntries = conversations(
      chats.filter((chat) => chat.kind !== "relay"),
      runs.filter((run) => !run.relay),
      selectedId,
    );
    if (projectEntries.length > 0) {
      sections.push({
        id: "history-projects",
        title: "Projects",
        kind: "project",
        items: projectEntries.map((entry) => toItem(entry, "project-chat", "Projects")),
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
 * previous or next conversation all read these actions.
 */
export function conversationItemSource(
  sections: () => readonly ChatHistorySection[],
  pending: () => boolean,
  handlers: {
    rename(item: ChatHistoryItem): void;
    archive(item: ChatHistoryItem): void;
    open(item: ChatHistoryItem): void;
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
      const reason = pending() ? "Busy" : undefined;
      const action = (command: string, label: string, run: (item: ChatHistoryItem) => void) => ({
        command,
        label,
        disabled: reason !== undefined,
        reason,
        run: () => run(item),
      });
      return {
        title: item.rawLabel,
        actions: item.canManage
          ? [
              action("conversation.rename", "Rename", handlers.rename),
              action("conversation.archive", "Archive", handlers.archive),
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
