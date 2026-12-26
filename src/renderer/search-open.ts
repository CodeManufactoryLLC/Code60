import type { OrchestrationChat, ProjectSearchOpened } from "../bridge/index.js";
import type { TabIntent } from "./chat-tabs.js";
import { errorMessage } from "./error-message.js";

/** The parts of the window's view that decide whether a search result can open yet. */
export interface SearchOpenView {
  databaseEpoch?: number | undefined;
  revision: number;
  projectId?: string | null | undefined;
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
    view.projectId === target.projectId &&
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

/** `useMainTabs`'s `intend`: no `how` drops a choice that is waiting. */
type Intend = (how: TabIntent | undefined, id: string) => void;

/**
 * Says which tab a result's chat takes, when the result asked for one (`useMainTabs`): `id` names
 * that chat when it is known, and "" lets whichever chat shows next take it.
 */
export function intendNext(how: TabIntent | undefined, intend: Intend, id = "") {
  if (how) intend(how, id);
}

/**
 * The chat a run's result opens, when that chat is the one on show (`shown` by its history id,
 * with `shownRun` its run): it is named, so it is kept at once and the choice never waits for
 * another chat. Otherwise "", as the run's chat is not known until it shows.
 */
export function runChat(runId: string, shown: string | undefined, shownRun: string | undefined) {
  return shown !== undefined && (runId === shown || runId === shownRun) ? shown : "";
}

/**
 * The ports' `showProject`, saying first which tab the result asked for, so the project's chat
 * it shows takes that tab.
 */
export function intendingShow(
  showProject: SearchOpenPorts["showProject"],
  how: TabIntent | undefined,
  intend: Intend,
): SearchOpenPorts["showProject"] {
  return (...args) => {
    intendNext(how, intend);
    // A project that cannot be shown shows no chat: its choice lapses rather than wait for one.
    return showProject(...args).catch((cause: unknown) => {
      if (how) intend(undefined, "");
      throw cause;
    });
  };
}

/**
 * A file opens in its project's chat, which is on show: either it already was, so the chat on
 * show (`shown`) takes the tab asked for, or it was shown for the file (`asked`), and that show
 * took it already. A double-click that came after the chat showed still keeps its tab.
 */
export function intendFile(
  how: TabIntent | undefined,
  asked: boolean,
  shown: string | undefined,
  intend: Intend,
) {
  if (how && (how === "keep" || !asked)) intend(how, shown ?? "");
}
