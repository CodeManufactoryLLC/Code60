import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, KnownProject, Snapshot } from "../bridge/index.js";
import { useProjectConnection } from "./project-connection.js";
import type { ShownState } from "./shown-view.js";

type Options = {
  busy?: boolean;
  database?: string | null;
  orchestratorConfigured?: boolean;
  errorInPlace?: boolean;
  latest?: Partial<Snapshot>[];
};

/** Loaded as the runtime "p1"; not saved, so the runtime is its only ID. */
const API: KnownProject = {
  id: "p1",
  instanceId: "p1",
  unsaved: true,
  path: "/work/api",
  openedAt: "2026-12-01T00:00:00.000Z",
  loaded: { active: false, chatIds: [], workerIds: [] },
};

function Probe({
  input,
  capture,
}: {
  input: Parameters<typeof useProjectConnection>[0];
  capture(actions: ReturnType<typeof useProjectConnection>): void;
}) {
  capture(useProjectConnection(input));
  return null;
}

/** Renders the hook once and returns its actions with the fakes behind them. */
function connection({
  busy = false,
  database = "/db",
  orchestratorConfigured = true,
  errorInPlace = false,
  latest = [{ database: "/db", knownProjects: [API], chats: [] }],
}: Options = {}) {
  const snapshots = [...latest];
  const api = {
    connectDatabase: vi.fn(async () => true),
    chooseFolder: vi.fn(async (): Promise<string | null> => "p1"),
    openProject: vi.fn(async (_path: string) => "p1"),
    removeProject: vi.fn(async () => true),
    clearProjects: vi.fn(async () => true),
    orchestrationChatAction: vi.fn(async () => {}),
    snapshot: vi.fn(async () => ({ revision: 1, ...(snapshots.shift() ?? latest.at(-1)) })),
  };
  const state = {
    snapshot: { database, revision: 1 } as Snapshot,
    databaseGeneration: 0,
    projectGeneration: 0,
  } as unknown as ShownState;
  const notify = vi.fn();
  const accept = vi.fn();
  const setError = vi.fn();
  const enterApp = vi.fn();
  const showChat = vi.fn();
  const settled: Promise<unknown>[] = [];
  const attempt = vi.fn((operation: () => Promise<unknown>, current?: () => boolean) => {
    const run = (async () => {
      if (current && !current()) return false;
      try {
        await operation();
        return true;
      } catch {
        return false;
      }
    })();
    settled.push(run);
    return run;
  });
  let actions!: ReturnType<typeof useProjectConnection>;
  renderToStaticMarkup(
    <Probe
      input={{
        api: api as unknown as ApplicationClient,
        state,
        busy,
        attempt,
        notify,
        accept,
        setError,
        orchestratorConfigured,
        errorInPlace,
        enterApp,
        showChat,
      }}
      capture={(value) => {
        actions = value;
      }}
    />,
  );
  const done = () => Promise.all(settled);
  return { actions, api, notify, accept, enterApp, setError, attempt, done, showChat };
}

describe("useProjectConnection", () => {
  it("asks the user to wait instead of silently ignoring a click while busy", async () => {
    const { actions, api, notify, attempt } = connection({ busy: true });
    actions.connectDatabase("open");
    actions.openProjectFolder();
    actions.openRecentProject("/work/api");
    actions.removeRecentProject("/work/api");
    actions.clearRecentProjects();
    expect(notify).toHaveBeenCalledTimes(3);
    expect(notify).toHaveBeenCalledWith("Busy.", "warning");
    expect(attempt).not.toHaveBeenCalled();
    expect(api.chooseFolder).not.toHaveBeenCalled();
  });

  it("opens or creates a database directly and reports failures as toasts", async () => {
    const ok = connection();
    ok.actions.connectDatabase("create");
    await ok.done();
    expect(ok.api.connectDatabase).toHaveBeenCalledWith("create");
    expect(ok.setError).toHaveBeenCalledWith("");

    const failing = connection();
    failing.api.connectDatabase.mockRejectedValueOnce(new Error("Locked."));
    failing.actions.connectDatabase("open");
    await failing.done();
    expect(failing.notify).toHaveBeenCalledWith("Locked.", "error");
    failing.api.connectDatabase.mockRejectedValueOnce("plain.");
    failing.actions.connectDatabase("open");
    await failing.done();
    expect(failing.notify).toHaveBeenCalledWith("plain.", "error");
  });

  it("needs a database before opening projects or forgetting projects", () => {
    const { actions, attempt } = connection({ database: null });
    actions.openProjectFolder();
    actions.openRecentProject("/work/api");
    actions.removeRecentProject("/work/api");
    actions.clearRecentProjects();
    expect(attempt).not.toHaveBeenCalled();
  });

  it("opens the chosen folder, starts its first chat and says so", async () => {
    const { actions, api, accept, enterApp, notify, done, showChat } = connection({
      latest: [
        { database: "/db", knownProjects: [API], chats: [] },
        { database: "/db", knownProjects: [API], chats: [], revision: 3 },
      ],
    });
    api.orchestrationChatAction.mockResolvedValueOnce({
      type: "chat-opened",
      projectId: "p1",
      id: "first",
    } as never);
    actions.openProjectFolder();
    await done();
    expect(api.chooseFolder).toHaveBeenCalled();
    expect(enterApp).toHaveBeenCalled();
    expect(api.orchestrationChatAction).toHaveBeenCalledWith({ type: "new", projectId: "p1" });
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ revision: 3 }));
    // The window shows the chat it just made.
    expect(showChat).toHaveBeenCalledExactlyOnceWith("p1:first");
    expect(notify).toHaveBeenCalledWith("Opened api.");
  });

  it("keeps an opened project when its first chat cannot start, and reuses existing chats", async () => {
    const failing = connection();
    failing.api.orchestrationChatAction.mockRejectedValueOnce(new Error("no provider"));
    failing.actions.openProjectFolder();
    await failing.done();
    expect(failing.accept).toHaveBeenCalledWith(expect.objectContaining({ knownProjects: [API] }));
    expect(failing.notify).toHaveBeenCalledWith(
      "Opened api, but could not start its first chat. Use New Session on the project home.",
      "error",
    );
    expect(failing.notify).not.toHaveBeenCalledWith("Opened api.");

    const existing = connection({
      latest: [
        {
          database: "/db",
          knownProjects: [API],
          chats: [
            {
              kind: "project",
              projectId: "p1",
              archived: false,
              run: { id: "first" },
              selectedAt: 1,
            },
            {
              kind: "project",
              projectId: "p1",
              archived: false,
              run: { id: "last" },
              selectedAt: 2,
            },
          ] as unknown as Snapshot["chats"],
        },
      ],
    });
    existing.actions.openProjectFolder();
    await existing.done();
    expect(existing.api.orchestrationChatAction).not.toHaveBeenCalled();
    expect(existing.accept).toHaveBeenCalled();
    // A project with chats shows the chat it was left on, not the chat shown before.
    expect(existing.showChat).toHaveBeenCalledExactlyOnceWith("p1:last");

    const unconfigured = connection({ orchestratorConfigured: false });
    unconfigured.actions.openProjectFolder();
    await unconfigured.done();
    expect(unconfigured.api.orchestrationChatAction).not.toHaveBeenCalled();
    // A project with no chat is shown beside Relay's chat.
    expect(unconfigured.showChat).toHaveBeenCalledExactlyOnceWith("project:p1");
  });

  it("does nothing more when the chooser is cancelled or the app moved on", async () => {
    const cancelled = connection();
    cancelled.api.chooseFolder.mockResolvedValueOnce(null);
    cancelled.actions.openProjectFolder();
    await cancelled.done();
    expect(cancelled.api.snapshot).not.toHaveBeenCalled();

    // Closed again before the read: the window takes the update and shows nothing new.
    const closed = connection({ latest: [{ database: "/db", knownProjects: [], chats: [] }] });
    closed.actions.openProjectFolder();
    await closed.done();
    expect(closed.accept).toHaveBeenCalledWith(expect.objectContaining({ knownProjects: [] }));
    expect(closed.enterApp).not.toHaveBeenCalled();

    const otherDatabase = connection({
      latest: [{ database: "/other", knownProjects: [API], chats: [] }],
    });
    otherDatabase.actions.openProjectFolder();
    await otherDatabase.done();
    expect(otherDatabase.accept).not.toHaveBeenCalled();
  });

  it("opens a recent project by path", async () => {
    const { actions, api, notify, done } = connection();
    actions.openRecentProject("/work/api");
    await done();
    expect(api.openProject).toHaveBeenCalledWith("/work/api");
    expect(notify).toHaveBeenCalledWith("Opened api.");

    // A project the read does not list is not announced as opened.
    const mismatch = connection();
    mismatch.api.openProject.mockResolvedValueOnce("p2");
    mismatch.actions.openRecentProject("/work/web");
    await mismatch.done();
    expect(mismatch.enterApp).not.toHaveBeenCalled();
    expect(mismatch.notify).not.toHaveBeenCalled();

    // With no agent set up the project still opens, without a first chat.
    const unconfigured = connection({ orchestratorConfigured: false });
    unconfigured.actions.openRecentProject("/work/api");
    await unconfigured.done();
    expect(unconfigured.api.orchestrationChatAction).not.toHaveBeenCalled();
    expect(unconfigured.showChat).toHaveBeenCalledExactlyOnceWith("project:p1");
  });

  it("says when a project is open, and not when opening it failed or was cancelled", async () => {
    const onOpened = vi.fn();
    const failing = connection();
    failing.api.openProject.mockRejectedValueOnce(new Error("Folder is missing."));
    failing.actions.openRecentProject("/work/api", onOpened);
    failing.api.chooseFolder.mockResolvedValueOnce(null);
    failing.actions.openProjectFolder(onOpened);
    await failing.done();
    expect(onOpened).not.toHaveBeenCalled();
    expect(failing.notify).toHaveBeenCalledWith("Folder is missing.", "error");

    // The Project Selector shows the failure, so no toast repeats it behind the dialog.
    const inPlace = connection({ errorInPlace: true });
    inPlace.api.openProject.mockRejectedValueOnce(new Error("Folder is missing."));
    inPlace.actions.openRecentProject("/work/api", onOpened);
    await inPlace.done();
    expect(inPlace.notify).not.toHaveBeenCalled();

    const { actions, done } = connection();
    actions.openRecentProject("/work/api", onOpened);
    actions.openProjectFolder(onOpened);
    await done();
    expect(onOpened).toHaveBeenCalledTimes(2);
  });

  it("adds or loads a project without leaving the page", async () => {
    // The folder chooser returns the runtime's ID; a field keeps the stored one.
    const saved: KnownProject = {
      id: "stored",
      instanceId: "p1",
      path: "/work/api",
      openedAt: "2026-12-01T00:00:00.000Z",
      loaded: { active: false, chatIds: [], workerIds: [] },
    };
    const page = connection({ latest: [{ database: "/db", knownProjects: [saved], chats: [] }] });
    const onAdded = vi.fn();
    page.actions.addProject(onAdded);
    await page.done();
    expect(onAdded).toHaveBeenCalledExactlyOnceWith("stored");
    page.actions.loadProject("/work/api");
    await page.done();
    expect(page.api.openProject).toHaveBeenCalledWith("/work/api");
    expect(page.accept).toHaveBeenCalledTimes(2);
    expect(page.showChat).not.toHaveBeenCalled();
    expect(page.enterApp).not.toHaveBeenCalled();
    expect(page.api.orchestrationChatAction).not.toHaveBeenCalled();

    const cancelled = connection();
    cancelled.api.chooseFolder.mockResolvedValueOnce(null);
    cancelled.actions.addProject(onAdded);
    await cancelled.done();
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(cancelled.accept).not.toHaveBeenCalled();
  });

  it("forgets one project and all projects with a toast", async () => {
    const { actions, api, notify, done } = connection();
    actions.removeRecentProject("/work/api");
    actions.clearRecentProjects();
    await done();
    expect(api.removeProject).toHaveBeenCalledWith("/work/api");
    expect(notify).toHaveBeenCalledWith("Forgot api.");
    expect(notify).toHaveBeenCalledWith("Forgot all projects.");

    const declined = connection();
    declined.api.removeProject.mockResolvedValueOnce(false);
    declined.api.clearProjects.mockResolvedValueOnce(false);
    declined.actions.removeRecentProject("/work/api");
    declined.actions.clearRecentProjects();
    await declined.done();
    expect(declined.notify).not.toHaveBeenCalled();
  });
});
