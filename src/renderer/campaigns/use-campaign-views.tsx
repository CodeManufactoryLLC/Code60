import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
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
import { conversationId } from "../chats.js";
import { type DecisionItem, DecisionStack } from "../decision-stack.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import type { NavigationActions } from "../navigation-actions.js";
import type { ShownSnapshot } from "../shown-view.js";
import { campaignTreeOpener } from "../tree-open-model.js";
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
  updateCampaignTabs,
  workerCampaign,
  workspaceCampaign,
} from "./campaign-model.js";
import { PullView, TaskView, WorkspaceFileView } from "./campaign-panel.js";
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
  /** Goes up at every open of a conversation, wherever it starts; each one ends Home. */
  conversationOpens: number;
  /** The Chats page is on screen. */
  shown: boolean;
  /** Adds, edits, archives and restores assistants. */
  assistants: AssistantManager | undefined;
  notify(text: string, tone?: "error"): void;
}

export interface ActiveHistoryTarget {
  key: string;
  section: "chats" | "campaigns";
}

/** Classifies whether the currently displayed conversation or Campaign Home belongs to Campaigns or normal Chats. */
export function classifyHistoryTarget(options: {
  snapshot: Pick<ShownSnapshot, "chat"> | undefined;
  workerId: string | undefined;
  shownId: string | undefined;
  shownAssistant: string | undefined;
  homeCampaignId: string | undefined;
  chatCampaignId: string | undefined;
  connected: boolean;
  viewsLoaded: boolean;
}): ActiveHistoryTarget | undefined {
  const {
    snapshot,
    workerId,
    shownId,
    shownAssistant,
    homeCampaignId,
    chatCampaignId,
    connected,
    viewsLoaded,
  } = options;
  if (homeCampaignId) return { key: `home:${homeCampaignId}`, section: "campaigns" };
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
  /** Every campaign as an accordion, for the Campaigns history's search text and unread counts. */
  list(query: string, unread?: Readonly<Record<string, number>>): ReactNode;
  /** Opens the Create Campaign dialog. */
  create(): void;
  /** Which sidebar history section the currently shown view belongs to, if resolved. */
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
  /** Campaign Home, shown in the chat's place; null while a chat is shown. */
  home: ReactNode;
  /** What is open as tabs from the shown chat's campaign; absent under Home. */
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

/** Tasks, Workspace files and pull requests in the strip, after the session's own documents. */
interface CampaignDocuments {
  tabs: readonly StripDocument[];
  /** The one that fills the work area in the chat's place, if one does. */
  active: number | null;
  act(action: Exclude<CampaignTabAction, { type: "open" | "added" }>): void;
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
  shown,
  assistants,
  notify,
}: Context): CampaignParts {
  const api = campaignsApi(client);
  const epoch = snapshot?.databaseEpoch;
  const connected = !!snapshot?.database;
  const { campaigns, error, version, refresh } = useCampaigns(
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
  // The campaign whose Home takes the chat's place, with the conversation it was opened over
  // and the count of opens then. Any open of a conversation since ends it, also of that same
  // one, and so does another conversation being shown; it is then forgotten, so it never comes
  // back by itself.
  const [home, setHome] = useState<{ id: string; over: string; opens: number }>();
  const over = JSON.stringify([shownAssistant, shownId]);
  const homeStands = home?.over === over && home.opens === conversationOpens;
  if (home && !homeStands) setHome(undefined);
  const homeView = homeStands
    ? views?.find(({ summary }) => summary.id === home.id && !summary.archived)
    : undefined;
  // The campaign of the conversation on show, whatever Home stands over it.
  const chatView = views?.find(
    (each) =>
      (!shownAssistant && each.agents.some((agent) => agent.id === shownId)) ||
      (!!shownAssistant && hasMember(each, shownAssistant)),
  );
  const view = homeView ?? chatView;
  // Each campaign's open tabs, kept while the window is.
  const [tabs, setTabs] = useState<Record<string, CampaignTabs>>({});
  const tabAction = (id: string, action: CampaignTabAction) =>
    setTabs((all) => {
      const before = all[id] ?? noCampaignTabs;
      const after = updateCampaignTabs(before, action);
      return after === before ? all : { ...all, [id]: after };
    });
  // Every open of a conversation shows that chat, not what was over it, whoever asked. Only the
  // open that brings a campaign's chat up for an item keeps that item on show.
  const [opens, setOpens] = useState(conversationOpens);
  const [arriving, setArriving] = useState<string>();
  if (opens !== conversationOpens) {
    setOpens(conversationOpens);
    setArriving(undefined);
    for (const id of Object.keys(tabs)) if (id !== arriving) tabAction(id, { type: "leave" });
  }
  const assistant = homeView
    ? undefined
    : view?.assistants.find(({ agent }) => agent.id === shownAssistant)?.agent;
  const sideChat = homeView
    ? undefined
    : view?.sideChats.find(({ agent }) => agent.id === shownAssistant)?.agent;
  // A side chat's row is chosen as an assistant's is.
  const member = assistant ?? sideChat;
  const ownerShown =
    !homeView && !workerId && !member && snapshot?.chat.campaign?.id === view?.summary.id;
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
  const ensureOwner = async (summary: Pick<CampaignSummary, "id" | "projectId">) => {
    const projectId = await projectOf(summary);
    const opened = await client.orchestrationChatAction({
      type: "new",
      projectId,
      campaign: { id: summary.id },
    });
    if (opened?.type !== "chat-opened" || !opened.id)
      throw new Error("Could not open this campaign's Work Owner.");
    await client.orchestrationChatAction({ type: "open", projectId, id: opened.id });
    return { projectId, id: opened.id };
  };
  const show = async (summary: Pick<CampaignSummary, "id" | "projectId">) => {
    const owner = views?.find((entry) => entry.summary.id === summary.id)?.owner;
    const id = owner && !owner.archived ? conversationId(owner) : undefined;
    if (id && (await navigation.open({ kind: "conversation", id }))) return;
    const { projectId } = await ensureOwner(summary);
    await navigation.chatAction({ type: "new", projectId, campaign: { id: summary.id } });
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
      await client.orchestrationChatAction({ type: "send", id: owner.id, text: message });
      setUnsent(undefined);
    } catch (cause) {
      setUnsent({ id, message, error: errorMessage(cause) });
    }
  };

  const summary = view?.summary;
  const present =
    shown && summary && !summary.archived && epoch !== undefined
      ? { projectId: summary.projectId, databaseEpoch: epoch, id: summary.id }
      : undefined;
  usePullRefresh(api, present);
  useVisits(api, present);
  // A brief the person closed stays closed; a newer one opens.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const briefKey = `${summary?.id}:${summary?.brief?.at}`;
  const openLink = useCallback((link: { url: string }) => client.openWebLink(link), [client]);
  /** Opens a tab over its campaign's chat, so Home and any other chat give way to that chat. */
  const open = (next: CampaignItem) => {
    const id = next.campaignId;
    const target = find(id);
    tabAction(id, { type: "open", item: next });
    if (chatView?.summary.id === id) return setHome(undefined);
    if (!target) return;
    setArriving(id);
    attempt(() =>
      show(target).catch((cause) => {
        setArriving(undefined);
        throw cause;
      }),
    );
  };
  const openAgent = (id: string) => {
    void navigation.open({ kind: "conversation", id });
  };

  const drafts = useRef(new Map<string, unknown>());
  // The tabs of the chat on show; under Home there is no tab strip to list them. A task or pull
  // request that cannot be read just now is left out until it can.
  const chatSummary = homeView ? undefined : chatView?.summary;
  const openTabs = (chatSummary && tabs[chatSummary.id]) || noCampaignTabs;
  const documentTabs = useMemo(
    () =>
      chatSummary
        ? openTabs.entries.flatMap(({ id, item }) => {
            const tab = campaignTab(chatSummary, item);
            return tab ? [{ id, ...tab }] : [];
          })
        : [],
    [chatSummary, openTabs],
  );
  const activeTab = documentTabs.some(({ id }) => id === openTabs.active)
    ? openTabs.entries.find(({ id }) => id === openTabs.active)
    : undefined;
  const activeItem = activeTab?.item;
  const activeKey = activeItem ? rowKey(activeItem) : "";
  const kept = useMemo(
    () => ({
      get: () => drafts.current.get(activeKey),
      set: (value: unknown) => {
        if (value === undefined) drafts.current.delete(activeKey);
        else drafts.current.set(activeKey, value);
      },
    }),
    [activeKey],
  );
  const document = (summary: CampaignSummary, item: CampaignItem): ReactNode => {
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
        agents={chatView?.agents ?? []}
        onSave={async (changes, base) => {
          const saved = await api.saveTask({
            ...identity(summary),
            ...(base ? { taskId: base.task.id, expected: base.digest } : {}),
            changes,
          });
          await refresh();
          if (!base) {
            // The form is done with, so the next new task starts empty.
            drafts.current.delete(rowKey({ kind: "new-task", campaignId }));
            tabAction(campaignId, {
              type: "added",
              item: { kind: "task", campaignId, taskId: saved.task.id },
            });
          }
          return saved;
        }}
        onAgent={openAgent}
        onFile={(path) => open({ kind: "file", campaignId, path })}
        onPull={(number) => open({ kind: "pull", campaignId, number })}
      />
    );
  };
  const workspaceOf = homeView
    ? undefined
    : workspaceCampaign(views ?? [], snapshot?.chat, workerId);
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
  const documents: CampaignDocuments | undefined = chatSummary && {
    tabs: documentTabs,
    active: activeTab?.id ?? null,
    act: (action) => tabAction(chatSummary.id, action),
    view: activeItem ? document(chatSummary, activeItem) : null,
  };

  // A rule proposal's card shows only in the chat of the agent that proposed it (A-006).
  const ruleCards =
    summary && !homeView && !summary.archived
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
  const decisionNotice: ReactNode = summary && (ownerShown || homeView) ? noticeOf(summary) : null;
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
  const asked = summary && (ownerShown || homeView) ? askedOf(summary) : [];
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
  const homeOf = (view: CampaignView, waiting: ReactNode): ReactNode => (
    <CampaignHome
      key={view.summary.id}
      view={view}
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
      onOwner={() => attempt(() => show(view.summary))}
      onAgent={openAgent}
      onAssistant={(id) => void navigation.open({ kind: "custom-agent", id })}
      onItem={open}
    />
  );
  // The Sidecar tab shows the campaign of the chat on show, whichever of its chats that is, with
  // the same waiting questions and confirmations Home lists for it.
  // A chat Code60 itself ties to a campaign, or a subagent whose run is not listed yet, is not
  // called a chat of no campaign just because the page has not caught up with it.
  const tied = workerId
    ? !runs.some((run) => run.record.id === workerId)
    : !!snapshot?.chat.campaign?.id ||
      !!customAgents?.find((agent) => agent.id === shownAssistant)?.campaign;
  // A subagent's chat belongs where Code60's host says it does for the open tool, decided in the
  // host's order (`workerCampaign`), so the page offers the tab exactly where the tool is offered.
  const tabView = workerId ? workerCampaign(views ?? [], chats ?? [], workerId) : chatView;
  const sidecarHome: SidecarHome = !tabView
    ? connected && (views === undefined || tied)
      ? "unknown"
      : "none"
    : {
        campaign: tabView.summary.id,
        archived: tabView.summary.archived,
        node: tabView.summary.archived ? (
          <p className="file-panel-empty" role="status">
            This campaign is archived.
          </p>
        ) : (
          homeOf(tabView, waitingOf(tabView.summary))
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
    homeCampaignId: homeView?.summary.id,
    chatCampaignId: chatView?.summary.id ?? (!workerId ? snapshot?.chat.campaign?.id : undefined),
    connected,
    viewsLoaded: views !== undefined,
  });
  return {
    create,
    activeTarget,
    list: (query, unread) =>
      connected ? (
        <CampaignList
          views={views}
          error={error}
          query={query}
          unread={unread}
          database={snapshot?.database ?? undefined}
          emptySearch={<p className="chat-history-empty">No matching campaigns.</p>}
          selected={
            activeItem ??
            (summary && member
              ? { kind: "assistant", campaignId: summary.id, assistantId: member.id }
              : summary && shownId
                ? homeView
                  ? { kind: "campaign", campaignId: summary.id }
                  : { kind: "agent", campaignId: summary.id, runId: shownId }
                : undefined)
          }
          disabled={navigation.pending || !!assistants?.pending}
          onCreate={create}
          onOpen={(id) => {
            setHome({ id, over, opens: conversationOpens });
          }}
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
    ) : summary && (ownerShown || homeView) && !summary.archived ? (
      <>
        <CampaignHeader
          key={summary.id}
          timers={setTimerTarget}
          briefing={!!summary.briefing}
          onCatchUp={() =>
            attempt(async () => {
              await api.brief(identity(summary));
              await refresh();
            })
          }
          ownerKey={`campaign-${summary.id}`}
          title={summary.title}
          heading={homeView ? summary.title : "Work Owner"}
          banner={Boolean(homeView)}
          limits={summary.limits}
          onLimits={async (limits, asDefault) => {
            await api.setLimits({ ...identity(summary), limits, asDefault });
            await refresh();
          }}
          onRename={async (title) => {
            await api.rename({ ...identity(summary), title });
            await refresh();
          }}
          onArchive={async () => {
            await api.archive({ ...identity(summary), archived: true });
            tabAction(summary.id, { type: "leave" });
            await refresh();
          }}
        />
        {!homeView && (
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
        )}
      </>
    ) : null,
    questions,
    decisions,
    decisionNotice,
    home: homeView ? homeOf(homeView, questions) : null,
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
