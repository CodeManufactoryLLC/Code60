import { createContext, useContext, useMemo, useRef } from "react";
import type { OrchestrationChat, OrchestrationChatResult, Snapshot } from "../bridge/index.js";
import { chatEventKey, openedChat, projectViewId, shownChatKey } from "./chats.js";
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
export type ProjectDetail = Pick<
  Snapshot,
  "directory" | "files" | "worktrees" | "reviews" | "liveIds" | "gitReadiness"
>;

export function shownChat(
  state: DesktopState | undefined,
  shown: ShownChat,
): OrchestrationChat | undefined {
  if (!state || shown === undefined) return;
  const chats = [state.snapshot.chat, ...state.snapshot.chats];
  // A project with no chat shows Relay's own chat beside it.
  if (projectViewId(shown))
    return chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
  return chats.find((chat) => shownChatKey(chat) === shown);
}

/** The project the window shows: the shown chat's own project, else the backend's. */
export function shownProjectId(
  state: DesktopState | undefined,
  shown: ShownChat,
): string | undefined {
  const chat = shownChat(state, shown);
  const projectId = projectViewId(shown) ?? (chat?.kind === "relay" ? undefined : chat?.projectId);
  if (projectId && state?.snapshot.openProjects?.some((project) => project.id === projectId))
    return projectId;
  return state?.snapshot.projectInstanceId ?? undefined;
}

/** The backend's own project view, which serves the backend's project until its detail arrives. */
function selectedDetail(snapshot: Snapshot): ProjectDetail {
  return {
    directory: snapshot.directory,
    files: snapshot.files,
    worktrees: snapshot.worktrees,
    reviews: snapshot.reviews ?? [],
    liveIds: snapshot.liveIds,
    ...(snapshot.gitReadiness ? { gitReadiness: snapshot.gitReadiness } : {}),
  };
}

/**
 * The state as this window shows it: the shown chat, and its project's runs, files, worktrees
 * and reviews from that project's own detail stream rather than from the backend's selection.
 */
export function shownView(
  state: DesktopState | undefined,
  shown: ShownChat,
): DesktopState | undefined {
  if (!state) return state;
  const chat = shownChat(state, shown) ?? (projectViewId(shown) ? state.snapshot.chat : undefined);
  if (!chat) return state;
  const shownState: DesktopState = {
    ...state,
    snapshot: { ...state.snapshot, chat },
    chatEvents: state.chatEventsByRun[chatEventKey(chat)] ?? [],
  };
  const projectId = shownProjectId(state, shown);
  if (!projectId) return shownState;
  const { snapshot } = state;
  const selected = projectId === snapshot.projectInstanceId;
  const owner = snapshot.openProjects?.find((project) => project.id === projectId);
  const view = state.projectViews?.[projectId];
  const detail = view?.detail ?? (selected ? selectedDetail(snapshot) : undefined);
  const { gitReadiness: _hidden, ...rest } = shownState.snapshot;
  const shownDetail = {
    directory: detail?.directory ?? owner?.path ?? null,
    files: detail?.files ?? null,
    worktrees: detail?.worktrees ?? null,
    reviews: detail?.reviews ?? [],
    ...(detail?.gitReadiness ? { gitReadiness: detail.gitReadiness } : {}),
  };
  // The backend's project already carries its runs and events beside Relay's, as they were.
  if (selected)
    return { ...shownState, snapshot: { ...rest, ...shownDetail, projectInstanceId: projectId } };
  const relayRuns = snapshot.runs.filter((run) => run.relay);
  const relayIds = new Set(relayRuns.map((run) => run.record.id));
  return {
    ...shownState,
    events: {
      ...Object.fromEntries(Object.entries(state.events).filter(([id]) => relayIds.has(id))),
      ...view?.events,
    },
    snapshot: {
      ...rest,
      ...shownDetail,
      projectInstanceId: projectId,
      active: owner?.active ?? false,
      runs: [...(view?.runs ?? []), ...relayRuns],
      liveIds: [...(detail?.liveIds ?? []), ...snapshot.liveIds.filter((id) => relayIds.has(id))],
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
 * project-scoped view state resets as it does when the backend's selection moves.
 */
export function useShownView(
  state: DesktopState | undefined,
  shown: ShownChat,
): DesktopState | undefined {
  const view = useMemo(() => shownView(state, shown), [state, shown]);
  const last = useRef<ShownGeneration>(undefined);
  if (!view) return view;
  last.current = shownGeneration(
    last.current,
    state?.projectGeneration ?? 0,
    view.snapshot.projectInstanceId ?? null,
  );
  const { generation } = last.current;
  return view.projectGeneration === generation ? view : { ...view, projectGeneration: generation };
}
