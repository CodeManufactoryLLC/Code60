import {
  type DesktopRun,
  expandSnapshot,
  type RunDeltaBase,
  type Snapshot,
} from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { chatEventKey } from "./chats.js";
export interface DesktopState {
  /** Renderer-only epochs retain replacement boundaries even when React batches renders. */
  databaseGeneration: number;
  projectGeneration: number;
  snapshot: Snapshot;
  events: Record<string, RunEvent[]>;
  chatEvents: RunEvent[];
  chatEventsByRun: Record<string, RunEvent[]>;
  /** Actual conversation event fences, independent of unrelated app revisions. */
  chatEventRevisions?: Record<string, number>;
  projectViews?: Record<
    string,
    {
      runs: DesktopRun[];
      events: Record<string, RunEvent[]>;
      revision: number;
      /** The project's files, worktrees and reviews, once its detail stream sent them. */
      detail?: import("./shown-view.js").ProjectDetail;
    }
  >;
  /** Run lists as the app summary stream last sent them; explicit snapshots never replace it. */
  runBase?: RunDeltaBase;
}

/** A live frame whose run-list patch needs a newer full read than this state holds. */
export function missesRunBase(state: DesktopState | undefined, frame: Snapshot): boolean {
  return expandSnapshot(state?.runBase, frame) === "gap";
}

export function hasOrchestrationProvider(
  snapshot: Pick<Snapshot, "agents" | "orchestration" | "agentSetup"> | undefined,
): boolean {
  const provider = snapshot?.orchestration.provider;
  return (
    snapshot?.agentSetup?.complete === true &&
    provider != null &&
    snapshot.agents.includes(provider)
  );
}

/** Snapshot revisions and event revisions avoid duplicates across initial load and reload. */
export function applyUpdate(state: DesktopState | undefined, frame: Snapshot): DesktopState {
  const expanded = expandSnapshot(state?.runBase, frame);
  // The stream rereads on a gap before merging, so only a superseded frame reaches this.
  if (state && typeof expanded === "string") return state;
  const { snapshot: update, base: runBase } =
    typeof expanded === "string" ? { snapshot: frame, base: undefined } : expanded;
  // An explicit snapshot may be newer than the stream, whose own position still advances.
  if (state && update.revision <= state.snapshot.revision)
    return runBase === state.runBase || !runBase ? state : { ...state, runBase };
  const sameDatabase =
    state?.snapshot.database === update.database &&
    state?.snapshot.databaseEpoch === update.databaseEpoch;
  const sameWorkspace =
    sameDatabase &&
    state?.snapshot.directory === update.directory &&
    state?.snapshot.projectInstanceId === update.projectInstanceId;
  const projectViews = sameDatabase ? { ...state?.projectViews } : {};
  const retained = update.projectInstanceId ? projectViews[update.projectInstanceId] : undefined;
  const events = sameWorkspace ? { ...state.events } : { ...retained?.events };
  const after = sameWorkspace ? state.snapshot.revision : (retained?.revision ?? -1);
  const relayWorkers = new Set(update.runs.filter((run) => run.relay).map((run) => run.record.id));
  for (const id of relayWorkers) events[id] = update.summaryOnly ? (state?.events[id] ?? []) : [];
  for (const run of state?.snapshot.runs ?? [])
    if (run.relay && !relayWorkers.has(run.record.id)) delete events[run.record.id];
  for (const entry of update.events) {
    const id = entry.event.runId;
    if (!relayWorkers.has(id) && entry.revision <= after) continue;
    events[id] = [...(events[id] ?? []), entry.event];
  }
  const previousChats = sameDatabase ? state?.chatEventsByRun : {};
  const chatEventsByRun: Record<string, RunEvent[]> = {};
  const chatEventRevisions: Record<string, number> = {};
  for (const chat of update.chats.length ? update.chats : [update.chat]) {
    const id = chat.run?.id;
    if (!id) continue;
    const eventKey = chatEventKey(chat);
    const previousChat =
      state?.snapshot.chats.find((item) => chatEventKey(item) === eventKey) ??
      (state && chatEventKey(state.snapshot.chat) === eventKey ? state.snapshot.chat : undefined);
    const rewound = (previousChat?.rewindRevision ?? 0) !== (chat.rewindRevision ?? 0);
    chatEventRevisions[id] = chat.events.reduce(
      (revision, entry) => Math.max(revision, entry.revision),
      (sameDatabase && !rewound ? state?.chatEventRevisions?.[eventKey] : undefined) ?? -1,
    );
    if (chat.kind === "relay") {
      // Relay snapshots carry one bounded replacement window, never an append-only UI lifetime.
      const previous = state?.snapshot.chats.find((item) => item.run?.id === id);
      chatEventsByRun[id] =
        update.summaryOnly && !rewound && previous?.generation === chat.generation
          ? (state?.chatEventsByRun[id] ?? [])
          : chat.events.map((entry) => entry.event);
      continue;
    }
    const previous = rewound ? undefined : previousChats?.[eventKey];
    const after = previous ? (state?.chatEventRevisions?.[eventKey] ?? -1) : -1;
    const added = chat.events
      .filter((entry) => entry.revision > after && entry.event.runId === id)
      .map((entry) => entry.event);
    // An update with nothing new for this chat keeps its array, so its transcript is not rebuilt.
    const merged = previous && !added.length ? previous : [...(previous ?? []), ...added];
    chatEventsByRun[id] = merged;
    if (eventKey !== id) {
      chatEventsByRun[eventKey] = merged;
      chatEventRevisions[eventKey] = chatEventRevisions[id] ?? -1;
    }
  }
  const chatEvents = chatEventsByRun[chatEventKey(update.chat)] ?? [];
  if (update.projectInstanceId)
    projectViews[update.projectInstanceId] = {
      ...(retained?.detail ? { detail: retained.detail } : {}),
      runs: update.runs.filter((run) => !run.relay),
      events: Object.fromEntries(Object.entries(events).filter(([id]) => !relayWorkers.has(id))),
      revision: update.summaryOnly ? (retained?.revision ?? -1) : update.revision,
    };
  if (update.openProjects) {
    const open = new Set(update.openProjects.map((project) => project.id));
    for (const id of Object.keys(projectViews)) if (!open.has(id)) delete projectViews[id];
    for (const project of update.openProjects) {
      if (project.id === update.projectInstanceId || !project.workerSummaries) continue;
      const previous = projectViews[project.id];
      const byId = new Map(previous?.runs.map((run) => [run.record.id, run]));
      projectViews[project.id] = {
        runs: project.workerSummaries.map((run) => ({
          ...run,
          record: {
            ...run.record,
            firstPrompt: byId.get(run.record.id)?.record.firstPrompt ?? run.record.firstPrompt,
          },
        })),
        events: previous?.events ?? {},
        revision: previous?.revision ?? -1,
        ...(previous?.detail ? { detail: previous.detail } : {}),
      };
    }
  }
  return {
    ...(runBase ? { runBase } : {}),
    projectViews,
    databaseGeneration: (state?.databaseGeneration ?? 0) + (state && !sameDatabase ? 1 : 0),
    projectGeneration: (state?.projectGeneration ?? 0) + (state && !sameWorkspace ? 1 : 0),
    snapshot: {
      ...update,
      events: [],
      chat: { ...update.chat, events: [] },
      chats: update.chats.map((chat) => ({ ...chat, events: [] })),
    },
    events,
    chatEvents,
    chatEventsByRun,
    chatEventRevisions,
  };
}
