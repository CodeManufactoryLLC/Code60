import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type DesktopRun, loadedProjects, presentRevisions } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { shownChatKey } from "./campaigns/campaign-home-opens.js";
import { chatEventKey, conversationId, projectChat, projectViewKey } from "./chats.js";
import { useDesktopVisibility } from "./desktop-visibility.js";
import { errorMessage } from "./error-message.js";
import { prepareFileNavigation, showsProjectFiles } from "./file-navigation.js";
import { activeSidecarTab, type FileTabAction, showsSidecarFiles } from "./file-tabs.js";
import { useFiles } from "./files.js";
import type { ChatNavigation } from "./history-navigation.js";
import { isNavigationHome } from "./navigation-tree.js";
import { useProjectScope } from "./project-scope.js";
import { sessionPanelId } from "./session-panel.js";
import type { ShownSnapshot } from "./shown-view.js";
import { sidecarShownFor } from "./sidecar-visibility.js";
import type { DesktopState } from "./snapshot-state.js";
import { updateTabs } from "./tabs.js";
import {
  everyProjectHistory,
  otherProjectHistory,
  transcriptReads,
  useTranscripts,
} from "./transcripts.js";
import { type KeptChat, keptChats, type RunState, showChat } from "./worker-chat-retention.js";

const message = errorMessage;
type WorkspaceProps = Pick<
  AppPagesProps,
  "api" | "state" | "tabs" | "splash" | "setTabs" | "setError" | "notify"
> & {
  setBusy(busy: boolean): void;
  onWorkerSelection(id: string | undefined): void;
  navigationPending: boolean;
  onChatNavigation?: ChatNavigation;
  /** Shows a chat in this window, as `chatEventKey` names it; none follows the backend's. */
  onShowChat?(key: string | undefined): void;
  /** A worker's chat, or the chat in its place, is chosen; also when it is the one shown. */
  onOpenConversation?(): void;
  /** Whether the Chat Sidecar is toggled open (`true` by default). */
  sidecarOpen?: boolean;
  /** The one chat Code60 opened the Sidecar for while the window keeps it hidden. */
  sidecarRevealedFor?: string | undefined;
  /** Updates the Chat Sidecar's open state when a tab opens or the last tab closes. */
  onSidecarOpenChange?(open: boolean): void;
};
export function useProjectWorkspace({
  api,
  state,
  tabs,
  splash,
  setTabs,
  setError,
  notify,
  setBusy,
  onWorkerSelection,
  navigationPending,
  onChatNavigation,
  onShowChat,
  onOpenConversation,
  sidecarOpen: windowSidecarOpen = true,
  sidecarRevealedFor,
  onSidecarOpenChange,
}: WorkspaceProps) {
  const snapshot = state?.snapshot;
  const database = snapshot?.database ?? null;
  const directory = snapshot?.directory;
  const [relayWorkerSelection, setRelayWorkerSelection] = useState<string>();
  // Worker chats kept rendered, oldest shown first, across every open project and Relay.
  const [keptWorkers, setKeptWorkers] = useState<KeptChat[]>([]);
  // Kept chats with a reply, continue or cancel request in flight, which are never released.
  const [busyWorkers, setBusyWorkers] = useState<ReadonlySet<string>>(() => new Set());
  const onWorkerBusyChange = useCallback((key: string, busy: boolean) => {
    setBusyWorkers((current) => {
      if (current.has(key) === busy) return current;
      const next = new Set(current);
      if (busy) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const [requestedProjectWorker, setRequestedProjectWorker] = useState<string>();
  const navigation = useRef({ key: "", version: 0 });
  const project = {
    ...useProjectScope(
      database,
      directory,
      state?.projectGeneration ?? 0,
      snapshot?.knownProjects
        ? {
            id: snapshot.projectId ?? null,
            openIds: loadedProjects(snapshot).map((project) => project.id),
            databaseEpoch: snapshot.databaseEpoch ?? 0,
          }
        : undefined,
    ),
    keptWorkers,
    onWorkerBusyChange,
  };
  const { scope, selected, setSelected, workerSelection, setWorkerSelection, setChatRequest } =
    project;
  const workspace = scope.workspace;
  const workerScope = workspace;
  // A missing run can temporarily expose the conversation underneath the selected worker.
  const requestedWorkerId =
    requestedProjectWorker ??
    relayWorkerSelection ??
    (workerSelection?.workspace === workerScope ? workerSelection.id : undefined);
  const workerId =
    relayWorkerSelection &&
    snapshot?.runs.some((run) => run.relay && run.record.id === relayWorkerSelection)
      ? relayWorkerSelection
      : workerSelection?.workspace === workerScope &&
          snapshot?.runs.some(({ record }) => record.id === workerSelection.id)
        ? workerSelection.id
        : undefined;
  useEffect(() => onWorkerSelection(workerId), [onWorkerSelection, workerId]);
  /**
   * Shows a project in this window: the chat that is or started `runId`, else its first chat,
   * opened as Chats opens one, else the project beside Relay's chat. The backend's selection
   * stays put.
   */
  const showProject = async (
    projectId: string,
    runId?: string,
    current: () => boolean = () => true,
  ): Promise<void> => {
    const chat = snapshot ? projectChat(snapshot.chats, projectId, runId) : undefined;
    const chatId = chat && conversationId(chat);
    if (chat && chatId) {
      await api.orchestrationChatAction({ type: "open", projectId, id: chatId });
      if (current()) onShowChat?.(chatEventKey(chat));
      return;
    }
    if (!loadedProjects(snapshot ?? {})?.some((project) => project.id === projectId))
      throw new Error("Open this project before using it");
    if (current()) onShowChat?.(projectViewKey(projectId));
  };
  const selectWorker = (
    id: string | undefined,
    projectId?: string | null,
    navigationCurrent: () => boolean = () => true,
  ) => {
    navigation.current.version++;
    const owner = id
      ? (loadedProjects(snapshot ?? {}).find(
          (owner) => owner.id === snapshot?.projectId && owner.workerIds.includes(id),
        ) ?? loadedProjects(snapshot ?? {}).find((owner) => owner.workerIds.includes(id)))
      : undefined;
    if (owner && owner.id !== snapshot?.projectId) {
      // showProject counts the keyed open on success. Until then a temporary
      // fallback still belongs to the previous selection, even on rejection.
      const current = scope.capture();
      return showProject(owner.id, id, () => current() && navigationCurrent())
        .then(() => {
          if (!current() || !navigationCurrent()) return false;
          setRequestedProjectWorker(id);
          return true;
        })
        .catch((cause) => {
          if (current() && navigationCurrent()) setError(message(cause));
          return false;
        });
    }
    onOpenConversation?.();
    setRequestedProjectWorker(undefined);
    if (id === undefined && projectId !== undefined) {
      setRelayWorkerSelection(undefined);
      if (projectId === null) setWorkerSelection(undefined);
      const owner = loadedProjects(snapshot ?? {})?.find((owner) => owner.id === projectId);
      if (owner)
        project.retainedScopes
          .find((retained) => retained.project === owner.path)
          ?.set("workerSelection", undefined);
      return;
    }
    if (id && snapshot?.runs.some((run) => run.relay && run.record.id === id)) {
      setRelayWorkerSelection(id);
      setKeptWorkers((current) => showChat(current, relayKept(id)));
      return;
    }
    setRelayWorkerSelection(undefined);
    setWorkerSelection(id ? { workspace: workerScope, id } : undefined);
    if (id) setSelected(id);
    if (id) setKeptWorkers((current) => showChat(current, projectKept(scope.viewKey, id)));
  };
  useEffect(() => {
    if (!requestedProjectWorker || !snapshot) return;
    if (tabs.active !== "chat" && tabs.active !== "mission-control") {
      setRequestedProjectWorker(undefined);
      return;
    }
    const owner = loadedProjects(snapshot)?.find((owner) =>
      owner.workerIds.includes(requestedProjectWorker),
    );
    if (!owner) {
      setRequestedProjectWorker(undefined);
      return;
    }
    if (owner.id !== snapshot.projectId) return;
    setRelayWorkerSelection(undefined);
    setWorkerSelection({ workspace: workerScope, id: requestedProjectWorker });
    setSelected(requestedProjectWorker);
    setKeptWorkers((current) =>
      showChat(current, projectKept(scope.viewKey, requestedProjectWorker)),
    );
    setRequestedProjectWorker(undefined);
  }, [
    requestedProjectWorker,
    tabs.active,
    snapshot,
    workerScope,
    scope.viewKey,
    setWorkerSelection,
    setSelected,
  ]);
  // Releases kept chats whose project closed, whose run ended or left its run list, and the
  // least recently shown past the cap. The shown and selected chats and requests in flight stay.
  const retainedScopes = project.retainedScopes;
  const projectViews = state?.projectViews;
  const selectedKeys = [
    ...(workerId
      ? [
          relayIds(snapshot).has(workerId)
            ? relayKept(workerId).key
            : projectKept(scope.viewKey, workerId).key,
        ]
      : []),
    ...retainedScopes.flatMap((owner) => {
      const selection = owner.snapshot().workerSelection;
      return selection?.workspace === owner.workspace
        ? [projectKept(owner.viewKey, selection.id).key]
        : [];
    }),
  ];
  const protectedKey = JSON.stringify([...new Set([...selectedKeys, ...busyWorkers])].sort());
  // Each open project's viewKey and folder, as a value, so a new scope list alone reruns nothing.
  const ownersKey = JSON.stringify(
    retainedScopes.map((owner) => [owner.viewKey, owner.project ?? null]),
  );
  useEffect(() => {
    const protectedKeys = new Set(JSON.parse(protectedKey) as string[]);
    const owners = new Map(
      (JSON.parse(ownersKey) as [string, string | null][]).map(([key, folder]) => [
        key,
        { project: folder },
      ]),
    );
    const next = keptChats(keptWorkers, {
      protectedKeys,
      ownerOpen: (owner) => owner === RELAY_OWNER || owners.has(owner),
      runState: (chat) =>
        workerRunState(chat, {
          snapshot,
          projectViews,
          owner: owners.get(chat.owner),
          current: chat.owner === scope.viewKey,
        }),
    });
    if (next !== keptWorkers) setKeptWorkers(next);
  }, [keptWorkers, protectedKey, ownersKey, snapshot, projectViews, scope.viewKey]);
  const openChat = (id: string, compose = false, eventIndex?: number) => {
    selectWorker(id);
    setTabs((current) => updateTabs(current, { type: "select", id: "chat" }));
    setChatRequest((current) => ({
      id,
      serial: (current?.serial ?? 0) + 1,
      compose,
      ...(eventIndex === undefined ? {} : { eventIndex }),
    }));
  };
  const filePanel = scope.panel(
    sessionPanelId(workerId, snapshot?.chat.run?.id, snapshot?.chat.directory),
  );
  const currentFileTabs = useSyncExternalStore(
    filePanel.subscribe,
    filePanel.snapshot,
    filePanel.snapshot,
  );
  // The chat on show has its Sidecar only because Code60 opened it for that chat alone: its tabs
  // leave the window's choice, and so every other chat's Sidecar, as they are (R5.5).
  const sidecarKey = shownChatKey(snapshot?.chat, workerId);
  const shownByReveal =
    !windowSidecarOpen && sidecarRevealedFor !== undefined && sidecarRevealedFor === sidecarKey;
  const fileAction = (action: FileTabAction) => {
    const before = filePanel.snapshot().entries.length;
    if (directory && ["browse", "file", "revision", "changes"].includes(action.type))
      filePanel.showProjectFiles(true);
    filePanel.act(action);
    const after = filePanel.snapshot().entries.length;
    if (action.type === "close") {
      if (before > 0 && after === 0) onSidecarOpenChange?.(false);
    } else if (action.type !== "move" && !shownByReveal) {
      onSidecarOpenChange?.(true);
    }
  };
  const explicitProjectFiles = filePanel.projectFiles;
  const navigationKey = JSON.stringify([
    filePanel.identity,
    tabs.active,
    snapshot?.chat.conversationId,
    snapshot?.chat.run?.id,
    navigationPending,
  ]);
  if (navigation.current.key !== navigationKey) {
    navigation.current = { key: navigationKey, version: navigation.current.version + 1 };
  }
  const activeFileTab = activeSidecarTab(currentFileTabs);
  const readsActive = !splash && !navigationPending && !isNavigationHome(tabs.active);
  const sidecarOpen = sidecarShownFor(windowSidecarOpen, sidecarRevealedFor, sidecarKey);
  const filesActive =
    sidecarOpen &&
    (showsProjectFiles(snapshot, workerId) || explicitProjectFiles) &&
    readsActive &&
    tabs.active === "chat" &&
    showsSidecarFiles(currentFileTabs);
  const fileBrowser = useFiles(
    api,
    snapshot,
    filesActive,
    activeFileTab?.kind === "file" && !activeFileTab.source ? activeFileTab.path : null,
    filePanel.files,
    activeFileTab?.kind === "file" ? activeFileTab.root : undefined,
  );
  const relayRunIds = relayIds(snapshot);
  const transcriptScope = transcriptReads(tabs.active);
  const transcriptsActive = readsActive && transcriptScope !== "none";
  const projectTranscripts = useTranscripts(
    api,
    scope.viewKey,
    !!directory && transcriptsActive,
    transcriptScope === "selected"
      ? snapshot?.runs.filter((run) => !run.relay && run.record.id === workerId)
      : snapshot?.runs.filter((run) => !run.relay),
    snapshot?.liveIds.filter((id) => !relayRunIds.has(id)),
    Object.fromEntries(Object.entries(state?.events ?? {}).filter(([id]) => !relayRunIds.has(id))),
    loadedProjects(snapshot ?? {}) ? scope.transcripts(api) : undefined,
  );
  const relayTranscripts = useTranscripts(
    api,
    "relay-workers",
    transcriptsActive,
    snapshot?.runs.filter(
      (run) => run.relay && (transcriptScope !== "selected" || run.record.id === workerId),
    ),
    snapshot?.liveIds.filter((id) => relayRunIds.has(id)),
    Object.fromEntries(Object.entries(state?.events ?? {}).filter(([id]) => relayRunIds.has(id))),
  );
  // Events and Messages list every loaded project's history, not only the shown project's.
  const others = otherProjectHistory(state, snapshot?.projectId);
  const otherTranscripts = useTranscripts(
    api,
    JSON.stringify(["other-projects", scope.database]),
    transcriptsActive && everyProjectHistory(tabs.active),
    others.runs,
    others.liveIds,
    others.events,
  );
  const transcripts = {
    ...projectTranscripts,
    events: {
      ...otherTranscripts.events,
      ...projectTranscripts.events,
      ...relayTranscripts.events,
    },
    errors: {
      ...otherTranscripts.errors,
      ...projectTranscripts.errors,
      ...relayTranscripts.errors,
    },
    pending: projectTranscripts.pending + relayTranscripts.pending + otherTranscripts.pending,
    read: async () => ({
      ...(await otherTranscripts.read()),
      ...(await projectTranscripts.read()),
      ...(await relayTranscripts.read()),
    }),
    retry: () => {
      otherTranscripts.retry();
      projectTranscripts.retry();
      relayTranscripts.retry();
    },
  };
  useEffect(() => {
    if (!snapshot) return;
    if (!snapshot.runs.some((item) => item.record.id === selected)) {
      const live = snapshot.liveIds[0];
      setSelected(live ?? snapshot.runs.at(-1)?.record.id);
    }
  }, [snapshot, selected, setSelected]);

  const browseFiles = async () => {
    if (!snapshot) return;
    const current = scope.capture();
    const panelCurrent = filePanel.capture();
    const navigationVersion = navigation.current.version;
    setBusy(true);
    try {
      const latest = await prepareFileNavigation(api, snapshot);
      if (
        !latest ||
        !current() ||
        !panelCurrent() ||
        navigation.current.version !== navigationVersion
      )
        return;
      fileAction({ type: "browse" });
      setTabs((current) => updateTabs(current, { type: "select", id: "chat" }));
    } catch (cause) {
      if (current() && navigation.current.version === navigationVersion)
        notify(message(cause), "error");
    } finally {
      setBusy(false);
    }
  };

  // Sending a message from the chat resumes the run, so Resume only opens it ready to type.
  const resume = (id: string) => {
    setSelected(id);
    openChat(id, true);
  };
  const openReview = (id: string) => {
    const review = snapshot?.reviews?.find((review) => review.id === id);
    const chatId = review?.chatId;
    // The review's chat is in the shown project, the one whose reviews these are.
    const owner = snapshot?.chats.find(
      (chat) =>
        chat.kind !== "relay" && chat.projectId === snapshot.projectId && chat.run?.id === chatId,
    );
    // Archived history stays read-only in a reachable panel, as Chats leaves it.
    const switchChat =
      chatId && owner?.projectId && (!owner.archived || Boolean(owner.run?.pending?.length));
    const navigation = switchChat ? onChatNavigation?.({ type: "show", id: chatId }) : undefined;
    selectWorker(undefined);
    // Empty captures are hidden, so the newest shown revision is the one to open.
    const revision = review && presentRevisions(review.revisions).at(-1);
    const destinationChat = switchChat ? owner : snapshot?.chat;
    const destination = scope.panel(
      sessionPanelId(undefined, destinationChat?.run?.id, destinationChat?.directory),
    );
    destination.act(
      review && revision
        ? {
            type: "revision",
            reviewId: id,
            revisionId: revision.id,
            title: `Revision ${revision.number}: ${review.title}`,
          }
        : { type: "changes" },
    );
    destination.showProjectFiles(true);
    onSidecarOpenChange?.(true);
    setTabs((current) => updateTabs(current, { type: "select", id: "chat" }));
    const current = scope.capture();
    // The chat opens in this window; the backend's selection stays put.
    if (switchChat && owner?.projectId) {
      const shown = chatEventKey(owner);
      void api
        .orchestrationChatAction({ type: "open", projectId: owner.projectId, id: chatId })
        .then(
          () => {
            if (current()) onShowChat?.(shown);
            navigation?.[0](true);
          },
          (cause) => {
            navigation?.[0](false);
            if (current()) setError(message(cause));
          },
        );
    }
  };
  const reviewRun = async (runId: string) => {
    if (!directory) return;
    const current = scope.capture();
    // A new review reports to the project chat on show, named here; the backend never picks one.
    const chat = snapshot?.chat;
    const chatId =
      chat?.kind === "project" && chat.projectId === snapshot?.projectId ? chat.run?.id : undefined;
    try {
      const id = await api.reviewAction({
        type: "open-run",
        project: directory,
        runId,
        ...(chatId ? { chatId } : {}),
        ...(snapshot?.projectId
          ? {
              projectId: snapshot.projectId,
              databaseEpoch: snapshot.databaseEpoch,
            }
          : {}),
      });
      if (current()) openReview(id);
    } catch (cause) {
      if (current()) setError(message(cause));
    }
  };
  useDesktopVisibility(api, tabs.active, splash, filesActive, setError);
  return {
    project: {
      ...project,
      requestedWorkerId,
      filePanel,
      fileTabs: currentFileTabs,
      explicitProjectFiles,
      showConversationFiles: () => filePanel.showProjectFiles(false),
    },
    workerId,
    fileBrowser,
    transcripts,
    selectWorker,
    showProject,
    openChat,
    fileAction,
    browseFiles,
    resume,
    openReview,
    reviewRun,
  };
}

const RELAY_OWNER = "relay";
const relayKept = (id: string): KeptChat => ({ key: `relay:${id}`, id, owner: RELAY_OWNER });
/** A project worker's kept chat; the key is the one `chat-workspace.tsx` renders it under. */
const projectKept = (viewKey: string, id: string): KeptChat => ({
  key: `${viewKey}:${id}`,
  id,
  owner: viewKey,
});
function relayIds(snapshot: ShownSnapshot | undefined): Set<string> {
  return new Set(snapshot?.runs.filter((run) => run.relay).map((run) => run.record.id));
}

/**
 * A kept chat's run as its owner's run list reports it: `unknown` while that list has not
 * loaded, and `live` for another project whose live ids this window has not read.
 */
export function workerRunState(
  chat: KeptChat,
  {
    snapshot,
    projectViews,
    owner,
    current,
  }: {
    snapshot: ShownSnapshot | undefined;
    projectViews: DesktopState["projectViews"];
    owner: { project: string | null | undefined } | undefined;
    current: boolean;
  },
): RunState {
  if (!snapshot) return "unknown";
  const projects = loadedProjects(snapshot);
  const listed = (runs: readonly DesktopRun[], liveIds: readonly string[] | undefined) => {
    if (
      !runs.some((run) => !!run.relay === (chat.owner === RELAY_OWNER) && run.record.id === chat.id)
    )
      return "missing";
    if (!liveIds) return "live";
    return liveIds.includes(chat.id) ? "live" : "ended";
  };
  if (chat.owner === RELAY_OWNER) return listed(snapshot.runs, snapshot.liveIds);
  // Without per-project views (one project at a time), the shown snapshot holds the runs.
  if (!projects) return current ? listed(snapshot.runs, snapshot.liveIds) : "unknown";
  const projectId = owner && projects.find((project) => project.path === owner.project)?.id;
  const view = projectId ? projectViews?.[projectId] : undefined;
  if (!view) return "unknown";
  return listed(view.runs, view.detail?.liveIds);
}
