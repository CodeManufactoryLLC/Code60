import { expect, it } from "vitest";
import {
  type DesktopRun,
  type DetailFrame,
  detailScopeKey,
  type KnownProject,
  type LoadedProject,
  type OrchestrationChat,
  type Snapshot,
} from "../bridge/index.js";
import { chatEventKey } from "./chats.js";
import { applyDetails, requestedDetails } from "./scoped-details.js";
import { shownView } from "./shown-view.js";
import { applyUpdate, type DesktopState } from "./snapshot-state.js";

/**
 * An app snapshot as these tests describe it: with the chat a window shows and the shown
 * project's folder, which `apply` drops, as the backend no longer sends them.
 */
type Fixture = Snapshot & { chat?: OrchestrationChat; directory?: string | null };
/** The chat the latest update showed, which `eventsOf` reads. */
let lastShown: OrchestrationChat | undefined;
const apply = (state: DesktopState | undefined, update: Fixture) => {
  const { chat, directory: _directory, ...wire } = update;
  if (chat) lastShown = chat;
  return applyUpdate(state, wire);
};
/** The events of the chat the latest update showed, as the shown view reads them. */
const eventsOf = (state: DesktopState | undefined) =>
  state && lastShown ? (state.chatEventsByRun[chatEventKey(lastShown)] ?? []) : undefined;

/** A loaded project the database did not save, so its runtime ID is its only ID. */
const loaded = ({
  id,
  path,
  ...rest
}: { id: string; path: string } & Partial<LoadedProject>): KnownProject => ({
  id,
  instanceId: id,
  unsaved: true,
  path,
  openedAt: "",
  loaded: { active: false, chatIds: [], workerIds: [], ...rest },
});

const projectId = "ecbf4965-efc3-48ea-bd30-02738cc2d2dc";
const chat = {
  kind: "project",
  projectId,
  generation: 1,
  run: { id: "chat" },
  events: [],
  plans: [],
  directory: "/a",
  updates: { paused: false, pending: 0 },
  error: null,
} as unknown as OrchestrationChat;
const snapshot = {
  revision: 100,
  database: "/db",
  databaseEpoch: 2,
  directory: "/a",
  runs: [],
  liveIds: [],
  events: [],
  chat,
  chats: [chat],
  knownProjects: [loaded({ id: projectId, path: "/a" })],
} as unknown as Fixture;
const detail = (): DetailFrame => ({
  subscriptionId: "subscription",
  scope: {
    kind: "conversation",
    conversationId: "chat",
    generation: 1,
    projectId,
    databaseEpoch: 2,
  },
  revision: 5,
  previousRevision: null,
  closed: false,
  payload: {
    kind: "conversation",
    chat: {
      ...chat,
      events: [{ revision: 5, event: { type: "message", runId: "chat", at: "", text: "A reply" } }],
    },
  },
});
it("keeps repeated saved conversation IDs and their detail overlays qualified by project", () => {
  const second = { ...chat, projectId: "b7cdf9b2-cf49-4de9-a45e-36c6c3c31296", directory: "/b" };
  const state = apply(undefined, { ...snapshot, summaryOnly: true, chats: [chat, second] });
  const a = detail();
  const b: DetailFrame = {
    ...a,
    closed: false,
    scope: { ...a.scope, projectId: second.projectId } as DetailFrame["scope"],
    payload: {
      kind: "conversation",
      chat: {
        ...second,
        events: [
          { revision: 5, event: { type: "message", runId: "chat", at: "", text: "B reply" } },
        ],
      },
    },
  };
  const merged = applyDetails(state, {
    [detailScopeKey(a.scope)]: a,
    [detailScopeKey(b.scope)]: b,
  });
  expect(merged?.chatEventsByRun[`${projectId}:chat`]).toMatchObject([{ text: "A reply" }]);
  expect(merged?.chatEventsByRun[`${second.projectId}:chat`]).toMatchObject([{ text: "B reply" }]);
  expect(eventsOf(merged)).toMatchObject([{ text: "A reply" }]);
});
it("does not overlay a pre-Undo detail cache after the same project conversation rewinds", () => {
  const rewound = { ...chat, rewindRevision: 1 };
  const state = apply(undefined, {
    ...snapshot,
    summaryOnly: true,
    chat: rewound,
    chats: [rewound],
  });
  const old = detail();
  const result = applyDetails(state, { [detailScopeKey(old.scope)]: old });
  expect(eventsOf(result)).toEqual([]);
  expect(result?.chatEventsByRun.chat).toEqual([]);
});
const relay = {
  ...chat,
  kind: "relay",
  conversationId: "relay",
  generation: 3,
  run: { ...chat.run, id: "relay-run" },
} as OrchestrationChat;
const worker = (id = "worker-a", targetId = "target-a"): DesktopRun =>
  ({
    record: { id, firstPrompt: "", status: "running" },
    relay: {
      conversationId: "relay",
      generation: 3,
      taskId: "task",
      targetId,
      cwd: `/targets/${targetId}`,
      workspaceMode: "direct",
    },
  }) as DesktopRun;
it("does not request conversation, worker or project payloads for navigation homes", () => {
  const state = apply(undefined, {
    ...snapshot,
    summaryOnly: true,
    runs: [worker()],
    chat: relay,
    chats: [relay],
  });
  expect(requestedDetails(state, "worker-a", false)).toEqual([]);
  expect(requestedDetails(state, undefined, false)).toEqual([]);
  expect(requestedDetails(state, "worker-a", true).map((scope) => scope.kind)).toEqual([
    "project",
    "target",
  ]);
});
it("watches the Ask drawer's Relay chat on every page, once", () => {
  const state = apply(undefined, {
    ...snapshot,
    summaryOnly: true,
    runs: [worker()],
    chat,
    chats: [chat, relay],
  });
  const relayScope = { kind: "conversation", conversationId: "relay", generation: 3 };
  // A navigation home watches nothing of its own, but the drawer's chat still streams.
  expect(requestedDetails(state, undefined, false, undefined, undefined, false, relay)).toEqual([
    relayScope,
  ]);
  const shown = requestedDetails(state, undefined, true, undefined, undefined, false, relay);
  expect(shown).toContainEqual(relayScope);
  expect(shown.map((scope) => scope.kind)).toEqual(["project", "conversation", "conversation"]);
  // Shown in Chats and in the drawer, Relay's chat is watched once.
  const both = requestedDetails(state, undefined, true, "relay:", undefined, false, relay);
  expect(
    both.filter((scope) => detailScopeKey(scope) === detailScopeKey(relayScope as never)),
  ).toHaveLength(1);
  // The spec can stream alongside Relay even when neither is selected in Chats.
  expect(
    requestedDetails(state, undefined, false, undefined, undefined, false, relay, chat, chat),
  ).toEqual([relayScope, detail().scope]);
  // A drawer chat with no generation yet adds nothing.
  expect(
    requestedDetails(state, undefined, false, undefined, undefined, false, {
      ...relay,
      generation: undefined,
    } as unknown as OrchestrationChat),
  ).toEqual([]);
});
it("hydrates Relay history when provider startup failed without a run", () => {
  const failed = { ...relay, run: null, error: "Provider failed" };
  const state = apply(undefined, {
    ...snapshot,
    summaryOnly: true,
    chat: failed,
    chats: [failed],
  });
  const scope = requestedDetails(state).find((scope) => scope.kind === "conversation");
  if (!scope) throw new Error("Missing Relay scope");
  const history = {
    serialized: "Preserved history",
    characters: 17,
    older: false,
    incomplete: true,
    cursor: null,
  };
  const frame: DetailFrame = {
    subscriptionId: "history",
    scope,
    revision: 100,
    previousRevision: null,
    closed: false,
    payload: { kind: "conversation", chat: { ...failed, history } },
  };
  const result = applyDetails(state, { [detailScopeKey(scope)]: frame });
  expect(result?.snapshot.chats[0]?.history).toEqual(history);
});
it("refreshes inactive worker metadata without letting cached detail frames rewind it", () => {
  const a: DesktopRun = worker("background");
  delete a.relay;
  const inactive = {
    id: "inactive",
    path: "/inactive",
    active: true,
    chatIds: [],
    workerIds: ["background"],
    workerSummaries: [a],
  };
  // The window shows the main project; the inactive one is open beside it.
  const initial = apply(undefined, {
    ...snapshot,
    summaryOnly: true,
    knownProjects: [...(snapshot.knownProjects ?? []), loaded(inactive)],
  });
  const scope = { kind: "project" as const, projectId: inactive.id, databaseEpoch: 2 };
  const frame: DetailFrame = {
    subscriptionId: "cached",
    scope,
    revision: 5,
    previousRevision: null,
    closed: false,
    payload: {
      kind: "project",
      projectId: inactive.id,
      databaseEpoch: 2,
      directory: inactive.path,
      runs: [a],
      liveIds: [],
      events: [],
      files: null,
      worktrees: null,
      reviews: [],
    },
  };
  const complete = { ...a, record: { ...a.record, status: "finished" as const } };
  const added = { ...a, record: { ...a.record, id: "new-worker" } };
  const next = apply(initial, {
    ...initial.snapshot,
    revision: 101,
    knownProjects: [
      ...(snapshot.knownProjects ?? []),
      loaded({
        ...inactive,
        workerIds: ["background", "new-worker"],
        workerSummaries: [complete, added],
      }),
    ],
  });
  const merged = applyDetails(next, { [detailScopeKey(scope)]: frame });
  expect(
    merged?.projectViews?.inactive?.runs.map((run) => [run.record.id, run.record.status]),
  ).toEqual([
    ["background", "finished"],
    ["new-worker", "running"],
  ]);
  expect(requestedDetails(next)).not.toContainEqual(scope);
});
it("requests only the selected Relay worker target and refuses historical generations", () => {
  const state = apply(undefined, {
    ...snapshot,
    summaryOnly: true,
    chat: relay,
    chats: [relay],
    runs: [worker(), worker("worker-b", "target-b")],
  });
  expect(requestedDetails(state, "worker-a")).toEqual([
    { kind: "project", projectId, databaseEpoch: 2 },
    { kind: "target", targetId: "target-a", conversationId: "relay", generation: 3 },
  ]);
  const stale = worker();
  if (!stale.relay) throw new Error("fixture");
  stale.relay.generation = 2;
  expect(
    requestedDetails({ ...state, snapshot: { ...state.snapshot, runs: [stale] } }, "worker-a"),
  ).not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: "target" })]));
});
it("hydrates target events independently of app revisions without regressing pushed status or crossing targets", () => {
  const state = apply(undefined, {
    ...snapshot,
    summaryOnly: true,
    chat: relay,
    chats: [relay],
    runs: [worker(), worker("worker-b", "target-b")],
    liveIds: ["worker-a", "worker-b"],
  });
  const frame: DetailFrame = {
    subscriptionId: "target-view",
    scope: { kind: "target", targetId: "target-a", conversationId: "relay", generation: 3 },
    revision: 5,
    previousRevision: null,
    closed: false,
    payload: {
      kind: "target",
      targetId: "target-a",
      cwd: "/targets/target-a",
      runs: [
        {
          ...worker(),
          historyIncomplete: true,
          record: { ...worker().record, status: "idle", firstPrompt: "Original prompt" },
        },
      ],
      events: [
        { revision: 1, event: { type: "message", runId: "worker-a", at: "", text: "Owned reply" } },
        {
          revision: 2,
          event: { type: "message", runId: "worker-b", at: "", text: "Other target" },
        },
      ],
    },
  };
  const frames = { [detailScopeKey(frame.scope)]: frame };
  const next = applyDetails(state, frames);
  expect(next?.events["worker-a"]).toMatchObject([{ text: "Owned reply" }]);
  expect(next?.events["worker-b"]).toEqual(state.events["worker-b"]);
  expect(next?.snapshot.runs[0]?.record).toMatchObject({
    status: "running",
    firstPrompt: "Original prompt",
  });
  expect(next?.snapshot.runs[0]?.historyIncomplete).toBe(true);
  const replaced = { ...relay, generation: 4 };
  expect(
    applyDetails({ ...state, snapshot: { ...state.snapshot, chats: [replaced] } }, frames)?.events[
      "worker-a"
    ],
  ).toEqual(state.events["worker-a"]);
});
it("does not let summary metadata advance a project detail fence or clear requested content", () => {
  const state = apply(undefined, { ...snapshot, summaryOnly: true });
  const frame: DetailFrame = {
    subscriptionId: "project-view",
    scope: { kind: "project", projectId, databaseEpoch: 2 },
    revision: 5,
    previousRevision: null,
    closed: false,
    payload: {
      kind: "project",
      projectId,
      databaseEpoch: 2,
      directory: "/a",
      runs: [],
      liveIds: [],
      events: [
        {
          revision: 5,
          event: { type: "message", runId: "project-worker", at: "", text: "Project reply" },
        },
      ],
      worktrees: { repository: "/a", worktrees: [] },
      files: null,
      reviews: [],
    },
  };
  const frames = { [detailScopeKey(frame.scope)]: frame };
  expect(state.projectViews?.[projectId]?.revision ?? -1).toBe(-1);
  const advanced = apply(state, { ...snapshot, summaryOnly: true, revision: 200 });
  const merged = shownView(applyDetails(advanced, frames), undefined);
  expect(merged?.events["project-worker"]).toMatchObject([{ text: "Project reply" }]);
  expect(merged?.snapshot.worktrees?.repository).toBe("/a");
  expect(merged?.snapshot.revision).toBe(200);
});
it("requests explicit selected project/conversation identities and never invents missing ownership", () => {
  expect(requestedDetails(undefined)).toEqual([]);
  const state = apply(undefined, snapshot);
  const unbound: OrchestrationChat = { ...chat };
  delete unbound.projectId;
  expect(requestedDetails(state)).toEqual([
    { kind: "project", projectId, databaseEpoch: 2 },
    { kind: "conversation", conversationId: "chat", generation: 1, projectId, databaseEpoch: 2 },
  ]);
  expect(
    requestedDetails({
      ...state,
      // No open project to show, and a chat without its project's identity.
      snapshot: { ...snapshot, knownProjects: [], chats: [unbound] },
    }),
  ).toEqual([]);
  // A page listing every project's details also watches every other loaded project.
  const other = {
    ...snapshot.knownProjects?.[0],
    id: "other-project",
    instanceId: "other-project",
  } as KnownProject;
  const both = {
    ...state,
    snapshot: {
      ...state.snapshot,
      knownProjects: [...(state.snapshot.knownProjects ?? []), other],
    },
  };
  expect(
    requestedDetails(both, undefined, true, undefined, undefined, true).filter(
      (scope) => scope.kind === "project",
    ),
  ).toEqual([
    { kind: "project", projectId, databaseEpoch: 2 },
    { kind: "project", projectId: "other-project", databaseEpoch: 2 },
  ]);
  expect(requestedDetails(both).filter((scope) => scope.kind === "project")).toHaveLength(1);
  const relay = { ...chat, kind: "relay", conversationId: "relay" } as OrchestrationChat;
  expect(
    requestedDetails({
      ...state,
      snapshot: { ...snapshot, knownProjects: [], database: null, chats: [relay] },
    }),
  ).toEqual([{ kind: "conversation", conversationId: "relay", generation: 1 }]);
});
it("merges detail revisions independently of app revisions and refuses stale generations/epochs", () => {
  const state = apply(undefined, snapshot);
  const frame = detail();
  const frames = { [detailScopeKey(frame.scope)]: frame };
  const merged = applyDetails(state, frames);
  expect(eventsOf(merged)).toMatchObject([{ text: "A reply" }]);
  expect(merged?.snapshot.revision).toBe(100);
  expect(
    eventsOf(applyDetails({ ...state, snapshot: { ...snapshot, databaseEpoch: 3 } }, frames)),
  ).toEqual([]);
  const replaced = { ...chat, generation: 2 };
  expect(
    eventsOf(applyDetails({ ...state, snapshot: { ...snapshot, chats: [replaced] } }, frames)),
  ).toEqual([]);
  expect(applyDetails(undefined, frames)).toBeUndefined();
  expect(
    eventsOf(applyDetails(state, { [detailScopeKey(frame.scope)]: { ...frame, closed: true } })),
  ).toEqual([]);
});
it("does not replace newer pushed conversation events with a cached pre-navigation detail", () => {
  const newer = {
    ...chat,
    events: [
      {
        revision: 80,
        event: { type: "message" as const, runId: "chat", at: "", text: "New reply" },
      },
    ],
  };
  const state = apply(undefined, { ...snapshot, chat: newer, chats: [newer] });
  const frame = detail();
  expect(eventsOf(applyDetails(state, { [detailScopeKey(frame.scope)]: frame }))).toMatchObject([
    { text: "New reply" },
  ]);
});

it("retains inactive conversation details without changing selection and drops closed owners", () => {
  const other: OrchestrationChat = {
    ...chat,
    projectId: "other-project",
    run: { ...chat.run, id: "other-chat" } as NonNullable<OrchestrationChat["run"]>,
  };
  const state = apply(undefined, { ...snapshot, chat: other, chats: [chat, other] });
  const frame = detail();
  const frames = { [detailScopeKey(frame.scope)]: frame };
  expect(applyDetails(state, frames)?.chatEventsByRun.chat).toMatchObject([{ text: "A reply" }]);
  expect(eventsOf(applyDetails(state, frames))).toEqual([]);
  const closed = apply(state, {
    ...snapshot,
    revision: 101,
    chat: other,
    chats: [other],
    knownProjects: [],
  });
  expect(applyDetails(closed, frames)?.chatEventsByRun.chat).toBeUndefined();
});

it("does not replace newer pushed background plan progress with a pre-navigation detail cache", () => {
  const currentPlan = {
    id: "plan",
    chatId: "chat",
    project: "/a",
    title: "Revised plan",
    revision: 3,
    proposalRevision: 2,
    state: "completed" as const,
    completed: 2,
    total: 2,
  };
  const other = { ...chat, run: { ...chat.run, id: "other-chat" } } as OrchestrationChat;
  const state = apply(undefined, {
    ...snapshot,
    chat: other,
    chats: [{ ...chat, plans: [currentPlan] }, other],
  });
  const frame = detail();
  const merged = applyDetails(state, { [detailScopeKey(frame.scope)]: frame });
  expect(merged?.snapshot.chats[0]?.plans).toEqual([currentPlan]);
  expect(merged?.chatEventsByRun.chat).toMatchObject([{ text: "A reply" }]);
});

it("does not publish plan revisions ahead of the app's atomic selection/summary frame", () => {
  const state = apply(undefined, snapshot);
  const frame = detail();
  if (frame.closed || frame.payload.kind !== "conversation") throw new Error("fixture");
  frame.revision = 101;
  frame.payload.chat.plans = [
    {
      id: "background-plan",
      chatId: "chat",
      project: "/a",
      title: "Background revision",
      revision: 2,
      proposalRevision: 2,
      state: "draft",
      completed: 0,
      total: 2,
    },
  ];
  const merged = applyDetails(state, { [detailScopeKey(frame.scope)]: frame });
  expect(merged?.snapshot.chats.find((entry) => entry.run?.id === "chat")?.plans).toEqual([]);
  expect(eventsOf(merged)).toMatchObject([{ text: "A reply" }]);
});

it("merges requested project details into only their owning retained view", () => {
  const state = apply(undefined, snapshot);
  const frame: DetailFrame = {
    subscriptionId: "project-subscription",
    scope: { kind: "project", projectId, databaseEpoch: 2 },
    revision: 101,
    previousRevision: null,
    closed: false,
    payload: {
      kind: "project",
      projectId,
      databaseEpoch: 2,
      directory: "/a",
      runs: [],
      liveIds: [],
      worktrees: null,
      files: null,
      reviews: [],
      events: [
        {
          revision: 101,
          event: { type: "message", runId: "worker-a", at: "", text: "A worker reply" },
        },
      ],
    },
  };
  const frames = { [detailScopeKey(frame.scope)]: frame };
  expect(shownView(applyDetails(state, frames), undefined)?.events["worker-a"]).toMatchObject([
    { text: "A worker reply" },
  ]);
  const other = {
    ...state,
    snapshot: { ...snapshot, revision: 150 },
  };
  const retained = applyDetails(other, frames);
  expect(retained?.events["worker-a"]).toBeUndefined();
  expect(retained?.projectViews?.[projectId]?.events["worker-a"]).toMatchObject([
    { text: "A worker reply" },
  ]);
});

it("gives a chat the same event array until its events change, so its transcript is not rebuilt", () => {
  const frame = detail();
  const frames = { [detailScopeKey(frame.scope)]: frame };
  const first = applyUpdate(undefined, { ...snapshot, summaryOnly: true });
  // An unrelated app update arrives: the stored chat and the applied detail frame are unchanged.
  const second = applyUpdate(first, { ...snapshot, summaryOnly: true, revision: 101 });
  expect(second.chatEventsByRun.chat).toBe(first.chatEventsByRun.chat);
  const shown = applyDetails(first, frames)?.chatEventsByRun.chat;
  expect(shown).toHaveLength(1);
  expect(applyDetails(second, frames)?.chatEventsByRun.chat).toBe(shown);
  // A frame with another event gives a new array.
  const next = detail();
  if (!next.closed && next.payload.kind === "conversation")
    next.payload.chat.events.push({
      revision: 6,
      event: { type: "message", runId: "chat", at: "", text: " continues" },
    });
  const grown = applyDetails(second, { [detailScopeKey(next.scope)]: { ...next, revision: 6 } });
  expect(grown?.chatEventsByRun.chat).not.toBe(shown);
  expect(grown?.chatEventsByRun.chat).toHaveLength(2);
});
