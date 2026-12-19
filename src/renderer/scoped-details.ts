import { useEffect, useMemo, useState } from "react";
import {
  type ApplicationClient,
  type DesktopRun,
  type DetailFrame,
  type DetailScope,
  detailScopeKey,
  loadedProjects,
  type OrchestrationChat,
  type SequencedEvent,
} from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { randomId } from "./browser-platform.js";
import { chatEventKey } from "./chats.js";
import { useConnectionState } from "./connection-state.js";
import { startDetailStream } from "./detail-stream.js";
import { type ShownChat, shownChat, shownTarget } from "./shown-view.js";
import type { DesktopState } from "./snapshot-state.js";

/**
 * A frame's events without their revisions. Details are applied again on every app update, so the
 * same frame must give the same array or every transcript is rebuilt when nothing in it changed.
 */
const frameEvents = new WeakMap<readonly SequencedEvent[], RunEvent[]>();
function eventsOf(entries: readonly SequencedEvent[]): RunEvent[] {
  let events = frameEvents.get(entries);
  if (!events) {
    events = entries.map((entry) => entry.event);
    frameEvents.set(entries, events);
  }
  return events;
}

function conversationScope(
  chat: OrchestrationChat,
  epoch: number | undefined,
): DetailScope | undefined {
  const id = chat.kind === "relay" ? chat.conversationId : chat.run?.id;
  if (!id || chat.generation === undefined) return;
  if (chat.kind === "relay")
    return { kind: "conversation", conversationId: id, generation: chat.generation };
  if (chat.projectId && epoch !== undefined)
    return {
      kind: "conversation",
      conversationId: id,
      generation: chat.generation,
      projectId: chat.projectId,
      databaseEpoch: epoch,
    };
}

function liveDetails(state: DesktopState | undefined): DetailScope[] {
  if (!state) return [];
  const { snapshot } = state;
  const epoch = snapshot.databaseEpoch;
  const relays = snapshot.chats.filter((chat) => chat.kind === "relay");
  const targets = new Set<string>();
  return [
    ...(epoch === undefined
      ? []
      : loadedProjects(snapshot).map(
          (project): DetailScope => ({
            kind: "project",
            projectId: project.id,
            databaseEpoch: epoch,
          }),
        )),
    ...snapshot.chats.flatMap((chat) => {
      const scope = conversationScope(chat, epoch);
      return scope ? [scope] : [];
    }),
    ...snapshot.runs.flatMap((run): DetailScope[] => {
      const target = run.relay;
      if (
        !target ||
        targets.has(target.targetId) ||
        !relays.some(
          (relay) =>
            target.conversationId === relay.conversationId &&
            target.generation === relay.generation,
        )
      )
        return [];
      targets.add(target.targetId);
      return [
        {
          kind: "target",
          targetId: target.targetId,
          conversationId: target.conversationId,
          generation: target.generation,
        },
      ];
    }),
  ];
}

/**
 * Watch each visible conversation once, including the embedded Work Owner and Relay drawer.
 */
export function requestedDetails(
  state: DesktopState | undefined,
  workerId?: string,
  active = true,
  shown?: ShownChat,
  lastProject?: string,
  everyProject = false,
  ...beside: (OrchestrationChat | undefined)[]
): DetailScope[] {
  const scopes = shownDetails(state, workerId, active, shown, lastProject, everyProject);
  for (const chat of beside) {
    const extra = chat && conversationScope(chat, state?.snapshot.databaseEpoch);
    if (!extra) continue;
    const key = detailScopeKey(extra);
    if (!scopes.some((scope) => detailScopeKey(scope) === key)) scopes.push(extra);
  }
  return scopes;
}

function shownDetails(
  state: DesktopState | undefined,
  workerId: string | undefined,
  active: boolean,
  shown: ShownChat | undefined,
  lastProject: string | undefined,
  everyProject: boolean,
): DetailScope[] {
  const snapshot = state?.snapshot;
  if (!snapshot || !active) return [];
  const scopes: DetailScope[] = [];
  // The shown chat's own project, not the project the backend has selected.
  const target = shownTarget(state, shown, lastProject);
  const projectId = target.projectId;
  const epoch = snapshot.databaseEpoch;
  if (projectId && epoch !== undefined)
    scopes.push({ kind: "project", projectId, databaseEpoch: epoch });
  // A page listing every project's details watches every loaded project while it shows.
  if (everyProject && epoch !== undefined)
    for (const project of loadedProjects(snapshot))
      if (project.id !== projectId)
        scopes.push({ kind: "project", projectId: project.id, databaseEpoch: epoch });
  const relayTarget = snapshot.runs.find((run) => run.record.id === workerId)?.relay;
  const targetScope =
    relayTarget &&
    liveDetails(state).find(
      (scope) => scope.kind === "target" && scope.targetId === relayTarget.targetId,
    );
  if (targetScope) scopes.push(targetScope);
  else {
    const chat = shownChat(state, target.key);
    const conversation = chat && conversationScope(chat, snapshot.databaseEpoch);
    if (conversation) scopes.push(conversation);
  }
  return scopes;
}

function withRunDetails(summaries: DesktopRun[], details: DesktopRun[]): DesktopRun[] {
  const byId = new Map(details.map((run) => [run.record.id, run]));
  return summaries.map((run) => {
    const detail = byId.get(run.record.id);
    return detail
      ? {
          ...run,
          historyIncomplete: detail.historyIncomplete === true,
          record: { ...run.record, firstPrompt: detail.record.firstPrompt },
        }
      : run;
  });
}

export function applyDetails(
  state: DesktopState | undefined,
  frames: Readonly<Record<string, DetailFrame>>,
): DesktopState | undefined {
  if (!state) return state;
  let next = state;
  for (const scope of liveDetails(state)) {
    const frame = frames[detailScopeKey(scope)];
    if (!frame || frame.closed) continue;
    const payload = frame.payload;
    if (payload.kind === "conversation" && scope.kind === "conversation") {
      const generation = scope.generation;
      const relay = payload.chat.kind === "relay";
      const matches = (chat: OrchestrationChat) =>
        chat.generation === generation &&
        (relay
          ? chat.kind === "relay" && chat.conversationId === scope.conversationId
          : chat.run?.id === scope.conversationId && chat.projectId === scope.projectId);
      const owner = state.snapshot.chats.find(matches);
      if ((payload.chat.rewindRevision ?? 0) < (owner?.rewindRevision ?? 0)) continue;
      const overlay = (chat: OrchestrationChat) =>
        matches(chat) &&
        payload.chat.history &&
        (state.snapshot.summaryOnly || frame.revision >= state.snapshot.revision || !chat.history)
          ? { ...chat, history: payload.chat.history }
          : chat;
      next = {
        ...next,
        snapshot: { ...next.snapshot, chats: next.snapshot.chats.map(overlay) },
      };
      const id = payload.chat.run?.id;
      if (!id) continue;
      const eventKey = chatEventKey(payload.chat);
      const events =
        frame.revision >= (state.chatEventRevisions?.[eventKey] ?? -1)
          ? eventsOf(payload.chat.events)
          : (state.chatEventsByRun[eventKey] ?? []);
      next = {
        ...next,
        chatEventsByRun: { ...next.chatEventsByRun, [id]: events, [eventKey]: events },
      };
    } else if (
      payload.kind === "project" &&
      frame.revision >= (state.projectViews?.[payload.projectId]?.revision ?? -1)
    ) {
      const own: DesktopState["events"] = {};
      for (const { event } of payload.events) {
        own[event.runId] ??= [];
        own[event.runId]?.push(event);
      }
      next = {
        ...next,
        projectViews: {
          ...next.projectViews,
          [payload.projectId]: {
            runs: state.snapshot.summaryOnly
              ? withRunDetails(
                  next.projectViews?.[payload.projectId]?.runs ?? payload.runs,
                  payload.runs,
                )
              : payload.runs,
            events: own,
            revision: frame.revision,
            detail: {
              directory: payload.directory,
              files: payload.files,
              worktrees: payload.worktrees,
              reviews: payload.reviews ?? [],
              liveIds: payload.liveIds,
              ...(payload.gitReadiness ? { gitReadiness: payload.gitReadiness } : {}),
            },
          },
        },
      };
    } else if (payload.kind === "target" && scope.kind === "target") {
      const ids = new Set(
        next.snapshot.runs
          .filter(
            (run) =>
              run.relay?.targetId === scope.targetId &&
              run.relay.conversationId === scope.conversationId &&
              run.relay.generation === scope.generation,
          )
          .map((run) => run.record.id),
      );
      const own: DesktopState["events"] = Object.fromEntries([...ids].map((id) => [id, []]));
      for (const { event } of payload.events)
        if (ids.has(event.runId)) own[event.runId]?.push(event);
      next = {
        ...next,
        events: { ...next.events, ...own },
        snapshot: {
          ...next.snapshot,
          runs: withRunDetails(next.snapshot.runs, payload.runs),
        },
      };
    }
  }
  return next;
}

/** Retain view data on navigation, but never retain a closed runtime's authority. */
export function useScopedDetails(
  api: ApplicationClient,
  state: DesktopState | undefined,
  fail: (message: string) => void,
  workerId?: string,
  active = true,
  shown?: ShownChat,
  lastProject?: string,
  /** Watch every loaded project, for a page that lists all of their details. */
  everyProject = false,
  /** Additional visible chats, independent of the selection in Chats. */
  ...beside: (OrchestrationChat | undefined)[]
) {
  const { connected, epoch } = useConnectionState();
  const [frames, setFrames] = useState<Record<string, DetailFrame>>({});
  const scopes = JSON.stringify(
    requestedDetails(
      state,
      workerId,
      active && connected,
      shown,
      lastProject,
      everyProject,
      ...(connected ? beside : []),
    ),
  );
  const live = JSON.stringify(liveDetails(state).map(detailScopeKey));
  // biome-ignore lint/correctness/useExhaustiveDependencies: Replacing the transport, error sink, or SSE connection epoch must dispose and re-subscribe detail streams.
  const subscriptions = useMemo(() => new Map<string, () => void>(), [api, fail, epoch]);
  useEffect(() => {
    const keys = new Set<string>(JSON.parse(live));
    setFrames((frames) =>
      Object.fromEntries(Object.entries(frames).filter(([key]) => keys.has(key))),
    );
  }, [live]);
  useEffect(() => {
    // Legacy test/embed transports can still use the existing app stream.
    if (!api.onDetails || !api.subscribeDetails || !api.readDetails || !api.unsubscribeDetails)
      return;
    const requested = JSON.parse(scopes) as DetailScope[];
    const keys = new Set(requested.map(detailScopeKey));
    for (const [key, stop] of subscriptions) {
      if (keys.has(key)) continue;
      stop();
      subscriptions.delete(key);
    }
    for (const scope of requested) {
      const key = detailScopeKey(scope);
      if (subscriptions.has(key)) continue;
      subscriptions.set(
        key,
        startDetailStream(
          api,
          { scope, subscriptionId: randomId() },
          (frame) => setFrames((frames) => ({ ...frames, [key]: frame })),
          fail,
        ),
      );
    }
  }, [api, scopes, fail, subscriptions]);
  useEffect(
    () => () => {
      for (const stop of subscriptions.values()) stop();
      subscriptions.clear();
    },
    [subscriptions],
  );
  return useMemo(() => applyDetails(state, frames), [state, frames]);
}
