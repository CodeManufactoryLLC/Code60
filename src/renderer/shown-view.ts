import { createContext, useContext, useMemo, useRef } from "react";
import type {
  OrchestrationChat,
  OrchestrationChatResult,
  ProjectView,
  Snapshot,
} from "../bridge/index.js";
import { loadedProjects } from "../bridge/index.js";
import {
  chatEventKey,
  openedChat,
  projectShownKey,
  projectViewId,
  relayChatKey,
  shownChatKey,
} from "./chats.js";
import type { DesktopState } from "./snapshot-state.js";

/**
 * Which chat this window shows. The renderer owns it: opening a chat names it here instead of
 * moving a selection in the backend. A project with no chat to show is named by
 * `projectViewKey`. Absent, the window follows the chat the backend reports.
 */
export type ShownChat = string | undefined;

/** A chat action's result handler that shows the chat the action reports making, if any. */
export const showOpened =
  (show: ((shown: ShownChat) => void) | undefined) => (result: OrchestrationChatResult) => {
    const opened = openedChat(result);
    if (opened) show?.(opened);
  };

/** Shows a chat in this window from anywhere in the app. Absent outside the app shell. */
export const ShowChatContext = createContext<((shown: ShownChat) => void) | undefined>(undefined);

export function useShowChat() {
  return useContext(ShowChatContext);
}

/** A project's view data as its detail stream last sent it. */
export type ProjectDetail = Omit<ProjectView, "runs" | "events">;

/**
 * The snapshot as one window shows it: the shared snapshot, the chat the window shows, and the
 * shown project's own view. `projectId` names that project; null when none is open.
 */
export type ShownSnapshot = Snapshot &
  ProjectView & {
    chat: OrchestrationChat;
    projectId: string | null;
  };

/** The state as one window shows it; see `shownView`. */
export type ShownState = Omit<DesktopState, "snapshot"> & { snapshot: ShownSnapshot };

/** What a window shows before Relay's chat is listed, as when the app is still connecting. */
const NO_CHAT: OrchestrationChat = {
  kind: "relay",
  run: null,
  directory: null,
  error: null,
  events: [],
  updates: { paused: false, pending: 0 },
};

export function shownChat(
  state: DesktopState | undefined,
  shown: ShownChat,
): OrchestrationChat | undefined {
  if (!state || shown === undefined) return;
  const { chats } = state.snapshot;
  // A project with no chat shows Relay's own chat beside it.
  if (projectViewId(shown))
    return chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
  return chats.find((chat) => shownChatKey(chat) === shown);
}

const openProject = (state: DesktopState, id: string | undefined) =>
  id && loadedProjects(state.snapshot)?.some((project) => project.id === id) ? id : undefined;

/**
 * The project a window shows before it has shown any: the open project opened last, preferring
 * one a person opened over one loaded for a request.
 */
export function initialProject(state: DesktopState | undefined): string | undefined {
  const open = loadedProjects(state?.snapshot ?? {});
  const opened = (id: string) =>
    Date.parse(
      state?.snapshot.knownProjects?.find((known) => known.instanceId === id)?.openedAt ?? "",
    ) || 0;
  return [...open]
    .sort((a, b) => Number(!!a.onDemand) - Number(!!b.onDemand) || opened(b.id) - opened(a.id))
    .at(0)?.id;
}

/** What a window shows: a chat key that names a chat it has, and that chat's project. */
export interface ShownTarget {
  key: ShownChat;
  projectId: string | undefined;
}

/**
 * The project a campaign assistant works in: its campaign's, which that campaign's Work Owner
 * chat names (a campaign starts with its Work Owner). Undefined for any other chat; null when
 * the Work Owner is not listed here, or while the assistants are not known yet, so an assistant
 * shows no project rather than another one or its private folder.
 */
export function campaignAssistantProject(
  snapshot: Pick<Snapshot, "chats" | "customAgents">,
  chat: Pick<OrchestrationChat, "kind" | "customAgentId"> | undefined,
): string | null | undefined {
  if (chat?.kind !== "relay" || !chat.customAgentId) return undefined;
  if (!snapshot.customAgents) return null;
  const campaign = snapshot.customAgents.find((agent) => agent.id === chat.customAgentId)?.campaign;
  if (!campaign) return undefined;
  const owners = snapshot.chats.filter(
    (entry) => entry.kind !== "relay" && entry.campaign?.id === campaign && entry.projectId,
  );
  return (owners.find((owner) => !owner.archived) ?? owners[0])?.projectId ?? null;
}

/**
 * Resolves what the window shows. A chat names its own project, and a campaign assistant its
 * campaign's; Relay's chats keep the project the window showed last (`lastProject`), else
 * `initialProject`. A key that names no chat the
 * window has shows that project's first chat, else Relay's chat beside it.
 */
export function shownTarget(
  state: DesktopState | undefined,
  shown: ShownChat,
  lastProject?: string,
): ShownTarget {
  if (!state) return { key: shown, projectId: undefined };
  const chat = shownChat(state, shown);
  const assistantProject = campaignAssistantProject(state.snapshot, chat);
  const projectId =
    openProject(state, projectViewId(shown)) ??
    (assistantProject === undefined
      ? (openProject(state, chat?.kind === "relay" ? undefined : chat?.projectId) ??
        openProject(state, lastProject) ??
        initialProject(state))
      : openProject(state, assistantProject ?? undefined));
  if (chat) return { key: shown, projectId };
  const fallback = projectId ? projectShownKey(state.snapshot.chats, projectId) : relayChatKey();
  return { key: shownChat(state, fallback) ? fallback : undefined, projectId };
}

/** The project the window shows: the shown chat's own project, else as `shownTarget` says. */
export function shownProjectId(
  state: DesktopState | undefined,
  shown: ShownChat,
  lastProject?: string,
): string | undefined {
  return shownTarget(state, shown, lastProject).projectId;
}

/**
 * The state as this window shows it: the shown chat, and its project's runs, files, worktrees
 * and reviews from that project's own detail stream, never from a selection in the backend.
 */
export function shownView(
  state: DesktopState | undefined,
  shown: ShownChat,
  lastProject?: string,
): ShownState | undefined {
  if (!state) return undefined;
  const { snapshot } = state;
  const target = shownTarget(state, shown, lastProject);
  const chat =
    shownChat(state, target.key) ??
    snapshot.chats.find((entry) => entry.kind === "relay" && !entry.customAgentId) ??
    NO_CHAT;
  const { projectId } = target;
  const owner = loadedProjects(snapshot)?.find((project) => project.id === projectId);
  const view = projectId ? state.projectViews?.[projectId] : undefined;
  const detail = view?.detail;
  const relayRuns = snapshot.runs.filter((run) => run.relay);
  const relayIds = new Set(relayRuns.map((run) => run.record.id));
  return {
    ...state,
    chatEvents: state.chatEventsByRun[chatEventKey(chat)] ?? [],
    events: {
      ...Object.fromEntries(Object.entries(state.events).filter(([id]) => relayIds.has(id))),
      ...view?.events,
    },
    snapshot: {
      ...snapshot,
      chat,
      projectId: projectId ?? null,
      directory: detail?.directory ?? owner?.path ?? null,
      active: owner?.active ?? false,
      runs: [...(view?.runs ?? []), ...relayRuns],
      liveIds: [...(detail?.liveIds ?? []), ...snapshot.liveIds.filter((id) => relayIds.has(id))],
      files: detail?.files ?? null,
      worktrees: detail?.worktrees ?? null,
      reviews: detail?.reviews ?? [],
      ...(detail?.gitReadiness ? { gitReadiness: detail.gitReadiness } : {}),
    },
  };
}

export interface ShownGeneration {
  base: number;
  project: string | null;
  generation: number;
}

/** Moves the generation when the backend's generation or the shown project changes. */
export function shownGeneration(
  previous: ShownGeneration | undefined,
  base: number,
  project: string | null,
): ShownGeneration {
  if (previous && previous.base === base && previous.project === project) return previous;
  return { base, project, generation: (previous?.generation ?? base) + 1 };
}

/**
 * `shownView`, with a project generation that also moves when the shown project changes, so
 * project-scoped view state resets as it does when the backend's selection moves. While a newly
 * opened chat is still arriving in the snapshot, keeps the last resolved chat on screen instead
 * of flashing a fallback conversation.
 */
export function useShownView(
  state: DesktopState | undefined,
  shown: ShownChat,
  lastProject?: { current: string | undefined },
): ShownState | undefined {
  const previous = lastProject?.current;
  const lastResolved = useRef<ShownChat>(undefined);
  const holding =
    state !== undefined &&
    shown !== undefined &&
    shown !== lastResolved.current &&
    !shownChat(state, shown) &&
    lastResolved.current !== undefined &&
    shownChat(state, lastResolved.current) !== undefined;
  const effectiveShown = holding ? lastResolved.current : shown;
  const view = useMemo(
    () => shownView(state, effectiveShown, previous),
    [state, effectiveShown, previous],
  );
  const last = useRef<ShownGeneration>(undefined);
  if (!view) return view;
  if (!holding) {
    lastResolved.current = shownChatKey(view.snapshot.chat);
  }
  // Relay's chats keep showing the project this window showed last.
  if (lastProject && view.snapshot.projectId) lastProject.current = view.snapshot.projectId;
  last.current = shownGeneration(
    last.current,
    state?.projectGeneration ?? 0,
    view.snapshot.projectId,
  );
  const { generation } = last.current;
  return view.projectGeneration === generation ? view : { ...view, projectGeneration: generation };
}
