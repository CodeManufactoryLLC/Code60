import type { OrchestrationChat, ProjectSearchOpened } from "../bridge/index.js";
import { errorMessage } from "./error-message.js";

/** The parts of the window's view that decide whether a search result can open yet. */
export interface SearchOpenView {
  databaseEpoch?: number | undefined;
  revision: number;
  projectInstanceId?: string | null | undefined;
  chat: Pick<OrchestrationChat, "run">;
}

export interface SearchOpenPorts {
  /** Shows a project's chat in this window: the one that is or started `runId`, if any. */
  showProject(projectId: string, runId?: string, current?: () => boolean): Promise<void>;
  /** Updates the result being opened; the module only ever clears its own. */
  setTarget(update: (current: ProjectSearchOpened | null) => ProjectSearchOpened | null): void;
  setError(text: string): void;
}

/**
 * Moves a search result toward opening, and says whether the window now shows what it needs.
 * A file or chat result first shows a chat of its own project, asked once per result; a worker
 * result opens the worker, which shows its own chat. Nothing moves in the backend.
 */
export function searchResultReady<View extends SearchOpenView>(
  target: ProjectSearchOpened,
  view: View | undefined,
  directory: string | null | undefined,
  asked: { current: ProjectSearchOpened | null },
  ports: SearchOpenPorts,
): view is View {
  const drop = () => ports.setTarget((current) => (current === target ? null : current));
  if (view?.databaseEpoch !== target.databaseEpoch) {
    drop();
    return false;
  }
  if (view.revision < target.revision) return false;
  const { source } = target;
  const showsChat =
    (source.kind === "file" && Boolean(source.path)) ||
    (Boolean(source.runId) && target.conversation);
  const shown =
    view.projectInstanceId === target.projectId &&
    directory === source.project.path &&
    (!target.conversation || view.chat.run?.id === source.runId);
  if (!showsChat || shown) return true;
  if (asked.current === target) return false;
  asked.current = target;
  ports
    .showProject(target.projectId, source.runId, () => asked.current === target)
    .catch((cause: unknown) => {
      drop();
      ports.setError(errorMessage(cause));
    });
  return false;
}
