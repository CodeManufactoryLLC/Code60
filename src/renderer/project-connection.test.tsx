import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import { useProjectConnection } from "./project-connection.js";
import type { DesktopState } from "./snapshot-state.js";

type Options = {
  busy?: boolean;
  database?: string | null;
  orchestratorConfigured?: boolean;
  latest?: Partial<Snapshot>[];
  liveRevision?: number;
  liveDirectory?: string;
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
  latest = [{ database: "/db", directory: "/work/api", projectInstanceId: "p1", chats: [] }],
  liveRevision = 1,
  liveDirectory = "/work/old",
}: Options = {}) {
  const snapshots = [...latest];
  const api = {
    connectDatabase: vi.fn(async () => true),
    chooseFolder: vi.fn(async () => true),
    openProject: vi.fn(async () => {}),
    removeProject: vi.fn(async () => {}),
    clearProjects: vi.fn(async () => true),
    orchestrationChatAction: vi.fn(async () => {}),
    snapshot: vi.fn(async () => ({ revision: 1, ...(snapshots.shift() ?? latest.at(-1)) })),
  };
  const state = {
    snapshot: { database, directory: liveDirectory, revision: liveRevision } as Snapshot,
    databaseGeneration: 0,
    projectGeneration: 0,
  } as unknown as DesktopState;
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
    expect(notify).toHaveBeenCalledWith("Wait for the current action to finish.", "warning");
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

  it("needs a database before opening projects or changing recent projects", () => {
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
        { database: "/db", directory: "/work/api", projectInstanceId: "p1", chats: [] },
        {
          database: "/db",
          directory: "/work/api",
          projectInstanceId: "p1",
          chats: [],
          revision: 3,
        },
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
    expect(failing.accept).toHaveBeenCalledWith(
      expect.objectContaining({ directory: "/work/api" }),
    );
    expect(failing.notify).toHaveBeenCalledWith(
      "Opened api, but could not start its first chat. Use New Session on the project home.",
      "error",
    );
    expect(failing.notify).not.toHaveBeenCalledWith("Opened api.");

    const existing = connection({
      latest: [
        {
          database: "/db",
          directory: "/work/api",
          projectInstanceId: "p1",
          chat: { kind: "project", projectId: "p1", run: { id: "last" } } as never,
          chats: [
            { kind: "project", projectId: "p1", archived: false, run: { id: "first" } },
            { kind: "project", projectId: "p1", archived: false, run: { id: "last" } },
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
    cancelled.api.chooseFolder.mockResolvedValueOnce(false);
    cancelled.actions.openProjectFolder();
    await cancelled.done();
    expect(cancelled.api.snapshot).not.toHaveBeenCalled();

    const noFolder = connection({ latest: [{ database: "/db", directory: null }] });
    noFolder.actions.openProjectFolder();
    await noFolder.done();
    expect(noFolder.accept).toHaveBeenCalledWith(expect.objectContaining({ directory: null }));
    expect(noFolder.enterApp).not.toHaveBeenCalled();

    const otherDatabase = connection({ latest: [{ database: "/other", directory: "/work/api" }] });
    otherDatabase.actions.openProjectFolder();
    await otherDatabase.done();
    expect(otherDatabase.accept).not.toHaveBeenCalled();

    const newer = connection({ liveRevision: 9, liveDirectory: "/work/elsewhere" });
    newer.actions.openProjectFolder();
    await newer.done();
    expect(newer.accept).not.toHaveBeenCalled();
  });

  it("opens a recent project by path", async () => {
    const { actions, api, notify, done } = connection();
    actions.openRecentProject("/work/api");
    await done();
    expect(api.openProject).toHaveBeenCalledWith("/work/api");
    expect(notify).toHaveBeenCalledWith("Opened api.");

    const mismatch = connection();
    mismatch.actions.openRecentProject("/work/web");
    await mismatch.done();
    expect(mismatch.accept).not.toHaveBeenCalled();

    const unconfigured = connection({ orchestratorConfigured: false });
    unconfigured.actions.openRecentProject("/work/api");
    expect(unconfigured.attempt).not.toHaveBeenCalled();
  });

  it("removes and clears recent projects with a toast", async () => {
    const { actions, api, notify, done } = connection();
    actions.removeRecentProject("/work/api");
    actions.clearRecentProjects();
    await done();
    expect(api.removeProject).toHaveBeenCalledWith("/work/api");
    expect(notify).toHaveBeenCalledWith("Removed api from recent projects.");
    expect(notify).toHaveBeenCalledWith("Cleared recent projects.");

    const declined = connection();
    declined.api.clearProjects.mockResolvedValueOnce(false);
    declined.actions.clearRecentProjects();
    await declined.done();
    expect(declined.notify).not.toHaveBeenCalled();
  });
});
