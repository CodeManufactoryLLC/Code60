import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import { useFiles } from "./files.js";
import { ProjectScope, useProjectScope } from "./project-scope.js";
import { useProjectWorkspace, workerRunState } from "./project-workspace.js";
import { sessionPanelId } from "./session-panel.js";
import type { ShownSnapshot, ShownState } from "./shown-view.js";
import { initialTabs, type PageId } from "./tabs.js";
import { useTranscripts } from "./transcripts.js";

vi.mock("./project-scope.js", async (original) => ({
  ...(await original<typeof import("./project-scope.js")>()),
  useProjectScope: vi.fn(),
}));
vi.mock("./files.js", () => ({ useFiles: vi.fn(() => ({})) }));
vi.mock("./transcripts.js", async (original) => ({
  ...(await original<typeof import("./transcripts.js")>()),
  useTranscripts: vi.fn(() => ({ events: {}, errors: {}, pending: 0 })),
}));

const api = {} as ApplicationClient;
const snapshot = {
  database: "/db",
  directory: "/project",
  databaseEpoch: 1,
  projectId: "project",
  knownProjects: [
    {
      id: "project",
      instanceId: "project",
      unsaved: true,
      path: "/project",
      loaded: { workerIds: ["worker"] },
    },
  ],
  chat: { kind: "project", projectId: "project" },
  runs: [{ record: { id: "worker", status: "finished" } }],
  liveIds: [],
} as unknown as ShownSnapshot;
let scope: ProjectScope;
beforeEach(() => {
  vi.clearAllMocks();
  scope = new ProjectScope("/db", "/project", "instance");
  scope.set("workerSelection", { workspace: scope.workspace, id: "worker" });
  scope.panel(sessionPanelId("worker", undefined)).act({ type: "browse" });
  vi.mocked(useProjectScope).mockReturnValue({
    scope,
    retainedScopes: [scope],
    ...scope.snapshot(),
    setSelected: vi.fn(),
    setWorkerSelection: vi.fn(),
    setChatRequest: vi.fn(),
  } as unknown as ReturnType<typeof useProjectScope>);
});

function Probe({ active, pending, splash }: { active: PageId; pending: boolean; splash: boolean }) {
  useProjectWorkspace({
    api,
    state: { snapshot, events: {}, projectGeneration: 1 } as unknown as ShownState,
    tabs: { ...initialTabs, active },
    splash,
    navigationPending: pending,
    setTabs: vi.fn(),
    setError: vi.fn(),
    notify: vi.fn(),
    setBusy: vi.fn(),
    onWorkerSelection: vi.fn(),
  });
  return null;
}

it.each<[PageId, boolean, boolean, boolean, boolean]>([
  ["chat", false, false, true, true],
  ["chat", true, false, false, false],
  ["chat", false, true, false, false],
  ["search", false, false, false, false],
  ...(["home", "apps", "tables", "settings", "advanced", "experiments"] as const).map(
    (id): [PageId, boolean, boolean, boolean, boolean] => [id, false, false, false, false],
  ),
])(
  "gates retained workspace reads for %s, pending %s, splash %s",
  (active, pending, splash, transcriptsActive, filesActive) => {
    renderToStaticMarkup(<Probe active={active} pending={pending} splash={splash} />);
    expect(vi.mocked(useFiles).mock.lastCall?.[2]).toBe(filesActive);
    // The shown project's and Relay's transcripts; other projects' only for Events and Messages.
    expect(
      vi
        .mocked(useTranscripts)
        .mock.calls.slice(-3)
        .map((args) => args[2]),
    ).toEqual([transcriptsActive, transcriptsActive, false]);
    expect(vi.mocked(useFiles).mock.lastCall?.[4]).toBe(
      scope.panel(sessionPanelId("worker", undefined)).files,
    );
    expect(vi.mocked(useTranscripts).mock.calls.at(-3)?.[6]).toBe(scope.transcripts(api));
    expect(scope.snapshot().workerSelection?.id).toBe("worker");
    expect(scope.panel(sessionPanelId("worker", undefined)).snapshot().entries[0]?.kind).toBe(
      "explorer",
    );
  },
);

it("reads every other loaded project's transcripts on Events and Messages", () => {
  for (const active of ["events", "messages"] as const) {
    renderToStaticMarkup(<Probe active={active} pending={false} splash={false} />);
    expect(vi.mocked(useTranscripts).mock.lastCall?.[2]).toBe(true);
  }
});

function ReviewProbe({
  api,
  capture,
  archived = false,
  revisions = [{ id: "revision", fileCount: 1 }],
  onShowChat,
  onSidecarOpenChange,
  sidecar,
}: {
  api: ApplicationClient;
  archived?: boolean;
  revisions?: { id: string; fileCount?: number; incomplete?: boolean }[];
  /** The window's Sidecar choice, and the one chat Code60 opened it for. */
  sidecar?: { open: boolean; revealedFor: string | undefined };
  onShowChat?(key: string | undefined): void;
  onSidecarOpenChange?(open: boolean): void;
  capture(workspace: ReturnType<typeof useProjectWorkspace>): void;
}) {
  capture(
    useProjectWorkspace({
      api,
      state: {
        snapshot: {
          ...snapshot,
          chats: [
            { kind: "project", projectId: "project", archived, run: { id: "chat-a" } },
            { kind: "project", projectId: "project", run: { id: "chat-b" } },
          ],
          chat: { ...snapshot.chat, run: { id: "chat-b" } },
          reviews: [{ id: "review", chatId: "chat-a", title: "Task", revisions }],
        },
        events: {},
        projectGeneration: 1,
      } as unknown as unknown as ShownState,
      tabs: { ...initialTabs, active: "chat" },
      splash: false,
      navigationPending: false,
      setTabs: vi.fn(),
      setError: vi.fn(),
      notify: vi.fn(),
      setBusy: vi.fn(),
      onWorkerSelection: vi.fn(),
      ...(onShowChat ? { onShowChat } : {}),
      ...(onSidecarOpenChange ? { onSidecarOpenChange } : {}),
      ...(sidecar ? { sidecarOpen: sidecar.open, sidecarRevealedFor: sidecar.revealedFor } : {}),
    }),
  );
  return null;
}

it("opens the sidecar on tab actions, ignores moves, and closes the sidecar when the last tab closes", () => {
  const onSidecarOpenChange = vi.fn();
  const workerPanel = scope.panel(sessionPanelId("worker", undefined));
  let workspace: ReturnType<typeof useProjectWorkspace> | undefined;
  renderToStaticMarkup(
    <ReviewProbe
      api={api}
      onSidecarOpenChange={onSidecarOpenChange}
      capture={(value) => {
        workspace = value;
      }}
    />,
  );
  // Worker starts with 1 tab (`explorer` from beforeEach). Opening `file` adds a 2nd tab and opens sidecar.
  workspace?.fileAction({ type: "file", path: "src/index.ts" });
  expect(onSidecarOpenChange).toHaveBeenLastCalledWith(true);
  expect(workerPanel.projectFiles).toBe(true);
  onSidecarOpenChange.mockClear();

  // Moving tabs does not toggle sidecar visibility.
  workspace?.fileAction({ type: "move", id: 2, to: 0 });
  expect(onSidecarOpenChange).not.toHaveBeenCalled();

  // Closing 1 of 2 tabs leaves the sidecar open; closing the last tab closes the sidecar.
  workspace?.fileAction({ type: "close", id: 2 });
  expect(onSidecarOpenChange).not.toHaveBeenCalled();
  workspace?.fileAction({ type: "close", id: 1 });
  expect(onSidecarOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});

it("leaves the window's Sidecar alone for a tab opened where Code60 opened it for that chat alone", () => {
  const onSidecarOpenChange = vi.fn();
  let workspace: ReturnType<typeof useProjectWorkspace> | undefined;
  const draw = (revealedFor: string | undefined) =>
    renderToStaticMarkup(
      <ReviewProbe
        api={api}
        sidecar={{ open: false, revealedFor }}
        onSidecarOpenChange={onSidecarOpenChange}
        capture={(value) => {
          workspace = value;
        }}
      />,
    );
  // The chat on show (the selected worker's) is the one its Sidecar was opened for: a new tab
  // keeps that, and every other chat's Sidecar stays hidden (R5.5).
  draw("worker:worker");
  workspace?.fileAction({ type: "file", path: "src/index.ts" });
  expect(onSidecarOpenChange).not.toHaveBeenCalled();
  // Closing its last tabs is still the person's choice for the whole window.
  workspace?.fileAction({ type: "close", id: 2 });
  workspace?.fileAction({ type: "close", id: 1 });
  expect(onSidecarOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  onSidecarOpenChange.mockClear();
  // Where the Sidecar is hidden, a new tab opens it, as before.
  draw("owner:other");
  workspace?.fileAction({ type: "browse" });
  expect(onSidecarOpenChange).toHaveBeenCalledExactlyOnceWith(true);
});

it("opens a review in its owning chat without changing the selected worker's tabs", async () => {
  const api = { orchestrationChatAction: vi.fn(async () => {}) } as unknown as ApplicationClient;
  const onShowChat = vi.fn();
  const destination = scope.panel(sessionPanelId(undefined, "chat-a"));
  const worker = scope.panel(sessionPanelId("worker", undefined));
  const before = worker.snapshot();
  let workspace: ReturnType<typeof useProjectWorkspace> | undefined;
  renderToStaticMarkup(
    <ReviewProbe
      api={api}
      onShowChat={onShowChat}
      capture={(value) => {
        workspace = value;
      }}
    />,
  );
  workspace?.openReview("review");
  expect(destination.snapshot()).toMatchObject({
    active: 1,
    entries: [{ kind: "revision", reviewId: "review", revisionId: "revision" }],
  });
  expect(worker.snapshot()).toBe(before);
  expect(scope.panel(sessionPanelId(undefined, "chat-b")).snapshot().entries).toEqual([]);
  // The window shows the review's chat; the backend's selection stays put.
  expect(api.orchestrationChatAction).toHaveBeenCalledExactlyOnceWith({
    type: "open",
    projectId: "project",
    id: "chat-a",
  });
  await vi.waitFor(() => expect(onShowChat).toHaveBeenCalledExactlyOnceWith("project:chat-a"));
});

it("opens the newest shown revision by its shown number, or Changes when every one is empty", () => {
  const api = { orchestrationChatAction: vi.fn(async () => {}) } as unknown as ApplicationClient;
  const destination = scope.panel(sessionPanelId(undefined, "chat-a"));
  let workspace: ReturnType<typeof useProjectWorkspace> | undefined;
  const open = (revisions: { id: string; fileCount?: number; incomplete?: boolean }[]) => {
    renderToStaticMarkup(
      <ReviewProbe
        api={api}
        revisions={revisions}
        capture={(value) => {
          workspace = value;
        }}
      />,
    );
    workspace?.openReview("review");
    return destination.snapshot().entries.at(-1);
  };
  expect(
    open([
      { id: "empty", fileCount: 0 },
      { id: "first", fileCount: 2 },
      { id: "reverted", fileCount: 0 },
      { id: "hidden", fileCount: 0 },
    ]),
  ).toMatchObject({ kind: "revision", revisionId: "reverted", title: "Revision 2: Task" });
  expect(open([{ id: "status-only" }, { id: "again", fileCount: 0 }])).toMatchObject({
    kind: "changes",
  });
});

it("opens archived-owner evidence in the reachable selected panel without selecting or unarchiving its owner", () => {
  const api = { orchestrationChatAction: vi.fn(async () => {}) } as unknown as ApplicationClient;
  let workspace: ReturnType<typeof useProjectWorkspace> | undefined;
  renderToStaticMarkup(
    <ReviewProbe
      api={api}
      archived
      capture={(value) => {
        workspace = value;
      }}
    />,
  );
  workspace?.openReview("review");
  expect(scope.panel(sessionPanelId(undefined, "chat-b")).snapshot().entries).toMatchObject([
    { kind: "revision", reviewId: "review", revisionId: "revision" },
  ]);
  expect(scope.panel(sessionPanelId(undefined, "chat-a")).snapshot().entries).toEqual([]);
  expect(api.orchestrationChatAction).not.toHaveBeenCalled();
});

it("discards delayed Browse Files when a different worker is selected in the same project", async () => {
  let release!: (value: Snapshot) => void;
  const api = {
    snapshot: vi.fn(
      () =>
        new Promise<Snapshot>((resolve) => {
          release = resolve;
        }),
    ),
  } as unknown as ApplicationClient;
  let workspace: ReturnType<typeof useProjectWorkspace> | undefined;
  renderToStaticMarkup(
    <ReviewProbe
      api={api}
      capture={(value) => {
        workspace = value;
      }}
    />,
  );
  const panel = scope.panel(sessionPanelId("worker", undefined));
  const before = panel.snapshot();
  const browsing = workspace?.browseFiles();
  workspace?.selectWorker(undefined);
  release(snapshot);
  await browsing;
  expect(panel.snapshot()).toBe(before);
});

function WorkerProbe({
  api,
  chats,
  onShowChat,
  capture,
}: {
  api: ApplicationClient;
  chats: unknown[];
  onShowChat(key: string | undefined): void;
  capture(workspace: ReturnType<typeof useProjectWorkspace>): void;
}) {
  capture(
    useProjectWorkspace({
      api,
      state: {
        snapshot: {
          ...snapshot,
          knownProjects: [
            ...(snapshot.knownProjects ?? []),
            {
              id: "other",
              instanceId: "other",
              unsaved: true,
              path: "/other",
              openedAt: "",
              loaded: { active: false, chatIds: [], workerIds: ["far"] },
            },
          ],
          chats,
        },
        events: {},
        projectGeneration: 1,
      } as unknown as unknown as ShownState,
      tabs: { ...initialTabs, active: "chat" },
      splash: false,
      navigationPending: false,
      setTabs: vi.fn(),
      setError: vi.fn(),
      notify: vi.fn(),
      setBusy: vi.fn(),
      onWorkerSelection: vi.fn(),
      onShowChat,
    }),
  );
  return null;
}

it("opens another project's worker by showing the chat that started it, without selecting that project", async () => {
  const api = {
    orchestrationChatAction: vi.fn(async () => undefined),
    projectAction: vi.fn(async () => undefined),
  } as unknown as ApplicationClient;
  const onShowChat = vi.fn();
  let workspace: ReturnType<typeof useProjectWorkspace> | undefined;
  renderToStaticMarkup(
    <WorkerProbe
      api={api}
      chats={[
        { kind: "project", projectId: "other", run: { id: "first", pending: [] } },
        {
          kind: "project",
          projectId: "other",
          run: { id: "owner", pending: [] },
          workers: ["far"],
        },
      ]}
      onShowChat={onShowChat}
      capture={(value) => {
        workspace = value;
      }}
    />,
  );
  await expect(workspace?.selectWorker("far")).resolves.toBe(true);
  expect(api.orchestrationChatAction).toHaveBeenCalledWith({
    type: "open",
    projectId: "other",
    id: "owner",
  });
  expect(onShowChat).toHaveBeenCalledWith("other:owner");
  // Showing the project alone opens its first chat.
  await workspace?.showProject("other");
  expect(api.orchestrationChatAction).toHaveBeenLastCalledWith({
    type: "open",
    projectId: "other",
    id: "first",
  });
  expect(onShowChat).toHaveBeenLastCalledWith("other:first");
  expect(api.projectAction).not.toHaveBeenCalled();
});

it("shows a project with no chat to show beside Relay's chat, without selecting it", async () => {
  const api = {
    orchestrationChatAction: vi.fn(async () => undefined),
    projectAction: vi.fn(async () => undefined),
  } as unknown as ApplicationClient;
  const onShowChat = vi.fn();
  let workspace: ReturnType<typeof useProjectWorkspace> | undefined;
  renderToStaticMarkup(
    <WorkerProbe
      api={api}
      chats={[
        { kind: "project", projectId: "other", archived: true, run: { id: "old", pending: [] } },
      ]}
      onShowChat={onShowChat}
      capture={(value) => {
        workspace = value;
      }}
    />,
  );
  await expect(workspace?.selectWorker("far")).resolves.toBe(true);
  expect(api.projectAction).not.toHaveBeenCalled();
  expect(api.orchestrationChatAction).not.toHaveBeenCalled();
  expect(onShowChat).toHaveBeenCalledWith("project:other");
  // A project this window cannot reach is refused, and the window stays where it is.
  onShowChat.mockClear();
  await expect(workspace?.showProject("missing")).rejects.toThrow(
    "Open this project before using it",
  );
  expect(onShowChat).not.toHaveBeenCalled();
});

it("reads a kept chat's run state from its owner's run list", () => {
  const runs = [
    { record: { id: "w1" } },
    { record: { id: "w2" } },
    { record: { id: "r1" }, relay: { taskId: "r1" } },
  ] as unknown as ShownSnapshot["runs"];
  const shown = { ...snapshot, runs, liveIds: ["w1", "r1"] } as ShownSnapshot;
  const chat = (id: string, owner = "view") => ({ key: `${owner}:${id}`, id, owner });
  const owner = { project: "/project" };
  const read = (
    id: string,
    options: Partial<Parameters<typeof workerRunState>[1]> = {},
    chatOwner?: string,
  ) =>
    workerRunState(chat(id, chatOwner), {
      snapshot: shown,
      projectViews: { project: { runs, detail: { liveIds: ["w1", "r1"] } } } as never,
      owner,
      current: false,
      ...options,
    });
  // Another loaded project's view: live, ended, or gone from its run list.
  expect(read("w1")).toBe("live");
  expect(read("w2")).toBe("ended");
  expect(read("w3")).toBe("missing");
  // A Relay run is not the project's worker with the same id, and the reverse.
  expect(read("r1", {}, "relay")).toBe("live");
  expect(read("w1", {}, "relay")).toBe("missing");
  expect(read("r1")).toBe("missing");
  // Unloaded lists say nothing; a view without live ids never guesses that a run ended.
  expect(read("w2", { snapshot: undefined })).toBe("unknown");
  expect(read("w2", { projectViews: {} })).toBe("unknown");
  expect(read("w2", { owner: undefined })).toBe("unknown");
  expect(read("w2", { projectViews: { project: { runs } } as never })).toBe("live");
});
