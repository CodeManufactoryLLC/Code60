import { useLayoutEffect, useMemo, useRef } from "react";
import type { DatabaseMode } from "../bridge/index.js";
import { loadedProjects, storedProjects } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { openedChat, projectShownKey } from "./chats.js";
import { errorMessage } from "./error-message.js";
import { pathLabel } from "./path-label.js";
import { ScopeLifetime } from "./scope-lifetime.js";
import type { ShownChat } from "./shown-view.js";

type ConnectionProps = Pick<
  AppPagesProps,
  "api" | "state" | "busy" | "attempt" | "notify" | "accept" | "setError" | "orchestratorConfigured"
> & {
  /** The Project Selector is open and shows a failure itself. */
  errorInPlace: boolean;
  enterApp(): void;
  /** Shows a chat in this window; undefined follows the chat the backend reports. */
  showChat?(shown: ShownChat): void;
};

/**
 * Database and project actions, for the Project Selector, Commands and pages. Commands and pages
 * have no dialog to show errors, so their failures are also reported as toasts.
 */
export function useProjectConnection({
  api,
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
}: ConnectionProps) {
  const snapshot = state?.snapshot;
  const database = snapshot?.database ?? null;
  const lifetime = useMemo(() => new ScopeLifetime("connection"), []);
  const observed = useRef(state);
  observed.current = state;
  useLayoutEffect(() => {
    lifetime.activate();
    return () => lifetime.dispose();
  }, [lifetime]);

  const reported = (operation: () => Promise<unknown>) => async () => {
    try {
      return await operation();
    } catch (cause) {
      if (!errorInPlace) notify(errorMessage(cause), "error");
      throw cause;
    }
  };

  const databaseCurrent = () => {
    const mounted = lifetime.capture();
    const generation = state?.databaseGeneration;
    return () => mounted() && observed.current?.databaseGeneration === generation;
  };

  const waitForBusy = () => {
    notify("Busy.", "warning");
  };

  const connectDatabase = (mode: DatabaseMode) => {
    if (busy) return waitForBusy();
    setError("");
    const mounted = lifetime.capture();
    const generation = state?.databaseGeneration ?? 0;
    const current = () =>
      mounted() && (observed.current?.databaseGeneration ?? 0) <= generation + 1;
    void attempt(
      reported(() => api.connectDatabase(mode)),
      current,
    );
  };

  /** Shows the project an open just made, by the ID the open resolved to. */
  const projectOpened = async (
    current: () => boolean,
    projectId: string | null,
    onOpened?: () => void,
  ) => {
    if (!projectId) return;
    const latest = await api.snapshot();
    if (!current() || latest.database !== database) return;
    const live = observed.current?.snapshot;
    if (live && live.revision > latest.revision && live.database !== latest.database) return;
    const opened = loadedProjects(latest)?.find((project) => project.id === projectId);
    if (!opened) {
      // Closed again before this read.
      accept(latest);
      return;
    }
    enterApp();
    onOpened?.();
    const hasProjectChat = latest.chats.some(
      (chat) => chat.kind === "project" && chat.projectId === projectId && !chat.archived,
    );
    if (!hasProjectChat && orchestratorConfigured) {
      try {
        const created = openedChat(await api.orchestrationChatAction({ type: "new", projectId }));
        if (current()) {
          accept(await api.snapshot());
          showChat?.(created);
        }
      } catch {
        // Keep the opened project active even if creating its first chat fails, and say so.
        if (current()) accept(latest);
        notify(
          `Opened ${pathLabel(opened.path)}, but could not start its first chat. Use New Session on the project home.`,
          "error",
        );
        return;
      }
    } else {
      accept(latest);
      // The opened project's chat opened most recently, else the project itself.
      showChat?.(projectShownKey(latest.chats, projectId));
    }
    notify(`Opened ${pathLabel(opened.path)}.`);
  };

  const projectCurrent = (target?: string) => {
    const current = lifetime.capture();
    const projectGeneration = state?.projectGeneration ?? 0;
    const databaseGeneration = state?.databaseGeneration ?? 0;
    return () => {
      const live = observed.current;
      if (!current() || !live || live.databaseGeneration !== databaseGeneration) return false;
      // One replacement may be this operation's own result, never a later A → B → A.
      return (
        live.projectGeneration === projectGeneration ||
        (live.projectGeneration === projectGeneration + 1 &&
          (!target || live.snapshot.directory === target))
      );
    };
  };

  /**
   * Opens the host folder tree and opens the chosen folder as a project. `onOpened` runs once
   * the project is open, never when the chooser is cancelled.
   */
  const openProjectFolder = (onOpened?: () => void) => {
    if (busy) return waitForBusy();
    if (!database) return;
    setError("");
    const current = projectCurrent();
    void attempt(
      reported(async () => {
        const projectId = await api.chooseFolder();
        if (current()) await projectOpened(current, projectId, onOpened);
      }),
      current,
    );
  };

  /** Opens a stored project and shows it in Chats. */
  const openRecentProject = (path: string, onOpened?: () => void) => {
    if (busy) return waitForBusy();
    if (!database) return;
    setError("");
    const current = projectCurrent(path);
    void attempt(
      reported(async () => {
        const projectId = await api.openProject(path);
        if (current()) await projectOpened(current, projectId, onOpened);
      }),
      current,
    );
  };

  /**
   * Opens the host folder tree and adds the chosen folder as a project, staying on the page
   * shown. `onAdded` takes its stored ID.
   */
  const addProject = (onAdded: (id: string) => void) => {
    if (busy) return waitForBusy();
    if (!database) return;
    const current = databaseCurrent();
    void attempt(
      reported(async () => {
        const projectId = await api.chooseFolder();
        if (!projectId || !current()) return;
        const latest = await api.snapshot();
        if (!current() || latest.database !== database) return;
        accept(latest);
        const added = storedProjects(latest).find((entry) => entry.instanceId === projectId);
        if (!added) throw new Error("Could not save the project.");
        onAdded(added.id);
      }),
      current,
    );
  };

  /** Opens a stored project, staying on the page shown. */
  const loadProject = (path: string) => {
    if (busy) return waitForBusy();
    if (!database) return;
    const current = databaseCurrent();
    void attempt(
      reported(async () => {
        await api.openProject(path);
        const latest = await api.snapshot();
        if (current() && latest.database === database) accept(latest);
      }),
      current,
    );
  };

  const removeRecentProject = (path: string) => {
    if (busy || !database) return;
    void attempt(
      reported(async () => {
        if (await api.removeProject(path)) notify(`Forgot ${pathLabel(path)}.`);
      }),
      databaseCurrent(),
    );
  };

  const clearRecentProjects = () => {
    if (busy || !database) return;
    void attempt(
      reported(async () => {
        if (await api.clearProjects()) notify("Forgot all projects.");
      }),
      databaseCurrent(),
    );
  };

  return {
    connectDatabase,
    openProjectFolder,
    openRecentProject,
    addProject,
    loadProject,
    removeRecentProject,
    clearRecentProjects,
  };
}
