import type {
  ApplicationClient,
  GithubConnectionState,
  GithubOverview,
  GithubOverviewRequest,
  GithubProblem,
  GithubRepositories,
  GithubRepository,
  GithubRepositoryTarget,
  GithubWrite,
  GithubWriteResult,
} from "../bridge/index.js";
import { errorMessage } from "./error-message.js";

export interface GithubView {
  /** Nothing yet, a failed status request, or the backend's answer. */
  connection: "loading" | "failed" | GithubConnectionState;
  /** The known projects' repositories; null before the first listing or when it failed. */
  repositories: GithubRepositories | null;
  /** The repository on show, as a lower-cased `owner/name` key; null when there is none. */
  selected: string | null;
  overview: GithubOverview | null;
  /** A repository read is in progress. */
  refreshing: boolean;
  /** A connect or disconnect is in progress. */
  pending: boolean;
  /** Why the last repository read failed. */
  error: string;
  /** Why the projects could not be listed. */
  listError: string;
  /** Why the last connect or disconnect failed. */
  changeError: string;
  /** A change on GitHub is in progress. */
  writing: boolean;
  /** What the last change on GitHub did; null once dismissed. */
  writeNotice: GithubWriteNotice | null;
}
export interface GithubWriteNotice {
  kind: "success" | "warning" | "error";
  text: string;
  /** GitHub refused because the Code60 GitHub App is not installed: the page links to install it. */
  install?: true;
  /** GitHub's own words for a refused change, redacted by the backend. */
  detail?: string;
}
/** How often the page reads the shown repository again while it is showing. */
export const githubPollIntervalMs = 60_000;
/** How often the page reads the connection while a sign-in waits for the user on GitHub. */
export const githubSignInPollMs = 5_000;

export const initialGithubView: GithubView = {
  connection: "loading",
  repositories: null,
  selected: null,
  overview: null,
  refreshing: false,
  pending: false,
  error: "",
  listError: "",
  changeError: "",
  writing: false,
  writeNotice: null,
};

export const githubProblemText: Record<GithubProblem, string> = {
  unauthorized: "GitHub no longer accepts this sign-in",
  forbidden: "This sign-in does not have permission",
  "not-found": "Repository not found, or this sign-in cannot read it",
  "rate-limited": "GitHub rate limit reached",
  network: "Could not reach GitHub",
  "invalid-response": "GitHub sent an unexpected response",
  conflict: "GitHub refused this change in the item's current state",
  "app-not-installed": "The Code60 GitHub App is not installed on this repository",
};

/** How long before the sign-in ends the page starts warning about it. */
const githubExpiryWarningMs = 7 * 24 * 60 * 60 * 1000;

/** True when the working sign-in ends within `githubExpiryWarningMs` of `now`. */
export function githubTokenExpiring(connection: GithubView["connection"], now: number): boolean {
  const expiresAt = typeof connection === "object" ? connection.token?.expiresAt : null;
  if (!expiresAt) return false;
  const time = Date.parse(expiresAt);
  return !Number.isNaN(time) && time - now <= githubExpiryWarningMs;
}

/** True when the backend holds a sign-in, so it can be removed or rechecked. */
export const githubHasToken = (connection: GithubView["connection"]): boolean =>
  typeof connection === "object" &&
  (connection.status === "connected" ||
    connection.status === "temporary" ||
    connection.status === "container");

/** True when the held sign-in works, so repository data can be read. */
export const githubCanRead = (connection: GithubView["connection"]): boolean =>
  typeof connection === "object" && githubHasToken(connection) && connection.problem === null;

/** True when the keychain cannot store the sign-in, so Sign In is the consent to keep it in RAM. */
export const githubNeedsMemory = (connection: GithubView["connection"]): boolean =>
  typeof connection === "object" &&
  (connection.status === "locked" ||
    connection.status === "unavailable" ||
    connection.status === "temporary" ||
    connection.status === "container");

/**
 * True when the keychain cannot store the sign-in and the backend runs in a Code60 container, so
 * Sign In is the consent to keep it in the container's private storage. Sign In Until
 * Restart keeps it in RAM instead.
 */
export const githubKeepsInContainer = (connection: GithubView["connection"]): boolean =>
  typeof connection === "object" &&
  connection.containerStorage === true &&
  (connection.status === "locked" ||
    connection.status === "unavailable" ||
    connection.status === "container");

/** A dialog's change refused because the page shows another repository than it opened for. */
export const githubDialogMovedText =
  "The page now shows another repository. Close this and try again.";

/** GitHub owner and repository names are case-insensitive. */
export const githubRepositoryKey = (repository: GithubRepository): string =>
  `${repository.owner}/${repository.name}`.toLowerCase();

/**
 * The lists on show belong to another repository than the one now selected, so they take no
 * changes. A selection that moved to none counts while a read is under way; with no listing
 * (an older backend) the selection is always none and the lists stay usable once read.
 */
export const githubListsStale = (
  view: Pick<GithubView, "selected" | "refreshing">,
  shown: GithubRepository,
): boolean =>
  githubRepositoryKey(shown) !== view.selected && (view.selected !== null || view.refreshing);

/**
 * A repository's name for the switcher. Its projects are named only when that adds
 * something: several share the repository, or the folder is not called what the repository is.
 */
export function githubRepositoryLabel(target: GithubRepositoryTarget): string {
  const name = `${target.repository.owner}/${target.repository.name}`;
  const labels = target.projects.map((project) => project.label);
  if (
    labels.length === 0 ||
    (labels.length === 1 && labels[0]?.toLowerCase() === target.repository.name.toLowerCase())
  )
    return name;
  const more = labels.length > 3 ? ` and ${labels.length - 3} more` : "";
  return `${name} (${labels.slice(0, 3).join(", ")}${more})`;
}

/** The pick made on the page, else the first repository. No project is assumed. */
export function resolveGithubRepository(
  list: GithubRepositories,
  chosen: string | null,
): GithubRepositoryTarget | null {
  const targets = list.repositories;
  return (
    (chosen
      ? targets.find((target) => githubRepositoryKey(target.repository) === chosen)
      : undefined) ??
    targets[0] ??
    null
  );
}

const item = (write: GithubWrite) =>
  `${"target" in write && write.target === "issue" ? "issue" : "pull request"} #${write.number}`;
const verb: Record<GithubWrite["action"], string> = {
  comment: "comment on",
  merge: "merge",
  "set-state": "change",
  "rerun-failed": "rerun the failed checks of",
};

/** What the page says after a change on GitHub, from the backend's result. */
export function githubWriteNotice(
  write: GithubWrite,
  result: GithubWriteResult,
): GithubWriteNotice {
  const name = item(write);
  if (result.done) {
    const text =
      write.action === "comment"
        ? `Commented on ${name}`
        : write.action === "merge"
          ? `Merged ${name}`
          : write.action === "set-state"
            ? `${write.state === "closed" ? "Closed" : "Reopened"} ${name}`
            : result.rerun
              ? `Started ${result.rerun} failed ${result.rerun === 1 ? "workflow run" : "workflow runs"} of ${name} again`
              : `No failed GitHub Actions runs to start again for ${name}`;
    return { kind: "success", text };
  }
  if (result.uncertain)
    return {
      kind: "warning",
      text: `No answer came back from GitHub, so the change to ${name} may or may not have happened.`,
    };
  const reason = result.problem ? githubProblemText[result.problem] : "GitHub refused the change";
  return {
    kind: "error",
    text: `Could not ${verb[write.action]} ${name}: ${reason}`,
    ...(result.problem === "app-not-installed" ? { install: true as const } : {}),
    ...(result.detail ? { detail: `GitHub said: ${result.detail}` } : {}),
  };
}

type Api = Pick<
  ApplicationClient,
  "github" | "githubOverview" | "githubRepositories" | "githubWrite"
>;

/** The GitHub page's behavior without React, so every path can be tested without a browser. */
export function createGithubModel(api: Api, publish: (view: GithubView) => void) {
  let view = initialGithubView;
  let live = true;
  /** Bumped whenever a newer read supersedes the ones in flight; stale replies are dropped. */
  let sequence = 0;
  /** The repository picked on the page. It lasts while one of its projects stays known. */
  let chosen: string | null = null;
  let loaded = false;
  const set = (next: Partial<GithubView>) => {
    view = { ...view, ...next };
    if (live) publish(view);
  };
  const message = errorMessage;

  /** The identity the backend reads one repository by: a known project, never a path or name. */
  const identity = (
    list: GithubRepositories,
    target: GithubRepositoryTarget,
  ): GithubOverviewRequest | undefined => {
    const project = target.projects[0];
    return project
      ? { projectId: project.projectId, databaseEpoch: list.databaseEpoch }
      : undefined;
  };

  const status = async (token: number): Promise<boolean> => {
    if (!api.github) {
      set({ connection: "failed" });
      return false;
    }
    try {
      const connection = await api.github({ action: "status" });
      if (token !== sequence) return false;
      set({ connection, ...(githubCanRead(connection) ? {} : { overview: null }) });
      return githubCanRead(connection);
    } catch {
      if (token === sequence) set({ connection: "failed" });
      return false;
    }
  };

  /** List the known projects' repositories (local, no GitHub request) and settle the selection. */
  const list = async (token: number): Promise<GithubRepositories | null | undefined> => {
    // An older backend has no listing: read the selected project, as the page always did.
    if (!api.githubRepositories) return null;
    try {
      const repositories = await api.githubRepositories();
      if (token !== sequence) return undefined;
      const target = resolveGithubRepository(repositories, chosen);
      const selected = target ? githubRepositoryKey(target.repository) : null;
      // A pick whose projects have all been forgotten no longer holds.
      if (chosen !== selected) chosen = null;
      // A changed selection keeps the lists on show until the new repository's arrive.
      set({ repositories, selected, listError: "" });
      return repositories;
    } catch (cause) {
      if (token === sequence)
        set({
          repositories: null,
          selected: null,
          overview: null,
          refreshing: false,
          listError: message(cause, "Could not read the projects. Retry."),
        });
      return undefined;
    }
  };

  /** Read the selected repository. `retry` allows one fresh listing when the target went stale. */
  const overview = async (
    token: number,
    repositories: GithubRepositories | null,
    retry: boolean,
    background = false,
  ): Promise<void> => {
    if (!api.githubOverview) return set({ refreshing: false });
    const target = repositories ? resolveGithubRepository(repositories, chosen) : null;
    // Projects are known but none has a GitHub repository: there is nothing to read.
    if (repositories && !target && repositories.otherProjects > 0)
      return set({ overview: null, refreshing: false, error: "" });
    const request = repositories && target ? identity(repositories, target) : undefined;
    const again = async () => {
      const fresh = await list(token);
      if (fresh !== undefined && token === sequence) await overview(token, fresh, false);
    };
    let result: GithubOverview;
    try {
      result = await (request ? api.githubOverview(request) : api.githubOverview());
    } catch (cause) {
      if (token !== sequence) return;
      // A background read that fails leaves what is on show; the next one tries again.
      if (background) return;
      // The project was forgotten or the database changed since the listing: list again, once.
      if (retry && request) return again();
      return set({
        overview: null,
        refreshing: false,
        error: message(cause, "Could not read the repository. Retry."),
      });
    }
    if (token !== sequence) return;
    // The project's remote changed since the listing: list again, once.
    if (retry && request && (result.state === "no-remote" || result.state === "not-github"))
      return again();
    set({ overview: result, refreshing: false, error: "" });
    // The token stopped working: show that on the connection rather than as a repository error.
    if (
      result.state === "not-connected" ||
      (result.state === "failed" && result.problem === "unauthorized")
    )
      await status(token);
  };

  /** List, then read the selected repository. */
  const read = async (token: number) => {
    set({ refreshing: true, error: "", listError: "" });
    const repositories = await list(token);
    if (repositories === undefined || token !== sequence) return;
    await overview(token, repositories, true);
  };

  const change = async (action: Parameters<NonNullable<Api["github"]>>[0]): Promise<boolean> => {
    // Never send a change before the backend has answered, two at once, or one it will refuse.
    if (!api.github || view.pending || typeof view.connection !== "object") return false;
    const token = ++sequence;
    set({ pending: true, changeError: "", refreshing: false });
    try {
      const connection = await api.github(action);
      // The backend's answer stands even if the page was hidden meanwhile; only the read is skipped.
      set({
        connection,
        pending: false,
        ...(githubCanRead(connection)
          ? {}
          : { overview: null, repositories: null, selected: null, error: "", listError: "" }),
      });
      if (token === sequence && githubCanRead(connection)) await read(token);
      return true;
    } catch (cause) {
      set({
        pending: false,
        changeError: message(cause, "Could not update the GitHub connection."),
      });
      return false;
    }
  };

  return {
    /**
     * Read the connection, then the repository when the token works: the one picked on the page,
     * else the first. No project shown elsewhere in the window decides it.
     */
    load: async () => {
      live = true;
      loaded = true;
      const token = ++sequence;
      // A read this load supersedes never reports back, so its progress flag ends here.
      if (view.refreshing) set({ refreshing: false });
      if (await status(token)) await read(token);
    },
    /** Read again. With a rejected or unknown connection that starts with the connection. */
    refresh: async () => {
      if (view.refreshing || view.pending) return;
      const token = ++sequence;
      if (githubCanRead(view.connection)) return read(token);
      if (await status(token)) await read(token);
    },
    /**
     * Quietly read the shown repository again, for a timer. It never shows progress,
     * keeps what is on screen when the read fails, and does nothing while another read or a
     * connection change is under way. Any action on the page supersedes it.
     */
    poll: async () => {
      if (!live || !loaded || view.refreshing || view.pending || !githubCanRead(view.connection))
        return;
      if (!api.githubOverview) return;
      const token = ++sequence;
      let repositories: GithubRepositories | null = null;
      if (api.githubRepositories) {
        try {
          repositories = await api.githubRepositories();
        } catch {
          return;
        }
        if (token !== sequence) return;
        const target = resolveGithubRepository(repositories, chosen);
        const selected = target ? githubRepositoryKey(target.repository) : null;
        // A project was added, forgotten or lost its remote: read the page again from the top.
        if (
          selected !== view.selected ||
          repositories.databaseEpoch !== view.repositories?.databaseEpoch
        )
          return read(token);
        set({ repositories });
      }
      await overview(token, repositories, false, true);
    },
    /** Show another repository; the pick is kept while one of its projects stays known. */
    select: async (key: string) => {
      const repositories = view.repositories;
      if (!repositories || key === view.selected || view.pending) return;
      if (
        !repositories.repositories.some((target) => githubRepositoryKey(target.repository) === key)
      )
        return;
      chosen = key;
      const token = ++sequence;
      // The lists on show stay until the picked repository's arrive.
      set({ selected: key, refreshing: true, error: "" });
      await overview(token, repositories, true);
    },
    disconnect: () => change({ action: "disconnect" }),
    /**
     * Start GitHub sign-in; the backend then waits for the user to enter the code on GitHub.
     * `memory` keeps it in RAM until restart even where a container could keep it.
     */
    signIn: (keep?: "memory") =>
      change({
        action: "sign-in",
        ...(keep !== "memory" && githubKeepsInContainer(view.connection)
          ? { container: true }
          : githubNeedsMemory(view.connection)
            ? { temporary: true }
            : {}),
      }),
    cancelSignIn: () => change({ action: "cancel-sign-in" }),
    /**
     * Read the connection again while a sign-in waits, for a timer: the backend connects once
     * the user has entered the code on GitHub, and the page then reads the repository.
     */
    watchSignIn: async () => {
      if (!live || !loaded || view.pending || typeof view.connection !== "object") return;
      if (view.connection.signIn?.state !== "waiting") return;
      const token = ++sequence;
      if (await status(token)) await read(token);
    },
    /**
     * Make one change on the shown repository, through the project it was listed for. It is the
     * user's own click: nothing is sent while another change is under way, and nothing is sent
     * again. Resolves the notice it showed. The list is read again afterwards, also when the
     * outcome is unknown, so the page shows what happened. A dialog passes the repository it
     * was opened for, and nothing is sent once the page shows another one.
     */
    write: async (
      write: GithubWrite,
      openedFor?: string | null,
    ): Promise<GithubWriteNotice | null> => {
      if (!api.githubWrite || view.writing || view.pending || !githubCanRead(view.connection))
        return null;
      if (openedFor !== undefined && openedFor !== view.selected) {
        const notice: GithubWriteNotice = { kind: "error", text: githubDialogMovedText };
        set({ writeNotice: notice });
        return notice;
      }
      const repositories = view.repositories;
      const target = repositories?.repositories.find(
        (entry) => githubRepositoryKey(entry.repository) === view.selected,
      );
      const request = repositories && target ? identity(repositories, target) : undefined;
      if (!request) {
        const notice: GithubWriteNotice = {
          kind: "error",
          text: "This repository no longer has a project in Code60. Refresh the page.",
        };
        set({ writeNotice: notice });
        return notice;
      }
      set({ writing: true, writeNotice: null });
      let notice: GithubWriteNotice;
      let changed = false;
      try {
        const result = await api.githubWrite({ ...request, write });
        notice = githubWriteNotice(write, result);
        changed = result.done || result.uncertain;
      } catch (cause) {
        notice = { kind: "error", text: message(cause, "Could not send the change to GitHub.") };
      }
      // The outcome stands even if the page was hidden meanwhile; only the read is skipped.
      set({ writing: false, writeNotice: notice });
      if (changed && live && !view.pending) await read(++sequence);
      return notice;
    },
    dismissNotice: () => set({ writeNotice: null }),
    /** Stop publishing and drop replies in flight, for example after the page is hidden. */
    dispose: () => {
      live = false;
      sequence += 1;
    },
  };
}
