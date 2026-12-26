import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import {
  type DesktopRun,
  type DetailFrame,
  detailScopeKey,
  type OrchestrationChat,
  type Snapshot,
} from "../bridge/index.js";
import {
  chatEventKey,
  openedChat,
  projectShownKey,
  projectViewId,
  projectViewKey,
  relayChatKey,
  shownChatKey,
} from "./chats.js";
import { applyDetails, requestedDetails } from "./scoped-details.js";
import {
  campaignAssistantProject,
  initialProject,
  type ShownState,
  shownGeneration,
  shownProjectId,
  shownView,
  showOpened,
  useShownView,
} from "./shown-view.js";
import { applyUpdate, type DesktopState } from "./snapshot-state.js";

const a = "ecbf4965-efc3-48ea-bd30-02738cc2d2dc";
const b = "b7cdf9b2-cf49-4de9-a45e-36c6c3c31296";
const projectChat = (projectId: string, id: string, directory: string) =>
  ({
    kind: "project",
    projectId,
    generation: 1,
    run: { id },
    events: [],
    directory,
    updates: { paused: false, pending: 0 },
    error: null,
  }) as unknown as OrchestrationChat;
const run = (id: string, relay = false): DesktopRun =>
  ({
    record: { id, firstPrompt: "", status: "running" },
    ...(relay
      ? {
          relay: {
            conversationId: "relay",
            generation: 3,
            taskId: "task",
            targetId: "target",
            cwd: "/target",
            workspaceMode: "direct",
          },
        }
      : {}),
  }) as DesktopRun;
const chatA = projectChat(a, "chat-a", "/a");
const chatB = projectChat(b, "chat-b", "/b");
const loadedA = {
  active: true,
  chatIds: ["chat-a"],
  workerIds: ["worker-a"],
  workerSummaries: [run("worker-a")],
};
const loadedB = {
  active: false,
  chatIds: ["chat-b"],
  workerIds: ["worker-b"],
  workerSummaries: [],
};
const snapshot = {
  revision: 100,
  database: "/db",
  databaseEpoch: 2,
  active: true,
  runs: [run("relay-worker", true)],
  liveIds: ["relay-worker"],
  events: [],
  chats: [chatA, chatB],
  knownProjects: [
    { id: a, instanceId: a, unsaved: true, path: "/a", openedAt: "", loaded: loadedA },
    { id: b, instanceId: b, unsaved: true, path: "/b", openedAt: "", loaded: loadedB },
  ],
} as unknown as Snapshot;
const frameB: DetailFrame = {
  subscriptionId: "project-b",
  scope: { kind: "project", projectId: b, databaseEpoch: 2 },
  revision: 120,
  previousRevision: null,
  closed: false,
  payload: {
    kind: "project",
    projectId: b,
    databaseEpoch: 2,
    directory: "/b",
    runs: [run("worker-b")],
    liveIds: ["worker-b"],
    events: [
      { revision: 120, event: { type: "message", runId: "worker-b", at: "", text: "From B" } },
    ],
    worktrees: { repository: "b", worktrees: [] },
    files: null,
    reviews: [],
  },
};

it("shows the last opened project's chat until the window shows one of its own", () => {
  const state = applyUpdate(undefined, {
    ...snapshot,
    knownProjects: [
      {
        id: "known-a",
        path: "/a",
        openedAt: "2026-12-01T00:00:00Z",
        instanceId: a,
        loaded: loadedA,
      },
      {
        id: "known-b",
        path: "/b",
        openedAt: "2026-12-02T00:00:00Z",
        instanceId: b,
        loaded: loadedB,
      },
    ],
  });
  // B was opened last, whatever the backend selected.
  expect(initialProject(state)).toBe(b);
  expect(shownView(state, undefined)?.snapshot).toMatchObject({
    chat: chatB,
    projectId: b,
  });
  expect(shownView(state, "no-such-chat")?.snapshot.projectId).toBe(b);
  // Relay's chat keeps the project the window showed last.
  expect(shownProjectId(state, relayChatKey(), a)).toBe(a);
  expect(shownProjectId(state, relayChatKey(), "closed")).toBe(b);
  // A project loaded only for a request is shown last.
  const onDemand = {
    ...state,
    snapshot: {
      ...state.snapshot,
      knownProjects: (state.snapshot.knownProjects ?? []).map((entry) =>
        entry.instanceId === b && entry.loaded
          ? { ...entry, loaded: { ...entry.loaded, onDemand: true as const } }
          : entry,
      ),
    },
  };
  expect(initialProject(onDemand)).toBe(a);
  expect(initialProject(undefined)).toBeUndefined();
  // The backend's own project's data comes only from that project's views, never its fields.
  const sameProject = shownView(state, chatEventKey(chatA));
  expect(sameProject?.snapshot.projectId).toBe(a);
  expect(sameProject?.snapshot.runs.map((entry) => entry.record.id)).toEqual([
    "worker-a",
    "relay-worker",
  ]);
  expect(sameProject?.snapshot.files).toBeNull();
  // Its files, worktrees and reviews come from its own detail stream once that sends them.
  const frameA: DetailFrame = {
    ...frameB,
    subscriptionId: "project-a",
    scope: { kind: "project", projectId: a, databaseEpoch: 2 },
    payload: {
      ...frameB.payload,
      projectId: a,
      directory: "/a",
      runs: [run("worker-a")],
      liveIds: ["worker-a"],
      events: [],
      worktrees: { repository: "a-detail", worktrees: [] },
    },
  } as DetailFrame;
  const detailed = applyDetails(state, { [detailScopeKey(frameA.scope)]: frameA });
  const fromDetail = shownView(detailed, chatEventKey(chatA))?.snapshot;
  expect(fromDetail?.worktrees?.repository).toBe("a-detail");
  expect(fromDetail?.files).toBeNull();
  expect(fromDetail?.gitReadiness).toBeUndefined();
});

it("shows another project's chat with that project's own details, never the backend's", () => {
  const state = applyUpdate(undefined, snapshot);
  const key = chatEventKey(chatB);
  // The window subscribes to the shown chat and its project, not the backend's selection.
  expect(requestedDetails(state, undefined, true, key)).toEqual([
    { kind: "project", projectId: b, databaseEpoch: 2 },
    {
      kind: "conversation",
      conversationId: "chat-b",
      generation: 1,
      projectId: b,
      databaseEpoch: 2,
    },
  ]);
  // Before B's details arrive, its folder shows with no project data borrowed from A.
  const waiting = shownView(state, key)?.snapshot;
  expect(waiting).toMatchObject({
    chat: chatB,
    projectId: b,
    directory: "/b",
    active: false,
    files: null,
    worktrees: null,
    reviews: [],
  });
  expect(waiting?.gitReadiness).toBeUndefined();
  expect(waiting?.liveIds).toEqual(["relay-worker"]);

  const detailed = applyDetails(state, { [detailScopeKey(frameB.scope)]: frameB });
  const shown = shownView(detailed, key);
  expect(shown?.snapshot.runs.map((entry) => entry.record.id)).toEqual([
    "worker-b",
    "relay-worker",
  ]);
  expect(shown?.snapshot.liveIds).toEqual(["worker-b", "relay-worker"]);
  expect(shown?.snapshot.worktrees?.repository).toBe("b");
  expect(shown?.events["worker-b"]).toMatchObject([{ text: "From B" }]);
  expect(shown?.events["worker-a"]).toBeUndefined();
  // Project B's details survive later app updates that still select A.
  const later = applyUpdate(detailed, { ...snapshot, revision: 130 });
  expect(shownView(later, key)?.snapshot.worktrees?.repository).toBe("b");
});

type Seen = { view?: ShownState | undefined };
function Probe({ state, shown, seen }: { state: DesktopState; shown: string; seen: Seen }) {
  seen.view = useShownView(state, shown);
  return null;
}

it("moves the project generation when the shown project changes, and only then", () => {
  const first = shownGeneration(undefined, 4, a);
  expect(first).toEqual({ base: 4, project: a, generation: 5 });
  expect(shownGeneration(first, 4, a)).toBe(first);
  // Showing another project, or the backend replacing its own, resets project view state.
  const other = shownGeneration(first, 4, b);
  expect(other.generation).toBe(6);
  expect(shownGeneration(other, 7, b).generation).toBe(7);

  const state = applyUpdate(undefined, snapshot);
  const seen: Seen = {};
  renderToStaticMarkup(createElement(Probe, { state, shown: chatEventKey(chatB), seen }));
  expect(seen.view?.snapshot.projectId).toBe(b);
  expect(seen.view?.projectGeneration).toBe(state.projectGeneration + 1);
});

it("names the chat a new or restart reported making, and shows only that", () => {
  const opened = { type: "chat-opened", projectId: "a", id: "run" } as const;
  expect(openedChat(opened)).toBe(
    chatEventKey({ kind: "project", projectId: "a", run: { id: "run" } } as never),
  );
  expect(openedChat(undefined)).toBeUndefined();
  expect(openedChat({ type: "rewound", checkpointId: "c", text: "" })).toBeUndefined();
  const show = vi.fn();
  showOpened(show)(undefined);
  expect(show).not.toHaveBeenCalled();
  showOpened(show)(opened);
  expect(show).toHaveBeenCalledExactlyOnceWith("a:run");
  expect(() => showOpened(undefined)(opened)).not.toThrow();
});

it("shows a Relay chat by its assistant, connected or not, with the backend's project data", () => {
  const relayChat = (customAgentId: string | undefined, runId: string | null) =>
    ({
      kind: "relay",
      ...(customAgentId ? { customAgentId } : {}),
      conversationId: `${customAgentId ?? "relay"}-conversation`,
      run: runId ? { id: runId, status: "idle" } : null,
      events: [],
      directory: null,
      updates: { paused: false, pending: 0 },
      error: null,
    }) as unknown as OrchestrationChat;
  // Two disconnected assistants have no run ID to tell them apart.
  const writer = relayChat("writer", null);
  const reviewer = relayChat("reviewer", null);
  const state = applyUpdate(undefined, {
    ...snapshot,
    // As the backend sends them: assistants of no campaign.
    customAgents: [
      { id: "writer", name: "Writer" },
      { id: "reviewer", name: "Reviewer" },
    ] as unknown as NonNullable<Snapshot["customAgents"]>,
    chats: [relayChat(undefined, "relay-run"), writer, reviewer, chatA, chatB],
  });
  expect(shownChatKey(reviewer)).toBe(relayChatKey("reviewer"));
  const shown = shownView(state, relayChatKey("reviewer"));
  expect(shown?.snapshot.chat.conversationId).toBe("reviewer-conversation");
  expect(shown?.snapshot.projectId).toBe(a);
  expect(shown?.snapshot.runs.map((entry) => entry.record.id)).toEqual([
    "worker-a",
    "relay-worker",
  ]);
  expect(shownView(state, relayChatKey())?.snapshot.chat.run?.id).toBe("relay-run");
});

it("shows a project with no chat beside Relay's own chat, with that project's details", () => {
  const relay = {
    kind: "relay",
    conversationId: "relay-conversation",
    run: { id: "relay-run", status: "idle" },
    events: [],
    directory: null,
    updates: { paused: false, pending: 0 },
    error: null,
  } as unknown as OrchestrationChat;
  const writer = { ...relay, customAgentId: "writer", run: null } as OrchestrationChat;
  const state = applyUpdate(undefined, { ...snapshot, chats: [writer, relay, chatA] });
  // B has no chat in this window's list, so it is named by the project itself.
  expect(projectShownKey(state.snapshot.chats, b)).toBe(projectViewKey(b));
  expect(projectShownKey(state.snapshot.chats, a)).toBe(chatEventKey(chatA));
  expect(projectViewId(projectViewKey(b))).toBe(b);
  expect(projectViewId("project:")).toBeUndefined();
  expect(projectViewId(relayChatKey())).toBeUndefined();
  expect(projectViewId(undefined)).toBeUndefined();

  const key = projectViewKey(b);
  expect(requestedDetails(state, undefined, true, key)[0]).toEqual({
    kind: "project",
    projectId: b,
    databaseEpoch: 2,
  });
  const shown = shownView(applyDetails(state, { [detailScopeKey(frameB.scope)]: frameB }), key);
  expect(shown?.snapshot.chat.conversationId).toBe("relay-conversation");
  expect(shown?.snapshot.projectId).toBe(b);
  expect(shown?.snapshot.worktrees?.repository).toBe("b");
  expect(shown?.snapshot.runs.map((entry) => entry.record.id)).toEqual([
    "worker-b",
    "relay-worker",
  ]);
  // A project this window cannot reach falls back to the one opened last.
  expect(shownView(state, projectViewKey("gone"))?.snapshot.projectId).toBe(a);
  // With no Relay chat to show beside it, the project's own chat shows.
  const noRelay = applyUpdate(undefined, snapshot);
  expect(shownView(noRelay, key)?.snapshot).toMatchObject({ chat: chatB, projectId: b });
});

it("shows a campaign assistant beside its campaign's project, never the project shown last", () => {
  const campaign = "6f1d1a4e-6a0b-4d55-9b1e-6d5b8c3f0a11";
  const assistant = {
    kind: "relay",
    customAgentId: "helper",
    conversationId: "helper-conversation",
    run: null,
    events: [],
    directory: "/private/helper",
    updates: { paused: false, pending: 0 },
    error: null,
  } as unknown as OrchestrationChat;
  const owner = { ...chatB, campaign: { id: campaign } } as OrchestrationChat;
  const customAgents = [
    { id: "helper", name: "Helper", campaign },
    { id: "writer", name: "Writer" },
  ] as unknown as NonNullable<Snapshot["customAgents"]>;
  const state = applyUpdate(undefined, {
    ...snapshot,
    customAgents,
    chats: [assistant, { ...assistant, customAgentId: "writer" }, chatA, owner],
  });
  const key = relayChatKey("helper");
  expect(shownProjectId(state, key, a)).toBe(b);
  const shown = shownView(applyDetails(state, { [detailScopeKey(frameB.scope)]: frameB }), key);
  expect(shown?.snapshot).toMatchObject({ projectId: b, directory: "/b" });
  // An assistant of no campaign keeps the project the window showed last.
  expect(shownProjectId(state, relayChatKey("writer"), a)).toBe(a);
  // With its campaign's project not open here, it shows no project rather than another one.
  const closed = applyUpdate(undefined, {
    ...snapshot,
    customAgents,
    chats: [assistant, chatA],
  });
  expect(shownProjectId(closed, key, a)).toBeUndefined();
});

it("shows no project for an assistant until the assistants are known, never the one shown last", () => {
  const assistant = {
    kind: "relay",
    customAgentId: "helper",
    conversationId: "helper-conversation",
    run: null,
    events: [],
    directory: "/private/helper",
    updates: { paused: false, pending: 0 },
    error: null,
  } as unknown as OrchestrationChat;
  const pending = { chats: [assistant, chatA] };
  expect(campaignAssistantProject(pending, assistant)).toBeNull();
  // Relay's own chat is never an assistant, whether or not they are known.
  expect(campaignAssistantProject(pending, { kind: "relay" })).toBeUndefined();
  const { customAgents: _, ...unknown } = { ...snapshot, chats: [assistant, chatA] };
  const state = applyUpdate(undefined, unknown as Snapshot);
  expect(shownProjectId(state, relayChatKey("helper"), a)).toBeUndefined();
  // Once known to belong to no campaign, it keeps the project the window showed last.
  const known = applyUpdate(undefined, {
    ...snapshot,
    customAgents: [{ id: "helper", name: "Helper" }] as unknown as NonNullable<
      Snapshot["customAgents"]
    >,
    chats: [assistant, chatA],
  });
  expect(shownProjectId(known, relayChatKey("helper"), a)).toBe(a);
});
