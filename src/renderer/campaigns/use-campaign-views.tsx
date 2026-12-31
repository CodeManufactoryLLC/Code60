import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type ApplicationClient,
  type CampaignAnswer,
  type CampaignLimits,
  type CampaignQuestion,
  type CampaignSummary,
  type DesktopRun,
  loadedProjects,
} from "../../bridge/index.js";
import type { AssistantManager } from "../chat-history-assistants.js";
import type { StripDocument } from "../chat-tab-strip.js";
import { conversationId, shownChatKey } from "../chats.js";
import { type DecisionItem, DecisionStack } from "../decision-stack.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import type { NavigationActions } from "../navigation-actions.js";
import type { ShownSnapshot } from "../shown-view.js";
import { campaignTreeOpener } from "../tree-open-model.js";
import type { CampaignHomeAgentTarget } from "./campaign-agent-chat-modal.js";
import { AssistantHeader, SideChatHeader } from "./campaign-assistant.js";
import { CampaignBrief } from "./campaign-brief.js";
import { ConfirmationCard } from "./campaign-confirmations.js";
import { CampaignHeader } from "./campaign-header.js";
import { CampaignHome } from "./campaign-home.js";
import { CampaignList } from "./campaign-list.js";
import {
  type CampaignItem,
  type CampaignTabAction,
  type CampaignTabs,
  type CampaignView,
  campaignTab,
  campaignViews,
  hasMember,
  noCampaignTabs,
  provisionalTitle,
  rowKey,
  updateWindowCampaignTabs,
  workerCampaign,
  workerParent,
  workspaceCampaign,
} from "./campaign-model.js";
import {
  createdTaskEdit,
  PullView,
  type TaskEdit,
  TaskView,
  WorkspaceFileView,
} from "./campaign-panel.js";
import { QuestionCard } from "./campaign-questions.js";
import { CampaignRulesCard, proposalTitle, RuleProposalCard } from "./campaign-rules.js";
import { campaignsApi, useCampaigns, usePullRefresh, useVisits } from "./campaigns-api.js";
import { CreateCampaignDialog } from "./create-campaign.js";
import type { WorkspaceSource } from "./workspace-browser.js";

interface Context {
  api: ApplicationClient;
  snapshot: ShownSnapshot | undefined;
  runs: readonly DesktopRun[];
  workerId: string | undefined;
  navigation: NavigationActions;
  /** Goes up at every open of a conversation, wherever it starts. */
  conversationOpens: number;
  /** The window's requested chat key, which may differ from a temporary fallback. */
  openedChat: string | undefined;
  requestedWorkerId?: string | undefined;
  blank: boolean;
  dismissBlank(): void;
  showChats(): void;
  /** The Chats page is on screen. */
  shown: boolean;
  /** Adds, edits, archives and restores assistants. */
  assistants: AssistantManager | undefined;
  /** Opens a single-agent chat modal when an agent is clicked from Campaign Home. */
  onHomeAgent?: ((target: CampaignHomeAgentTarget) => void) | undefined;
  notify(text: string, tone?: "error"): void;
}

export interface ActiveHistoryTarget {
  key: string;
  section: "chats" | "campaigns";
}

/** Classifies whether the currently displayed conversation belongs to Campaigns or normal Chats. */
export function classifyHistoryTarget(options: {
  snapshot: Pick<ShownSnapshot, "chat"> | undefined;
  workerId: string | undefined;
  shownId: string | undefined;
  shownAssistant: string | undefined;
  chatCampaignId: string | undefined;
  connected: boolean;
  viewsLoaded: boolean;
}): ActiveHistoryTarget | undefined {
  const { snapshot, workerId, shownId, shownAssistant, chatCampaignId, connected, viewsLoaded } =
    options;
  if (chatCampaignId)
    return {
      key: `campaign:${shownAssistant ?? shownId ?? chatCampaignId}`,
      section: "campaigns",
    };
  if (!snapshot) return undefined;
  if (!workerId && snapshot.chat.kind === "relay")
    return { key: `chat:${shownId ?? "relay"}`, section: "chats" };
  if (!workerId && !snapshot.chat.campaign && !snapshot.chat.customAgentId)
    return { key: `chat:${shownId ?? "project"}`, section: "chats" };
  if (!connected || viewsLoaded)
    return { key: `chat:${shownAssistant ?? shownId ?? "other"}`, section: "chats" };
  return undefined;
}

/** The parts of the Chats page that belong to campaigns. */
export interface CampaignParts {
  /** Every campaign as an accordion, for the Campaigns history's search text, unread counts and kept tabs. */
  list(
    query: string,
    unread?: Readonly<Record<string, number>>,
    keptChats?: ReadonlySet<string>,
  ): ReactNode;
  /** Opens the Create Campaign dialog. */
  create(): void;
  /** Ensures a campaign's Work Owner chat exists without navigating the main workspace. */
  ensureOwner(campaignId: string): Promise<void>;
  /** Opens a campaign's Work Owner chat in the main workspace. */
  openOwner(campaignId: string): void;
  /** Which sidebar history section the currently shown chat belongs to, if resolved. */
  activeTarget: ActiveHistoryTarget | undefined;
  header: ReactNode;
  /** Where the shown chat puts its timers; undefined when no header is shown for it. */
  timerTarget: HTMLElement | null | undefined;
  /** Everything the campaign waits on from the person, as one list: for Campaign Home. */
  questions: ReactNode;
  /** The same decisions one by one, for the chat to order with its own cards. */
  decisions: readonly DecisionItem[];
  /** Said above the decisions: an answer that is saved but did not reach the Work Owner. */
  decisionNotice: ReactNode;
  /** What is open as tabs from the shown chat's campaign. */
  documents: CampaignDocuments | undefined;
  dialog: ReactNode;
  /** The shown Work Owner's or assistant's campaign workspace, for its Workspace tab. */
  workspace: WorkspaceSource | undefined;
  /** Campaign Home for the Sidecar tab of the chat on show. */
  sidecarHome: SidecarHome;
  /**
   * What an open Campaign Home tab says while `sidecarHome` is unknown: that the campaign is
   * loading, or why reading the campaigns failed. Null otherwise.
   */
  sidecarHomeStatus: ReactNode;
}

/**
 * What a chat's Campaign Home tab shows: the Home of the campaign the chat belongs to, as its
 * Work Owner's, an assistant's or a subagent's chat, or that the campaign is archived. `none` for
 * a chat of no campaign, and `unknown` until the campaigns have been read.
 */
type SidecarHome = "unknown" | "none" | { campaign: string; archived: boolean; node: ReactNode };

/** Campaign Home, tasks, Workspace files and pull requests in the main tab strip. */
interface CampaignDocuments {
  tabs: readonly StripDocument[];
  /** The one that fills the work area in the chat's place, if one does. */
  active: number | null;
  act(action: Exclude<CampaignTabAction, { type: "open" | "added" | "exit" }>): void;
  /** The active one's view. */
  view: ReactNode;
}

export function useCampaignViews({
  api: client,
  snapshot,
  runs,
  workerId,
  navigation,
  conversationOpens,
  openedChat,
  requestedWorkerId,
  blank,
  dismissBlank,
  showChats,
  shown,
  assistants,
  onHomeAgent,
  notify,
}: Context): CampaignParts {
  const api = campaignsApi(client);
  const epoch = snapshot?.databaseEpoch;
  const connected = !!snapshot?.database;
  const { campaigns, current, error, version, refresh, saveTask } = useCampaigns(
    api,
    connected ? epoch : undefined,
    snapshot?.pluginRevisions?.campaigns ?? 0,
    shown,
  );
  const chats = snapshot?.chats;
  const customAgents = snapshot?.customAgents;
  const views = useMemo(
    () => campaigns && campaignViews(campaigns, chats ?? [], runs, customAgents),
    [campaigns, chats, runs, customAgents],
  );
  // The limits the open Create dialog starts with.
  const [creating, setCreating] = useState<CampaignLimits>();
  const [timerTarget, setTimerTarget] = useState<HTMLElement | null>(null);
  // An answer Code60 recorded but could not deliver; its card is gone, so it is offered here.
  const [unsent, setUnsent] = useState<{ id: string; message: string; error: string }>();
  const shownId = workerId ?? (snapshot && conversationId(snapshot.chat));
  const shownAssistant = workerId ? undefined : snapshot?.chat.customAgentId;
  // The campaign of the conversation on show.
  const chatView = workerId
    ? workerCampaign(views ?? [], chats ?? [], workerId)
    : views?.find((each) =>
        shownAssistant
          ? hasMember(each, shownAssistant)
          : each.summary.id === snapshot?.chat.campaign?.id,
      );
  const key = snapshot && shownChatKey(snapshot.chat);
  const parent = workerId ? workerParent(chats ?? [], workerId) : snapshot?.chat;
  const agentId = parent?.customAgentId;
  const agent = customAgents?.find((each) => each.id === agentId);
  // A missing parent or campaign record is not proof of a move to an ordinary chat.
  const unresolved =
    (workerId && ((!parent && !chatView) || !runs.some((run) => run.record.id === workerId))) ||
    (agentId && !agent) ||
    (!chatView && (parent?.campaign || agent?.campaign));
  // Before the first explicit open the window has no requested chat key.
  // Remember the resolved campaign chat so a fallback cannot count as an exit.
  const [initialChat, setInitialChat] = useState<string>();
  const requested = openedChat ?? (conversationOpens === 0 ? initialChat : undefined);
  const settled =
    shown &&
    !blank &&
    (!requestedWorkerId || requestedWorkerId === workerId) &&
    shownId &&
    !navigation.busy &&
    !navigation.pending &&
    !navigation.conversationPending &&
    (workerId || !requested || requested === key);
  const destination =
    settled && connected && current && !unresolved ? (chatView?.summary.id ?? null) : undefined;
  const view = chatView;
  if (destination && !workerId && conversationOpens === 0 && !initialChat) setInitialChat(key);
  // Each campaign's open tabs, kept while the window is.
  const [tabs, setTabs] = useState<Record<string, CampaignTabs>>({});
  const tabAction = (id: string, action: CampaignTabAction) =>
    setTabs((all) => updateWindowCampaignTabs(all, id, action));
  // Keep the last confirmed campaign while a view is temporary or membership is stale.
  const [visit, setVisit] = useState<string | null>(null);
  // Home may be editing B over A. Only an actual departure from B retires B's pending form.
  const [departures, setDepartures] = useState<Record<string, number>>({});
  if (destination !== undefined && visit !== destination) {
    if (visit) {
      tabAction(visit, { type: "exit" });
      setDepartures((counts) => ({ ...counts, [visit]: (counts[visit] ?? 0) + 1 }));
    }
    setVisit(destination);
  }
  const [opens, setOpens] = useState(conversationOpens);
  const [arriving, setArriving] = useState<{
    item: CampaignItem;
    key: string | undefined;
    startedAt: number;
    ready: boolean;
    ticket: number;
  }>();
  const latestOpen = useRef({ conversationOpens, epoch });
  latestOpen.current = { conversationOpens, epoch };
  const requestId = useRef(0);
  const requestFromBlank = useRef<number | undefined>(undefined);
  const documentOpen = useRef<Promise<boolean> | undefined>(undefined);
  // Leaving the work area or choosing New cancels a document request even when
  // there was no active document for the tab strip to dismiss.
  useLayoutEffect(() => {
    // Returning to the underlying chat or closing New also supersedes a
    // request started there. A successful arrival dismisses New itself.
    if (!shown || blank || requestFromBlank.current === requestId.current) {
      requestId.current++;
      setArriving(undefined);
    }
  }, [shown, blank]);
  const changed = opens !== conversationOpens;
  // Home and its documents can belong to a different campaign than the chat underneath.
  const [foreground, setForeground] = useState<string>();
  const [drafts, setDrafts] = useState(() => new Map<string, unknown>());
  const [tabEpoch, setTabEpoch] = useState(epoch);
  if (tabEpoch !== epoch) {
    setTabEpoch(epoch);
    setInitialChat(undefined);
    setDrafts(new Map());
    setVisit(null);
    setDepartures({});
    setOpens(conversationOpens);
    setTabs({});
    setForeground(undefined);
    setArriving(undefined);
  } else if (changed && settled) {
    setOpens(conversationOpens);
    setForeground(undefined);
    for (const id of Object.keys(tabs))
      if (tabs[id]?.active != null) tabAction(id, { type: "leave" });
  }
  // Wait for both navigation success and the matching owner. Failed requests never
  // enter the tab list, so they cannot remove an existing tab during rollback.
  if (arriving && tabEpoch === epoch) {
    const superseded =
      openedChat && arriving.key
        ? openedChat !== arriving.key
        : settled && destination !== undefined && destination !== arriving.item.campaignId;
    // Once its open settled, another open wins even if it names the same owner
    // and the first request is still waiting for membership.
    if (changed && (superseded || opens !== arriving.startedAt)) {
      setArriving(undefined);
    } else if (
      arriving.ready &&
      destination === arriving.item.campaignId &&
      !workerId &&
      !shownAssistant &&
      (!arriving.key || key === arriving.key)
    ) {
      setArriving(undefined);
      if (chatView && campaignTab(chatView.summary, arriving.item))
        tabAction(destination, { type: "open", item: arriving.item });
    }
  }
  const assistant = view?.assistants.find(({ agent }) => agent.id === shownAssistant)?.agent;
  const sideChat = view?.sideChats.find(({ agent }) => agent.id === shownAssistant)?.agent;
  // A side chat's row is chosen as an assistant's is.
  const member = assistant ?? sideChat;
  const ownerShown = !workerId && !member && snapshot?.chat.campaign?.id === view?.summary.id;
  const headed = !!member || !!(view && ownerShown && !view.summary.archived);

  /** The folder's runtime, loaded first when no window has it open. */
  const projectOf = async (summary: Pick<CampaignSummary, "projectId">) => {
    const known = snapshot?.knownProjects?.find(
      (entry) => entry.id === summary.projectId || entry.instanceId === summary.projectId,
    );
    const loaded = known && loadedProjects(snapshot ?? {}).find(({ path }) => path === known.path);
    if (loaded) return loaded.id;
    if (!known) throw new Error("This campaign's project is not known here.");
    return client.openProject(known.path, epoch);
  };
  /** The campaign's Work Owner with its history loaded, started when it has none. */
  const ensureOwner = async (
    summary: Pick<CampaignSummary, "id" | "projectId">,
    valid = () => true,
  ) => {
    if (!valid()) return;
    const projectId = await projectOf(summary);
    if (!valid()) return;
    const opened = await client.orchestrationChatAction({
      type: "new",
      projectId,
      campaign: { id: summary.id },
    });
    if (!valid()) return;
    if (opened?.type !== "chat-opened" || !opened.id)
      throw new Error("Could not open this campaign's Work Owner.");
    await client.orchestrationChatAction({ type: "open", projectId, id: opened.id });
    if (valid()) return { projectId, id: opened.id };
  };
  const show = async (summary: Pick<CampaignSummary, "id" | "projectId">, valid = () => true) => {
    const owner = views?.find((entry) => entry.summary.id === summary.id)?.owner;
    const id = owner && !owner.archived ? conversationId(owner) : undefined;
    if (id) return navigation.open({ kind: "conversation", id }, { stillWanted: valid });
    const unchanged = navigation.checkpoint();
    const wanted = () => unchanged() && valid();
    const prepared = await ensureOwner(summary, wanted);
    if (!prepared || !wanted()) return false;
    const { projectId } = prepared;
    return navigation.chatAction(
      { type: "new", projectId, campaign: { id: summary.id } },
      { stillWanted: valid },
    );
  };
  const attempt = (operation: () => Promise<unknown>) =>
    void operation().catch((cause) => notify(errorMessage(cause), "error"));
  const identity = (summary: CampaignSummary) => {
    if (epoch === undefined) throw new Error("Connect to a database first.");
    return { projectId: summary.projectId, databaseEpoch: epoch, id: summary.id };
  };
  const find = (id: string) => campaigns?.find((entry) => entry.id === id);

  const deliver = async (id: string, message: string) => {
    const summary = find(id);
    if (!summary) return;
    try {
      const owner = await ensureOwner(summary);
      if (!owner) return;
      await client.orchestrationChatAction({ type: "send", id: owner.id, text: message });
      setUnsent(undefined);
    } catch (cause) {
      setUnsent({ id, message, error: errorMessage(cause) });
    }
  };

  const summary = view?.summary;
  const foregroundView =
    foreground && tabs[foreground]?.active != null
      ? views?.find((entry) => entry.summary.id === foreground && !entry.summary.archived)
      : undefined;
  const documentView = foregroundView ?? chatView;
  const documentSummary = documentView?.summary;
  const present =
    shown && documentSummary && !documentSummary.archived && epoch !== undefined
      ? identity(documentSummary)
      : undefined;
  usePullRefresh(api, present);
  useVisits(api, present);
  // A brief the person closed stays closed; a newer one opens.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const briefKey = `${summary?.id}:${summary?.brief?.at}`;
  const openLink = useCallback((link: { url: string }) => client.openWebLink(link), [client]);
  /** Home opens independently. Its links stay in the same campaign’s work area. */
  const open = (next: CampaignItem) => {
    const id = next.campaignId;
    const target = find(id);
    if (!target || (next.kind === "home" && target.archived) || !campaignTab(target, next)) return;
    if (next.kind === "home" || documentSummary?.id === id || chatView?.summary.id === id) {
      requestId.current++;
      if (documentSummary && documentSummary.id !== id)
        tabAction(documentSummary.id, { type: "leave" });
      setForeground(next.kind === "home" || foregroundView?.summary.id === id ? id : undefined);
      if (next.kind === "home") {
        if (!shown) void navigation.open({ kind: "page", id: "chat" });
      } else {
        if (!shown) showChats();
        if (blank) dismissBlank();
      }
      setArriving(undefined);
      tabAction(id, { type: "open", item: next });
      return;
    }
    // History is loaded once per destination. New choices for that same open
    // replace just its item, without asking the busy navigator to start again.
    if (arriving && arriving.ticket === requestId.current && arriving.item.campaignId === id) {
      setArriving((now) => (now?.ticket === arriving.ticket ? { ...now, item: next } : now));
      return;
    }
    const ticket = ++requestId.current;
    if (blank) requestFromBlank.current = ticket;
    const owner = views?.find((entry) => entry.summary.id === id)?.owner;
    const request = {
      ticket,
      item: next,
      startedAt: conversationOpens,
      key: owner && !owner.archived ? shownChatKey(owner) : undefined,
      ready: false,
    };
    setArriving(request);
    attempt(async () => {
      let success = false;
      try {
        const wanted = () =>
          latestOpen.current.epoch === epoch &&
          latestOpen.current.conversationOpens === conversationOpens &&
          requestId.current === ticket;
        // Only wait for our own superseded navigation. The navigator rejects
        // concurrent opens, and an unrelated open must never be replayed over.
        const previous = documentOpen.current;
        if (previous && navigation.busy) {
          const unchanged = navigation.checkpoint();
          await previous.catch(() => false);
          if (!unchanged() || !wanted()) return;
        }
        const opening = show(target, wanted);
        documentOpen.current = opening;
        try {
          success = await opening;
        } finally {
          if (documentOpen.current === opening) documentOpen.current = undefined;
        }
        if (
          success &&
          blank &&
          latestOpen.current.epoch === epoch &&
          requestId.current === ticket
        ) {
          requestFromBlank.current = undefined;
          dismissBlank();
        }
      } finally {
        setArriving((now) =>
          now?.ticket !== ticket ? now : success ? { ...now, ready: true } : undefined,
        );
      }
    });
  };
  const openAgent = (id: string) => {
    void navigation.open({ kind: "conversation", id });
  };

  // Leave out a task or pull request until it can be read.
  const openTabs = (documentSummary && tabs[documentSummary.id]) || noCampaignTabs;
  const documentTabs = useMemo(
    () =>
      documentSummary
        ? openTabs.entries.flatMap(({ id, item }) => {
            const tab = campaignTab(documentSummary, item);
            return tab ? [{ id, ...tab }] : [];
          })
        : [],
    [documentSummary, openTabs],
  );
  const activeTab = documentTabs.some(({ id }) => id === openTabs.active)
    ? openTabs.entries.find(({ id }) => id === openTabs.active)
    : undefined;
  // A replacement can itself be closed before the original write settles.
  // Keep the last form identity even when it is no longer in the tab list.
  const latest = useRef({ departures, epoch, forms: new Map<string, typeof activeTab>() });
  // A saved task can be opened before the create's list refresh finishes.
  // Remember edits even after a save or discard removes the retained draft.
  const editsDuringCreate = useRef(new Map<string, Set<string>>());
  useLayoutEffect(() => {
    const { forms } = latest.current;
    if (epoch !== latest.current.epoch) {
      forms.clear();
      editsDuringCreate.current.clear();
    }
    if (activeTab?.item.kind === "new-task" && forms.get(activeTab.item.campaignId) !== activeTab) {
      const edit = drafts.get(rowKey(activeTab.item)) as TaskEdit | undefined;
      if (edit?.pending) edit.pending.inherited ??= edit.draft;
      forms.set(activeTab.item.campaignId, activeTab);
    }
    latest.current = { departures, epoch, forms };
  }, [departures, epoch, activeTab, drafts]);
  const activeItem = activeTab?.item;
  const activeKey = activeItem ? rowKey(activeItem) : "";
  const editor = useRef<{ key: string; receive(edit: TaskEdit): void } | undefined>(undefined);
  const kept = useMemo(
    () => ({
      get: () => drafts.get(activeKey),
      onTransfer: (receive: (edit: TaskEdit) => void) => {
        editor.current = { key: activeKey, receive };
        return () => {
          editor.current = undefined;
        };
      },
      set: (value: unknown) => {
        if (value === undefined) drafts.delete(activeKey);
        else {
          drafts.set(activeKey, value);
          if (activeItem?.kind === "task")
            editsDuringCreate.current.get(activeItem.campaignId)?.add(activeItem.taskId);
        }
      },
    }),
    [activeKey, activeItem, drafts],
  );
  const document = (
    summary: CampaignSummary,
    item: Exclude<CampaignItem, { kind: "home" }>,
  ): ReactNode => {
    if (item.kind === "file")
      return (
        <WorkspaceFileView
          key={activeKey}
          kept={kept}
          path={item.path}
          version={version}
          readFile={async (path) => api.readFile({ ...identity(summary), path })}
          openLink={openLink}
          onSave={(path, text, expected) =>
            api.writeFile({ ...identity(summary), path, text, expected })
          }
        />
      );
    if (item.kind === "pull") {
      const pull = summary.pullRequests.find(({ number }) => number === item.number);
      return pull ? <PullView key={activeKey} pull={pull} openLink={openLink} /> : null;
    }
    const campaignId = summary.id;
    return (
      <TaskView
        key={activeKey}
        kept={kept}
        saved={
          item.kind === "task"
            ? summary.tasks.find(({ task }) => task.id === item.taskId)
            : undefined
        }
        agents={documentView?.agents ?? []}
        onSave={async (changes, base) => {
          const submitted = kept.get();
          const writing = saveTask({
            ...identity(summary),
            ...(base ? { taskId: base.task.id, expected: base.digest } : {}),
            changes,
          });
          if (base || !activeTab) return writing;
          const edited = new Set<string>();
          editsDuringCreate.current.set(campaignId, edited);
          try {
            const saved = await writing;
            if (latestOpen.current.epoch !== epoch) return saved;
            const item = { kind: "task", campaignId, taskId: saved.task.id } as const;
            const retained = kept.get();
            if (retained !== submitted && !edited.has(item.taskId)) {
              const edit = createdTaskEdit(submitted, retained, saved);
              if (!edit) return saved;
              const key = rowKey(item);
              drafts.set(key, edit);
              if (editor.current?.key === key) editor.current.receive(edit);
            }
            // The original edits follow the task. A replacement keeps its
            // own tab and settles the inherited submission in TaskView.
            if (latest.current.forms.get(campaignId) !== activeTab) return saved;
            kept.set(undefined);
            tabAction(campaignId, {
              type: "added",
              form: activeTab,
              departed: latest.current.departures[campaignId] !== departures[campaignId],
              item,
            });
            return saved;
          } finally {
            if (editsDuringCreate.current.get(campaignId) === edited)
              editsDuringCreate.current.delete(campaignId);
          }
        }}
        onAgent={openAgent}
        onFile={(path) => open({ kind: "file", campaignId, path })}
        onPull={(number) => open({ kind: "pull", campaignId, number })}
      />
    );
  };
  const workspaceOf = workspaceCampaign(views ?? [], snapshot?.chat, workerId);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const openWith = snapshot?.openWith === true;
  const workspaceId = workspaceOf?.id;
  const workspaceProject = workspaceOf?.projectId;
  const workspaceTitle = workspaceOf?.title;
  // The tree's menu keeps one opener while the campaign stays; a refresh does not replace it.
  const workspaceBase = useMemo(() => {
    if (!workspaceId || !workspaceProject || epoch === undefined) return undefined;
    const campaign = { projectId: workspaceProject, databaseEpoch: epoch, id: workspaceId };
    return {
      key: `${epoch}:${workspaceId}`,
      list: (path: string) => api.files({ ...campaign, path }),
      read: (path: string) => api.readFile({ ...campaign, path }),
      opener: campaignTreeOpener(api, campaign, openWith, (text) =>
        notifyRef.current(text, "error"),
      ),
    };
  }, [api, epoch, workspaceId, workspaceProject, openWith]);
  const workspace = useMemo(
    (): WorkspaceSource | undefined =>
      workspaceBase && { ...workspaceBase, title: workspaceTitle ?? "", version },
    [workspaceBase, workspaceTitle, version],
  );
  // A rule proposal's card shows only in the chat of the agent that proposed it (A-006).
  const ruleCards =
    summary && !summary.archived
      ? summary.ruleProposals.filter(({ chat }) =>
          assistant
            ? chat.kind === "assistant" && chat.id === assistant.id
            : ownerShown && chat.kind === "owner",
        )
      : [];
  const proposals: DecisionItem[] = summary
    ? ruleCards.map((proposal) => ({
        id: proposal.id,
        kind: "rule",
        title: proposalTitle(proposal, summary.rules),
        askedAt: proposal.createdAt,
        asker: proposal.agent,
        node: (
          <RuleProposalCard
            proposal={proposal}
            rules={summary.rules}
            onAnswer={async (answer) => {
              await api.answerRule({ ...identity(summary), proposalId: proposal.id, ...answer });
              await refresh();
            }}
          />
        ),
      }))
    : [];
  // An answer that is saved but did not reach the Work Owner: said above the cards.
  const noticeOf = (summary: CampaignSummary): ReactNode =>
    unsent?.id === summary.id ? (
      <ErrorNotice
        title="Your answer is saved but did not reach the Work Owner."
        message={unsent.error}
        action={{
          label: "Send Again",
          onClick: () => void deliver(unsent.id, unsent.message),
        }}
      />
    ) : null;
  const decisionNotice: ReactNode = summary && ownerShown ? noticeOf(summary) : null;
  // What the Work Owner waits on, each with when it was asked, so the chat can put every kind of
  // decision in one list, oldest first.
  const askedOf = (summary: CampaignSummary): DecisionItem[] => [
    ...summary.confirmations.map(
      (action): DecisionItem => ({
        id: action.id,
        kind: "delivery",
        title: action.title,
        askedAt: action.askedAt,
        asker: "Work Owner",
        node: (
          <ConfirmationCard
            action={action}
            openLink={openLink}
            onConfirm={async (action, confirmed) => {
              const { message } = await api.confirm({
                ...identity(summary),
                actionId: action.id,
                confirmed,
              });
              await deliver(summary.id, message);
              await refresh();
            }}
          />
        ),
      }),
    ),
    ...summary.questions.map(
      (question): DecisionItem => ({
        id: question.id,
        kind: "question",
        title: question.path ?? question.question,
        askedAt: question.askedAt,
        asker: "Work Owner",
        node: (
          <QuestionCard
            question={question}
            // The file of the campaign that asks, which for a Sidecar tab is the tab's own.
            readFile={async (path) => api.readFile({ ...identity(summary), path })}
            openLink={openLink}
            onOpenFile={(path) => open({ kind: "file", campaignId: summary.id, path })}
            onAnswer={async (question: CampaignQuestion, answer: CampaignAnswer, note: string) => {
              const { message } = await api.answer({
                ...identity(summary),
                questionId: question.id,
                answer,
                ...(note ? { note } : {}),
              });
              await deliver(summary.id, message);
              await refresh();
            }}
          />
        ),
      }),
    ),
  ];
  const asked = summary && ownerShown ? askedOf(summary) : [];
  const decisions: DecisionItem[] = [...asked, ...proposals];
  /** What Home lists as waiting on the person for one campaign: its notice, then its cards. */
  const waitingOf = (summary: CampaignSummary): ReactNode => {
    const notice = noticeOf(summary);
    const items = askedOf(summary);
    return notice || items.length ? (
      <>
        {notice}
        <DecisionStack items={items} />
      </>
    ) : null;
  };
  const questions: ReactNode =
    decisionNotice || decisions.length ? (
      <>
        {decisionNotice}
        <DecisionStack items={decisions} />
      </>
    ) : null;
  /** Campaign Home of one campaign, with what waits on the person there. */
  const homeOf = (view: CampaignView, waiting: ReactNode, page = false): ReactNode => (
    <CampaignHome
      key={`${epoch}:${view.summary.id}`}
      view={view}
      settings={
        page
          ? {
              onRename: async (title) => {
                await api.rename({ ...identity(view.summary), title });
                await refresh();
              },
              onLimits: async (limits, asDefault) => {
                await api.setLimits({ ...identity(view.summary), limits, asDefault });
                await refresh();
              },
              onArchive: async () => {
                await api.archive({ ...identity(view.summary), archived: true });
                tabAction(view.summary.id, { type: "leave" });
                await refresh();
              },
            }
          : undefined
      }
      questions={waiting}
      rules={
        <CampaignRulesCard
          rules={view.summary.rules}
          history={view.summary.ruleHistory}
          onSave={async (save) => {
            await api.saveRule({ ...identity(view.summary), ...save });
            await refresh();
          }}
        />
      }
      onOwner={() =>
        onHomeAgent
          ? onHomeAgent({ kind: "owner", campaignId: view.summary.id })
          : attempt(() => show(view.summary))
      }
      onAgent={(runId) =>
        onHomeAgent
          ? onHomeAgent({
              kind: "agent",
              campaignId: view.summary.id,
              runId,
              label: view.agents.find((agent) => agent.id === runId)?.label,
            })
          : openAgent(runId)
      }
      onAssistant={(id) =>
        onHomeAgent
          ? onHomeAgent({
              kind: "assistant",
              campaignId: view.summary.id,
              assistantId: id,
              label:
                view.assistants.find(({ agent }) => agent.id === id)?.agent.name ??
                view.sideChats.find(({ agent }) => agent.id === id)?.agent.name,
            })
          : void navigation.open({ kind: "custom-agent", id })
      }
      onItem={open}
    />
  );
  const documents: CampaignDocuments | undefined = documentView && {
    tabs: documentTabs,
    active: activeTab?.id ?? null,
    act: (action) => {
      // Reordering and closing a background tab leave the destination unchanged.
      if (action.type !== "move" && (action.type !== "close" || action.id === openTabs.active)) {
        requestId.current++;
        setArriving(undefined);
      }
      tabAction(documentView.summary.id, action);
    },
    view:
      activeItem?.kind === "home"
        ? homeOf(documentView, waitingOf(documentView.summary), true)
        : activeItem
          ? document(documentView.summary, activeItem)
          : null,
  };
  // The Sidecar tab shows the campaign of the chat on show, whichever of its chats that is, with
  // the same waiting questions and confirmations Home lists for it.
  // A chat Code60 itself ties to a campaign, or a subagent whose run is not listed yet, is not
  // called a chat of no campaign just because the page has not caught up with it.
  const tied = workerId
    ? !runs.some((run) => run.record.id === workerId)
    : !!snapshot?.chat.campaign?.id ||
      !!customAgents?.find((agent) => agent.id === shownAssistant)?.campaign;

  const sidecarHome: SidecarHome = !chatView
    ? connected && (views === undefined || tied)
      ? "unknown"
      : "none"
    : {
        campaign: chatView.summary.id,
        archived: chatView.summary.archived,
        node: chatView.summary.archived ? (
          <p className="file-panel-empty" role="status">
            This campaign is archived.
          </p>
        ) : (
          homeOf(chatView, waitingOf(chatView.summary))
        ),
      };
  const sidecarHomeStatus: ReactNode =
    sidecarHome !== "unknown" ? null : error ? (
      <ErrorNotice message={error} />
    ) : (
      <p className="files-status" role="status">
        Loading campaign…
      </p>
    );
  // A project that is not loaded is loaded when its Work Owner starts.
  const projects = (snapshot?.knownProjects ?? []).filter((project) => !project.unsaved);
  const create = () => {
    if (epoch !== undefined && !navigation.pending && !assistants?.pending) {
      attempt(async () => setCreating(await api.defaults(epoch)));
    }
  };
  const activeTarget = classifyHistoryTarget({
    snapshot,
    workerId,
    shownId,
    shownAssistant,
    chatCampaignId: chatView?.summary.id ?? (!workerId ? snapshot?.chat.campaign?.id : undefined),
    connected,
    viewsLoaded: views !== undefined,
  });
  return {
    create,
    ensureOwner: async (campaignId: string) => {
      const target = find(campaignId);
      if (!target) throw new Error("This campaign is no longer available.");
      await ensureOwner(target);
    },
    openOwner: (campaignId: string) => {
      const target = find(campaignId);
      if (target) attempt(() => show(target));
    },
    activeTarget: activeItem
      ? { section: "campaigns", key: `campaign:${activeItem.campaignId}` }
      : activeTarget,
    list: (query, unread, keptChats) =>
      connected ? (
        <CampaignList
          views={views}
          error={error}
          query={query}
          unread={unread}
          keptChats={keptChats}
          database={snapshot?.database ?? undefined}
          emptySearch={<p className="chat-history-empty">No matching campaigns.</p>}
          selected={
            activeItem ??
            (summary && member
              ? { kind: "assistant", campaignId: summary.id, assistantId: member.id }
              : summary && shownId
                ? { kind: "agent", campaignId: summary.id, runId: shownId }
                : undefined)
          }
          disabled={navigation.pending || !!assistants?.pending}
          onOwner={(id) => {
            const target = find(id);
            if (target) attempt(() => show(target));
          }}
          onAgent={openAgent}
          onAssistant={(id) => void navigation.open({ kind: "custom-agent", id })}
          onNewAssistant={(id) =>
            assistants?.createIn(id, (agent) => {
              void navigation.open({ kind: "custom-agent", id: agent.id });
            })
          }
          onNewSideChat={(campaign) =>
            attempt(async () => {
              if (!client.customAgent) throw new Error("Side chats are not available here.");
              const { agent } = await client.customAgent({ type: "create-side", campaign });
              if (!agent) throw new Error("The side chat was not saved.");
              await navigation.open({ kind: "custom-agent", id: agent.id });
            })
          }
          onItem={open}
        />
      ) : null,
    timerTarget: headed ? timerTarget : undefined,
    header: assistant ? (
      <AssistantHeader
        timers={setTimerTarget}
        id={assistant.id}
        name={assistant.name}
        handle={assistant.handle}
        paused={!!assistant.paused}
        onAction={(action) => assistants?.run(action, assistant)}
      />
    ) : sideChat ? (
      <SideChatHeader
        key={sideChat.id}
        timers={setTimerTarget}
        id={sideChat.id}
        name={sideChat.name}
        onRename={async (name) => {
          if (!client.customAgent) throw new Error("Side chats are not available here.");
          await client.customAgent({
            type: "rename",
            id: sideChat.id,
            revision: sideChat.revision,
            name,
          });
        }}
        onAction={(action) => assistants?.run(action, sideChat)}
      />
    ) : summary && ownerShown && !summary.archived ? (
      <>
        <CampaignHeader
          key={summary.id}
          handle={snapshot?.chat.handle}
          timers={setTimerTarget}
          briefing={!!summary.briefing}
          onCatchUp={() =>
            attempt(async () => {
              await api.brief(identity(summary));
              await refresh();
            })
          }
          ownerKey={`campaign-${summary.id}`}
        />
        <CampaignBrief
          brief={summary.brief}
          briefing={summary.briefing}
          open={!closed.has(briefKey)}
          onToggle={(open) =>
            setClosed((now) => {
              const next = new Set(now);
              if (open) next.delete(briefKey);
              else next.add(briefKey);
              return next;
            })
          }
          openLink={openLink}
        />
      </>
    ) : null,
    questions,
    decisions,
    decisionNotice,
    documents,
    workspace,
    sidecarHome,
    sidecarHomeStatus,
    dialog: creating ? (
      <CreateCampaignDialog
        projects={projects}
        initialProject={projects.find((project) => project.instanceId === snapshot?.projectId)?.id}
        defaults={creating}
        onCreate={async (id, projectId, request, limits) => {
          if (epoch === undefined) throw new Error("Connect to a database first.");
          await api.create({
            projectId,
            databaseEpoch: epoch,
            id,
            title: provisionalTitle(request),
            request,
            limits,
          });
          const owner = await ensureOwner({ id, projectId });
          if (!owner) return;
          await client.orchestrationChatAction({ type: "send", id: owner.id, text: request });
          await refresh();
          await navigation.chatAction({
            type: "new",
            projectId: owner.projectId,
            campaign: { id },
          });
        }}
        onClose={() => setCreating(undefined)}
      />
    ) : null,
  };
}
