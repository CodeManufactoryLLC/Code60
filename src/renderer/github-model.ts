import type {
  ApplicationClient,
  GithubConnectionState,
  GithubOverview,
  GithubProblem,
} from "../bridge/index.js";

export interface GithubView {
  /** Nothing yet, a failed status request, or the backend's answer. */
  connection: "loading" | "failed" | GithubConnectionState;
  overview: GithubOverview | null;
  /** A repository read is in progress. */
  refreshing: boolean;
  /** A connect or disconnect is in progress. */
  pending: boolean;
  error: string;
}
export const initialGithubView: GithubView = {
  connection: "loading",
  overview: null,
  refreshing: false,
  pending: false,
  error: "",
};

export const githubProblemText: Record<GithubProblem, string> = {
  unauthorized: "GitHub rejected the token",
  forbidden: "The token does not have permission",
  "not-found": "Repository not found, or the token cannot read it",
  "rate-limited": "GitHub rate limit reached",
  network: "Could not reach GitHub",
  "invalid-response": "GitHub sent an unexpected response",
};

/** True when the backend holds a token, so repository data can be read. */
export const githubHasToken = (connection: GithubView["connection"]): boolean =>
  typeof connection === "object" &&
  (connection.status === "connected" ||
    connection.status === "temporary" ||
    connection.status === "environment");

/** True when the operator owns the token through the backend environment: nothing to type or press. */
export const githubReadOnly = (connection: GithubView["connection"]): boolean =>
  typeof connection === "object" && connection.status === "environment";

/** True when the keychain cannot store a token, so Connect is the consent to keep it in RAM. */
export const githubNeedsMemory = (connection: GithubView["connection"]): boolean =>
  typeof connection === "object" &&
  (connection.status === "locked" ||
    connection.status === "unavailable" ||
    connection.status === "temporary");

type Api = Pick<ApplicationClient, "github" | "githubOverview">;

/** The GitHub page's behavior without React, so every path can be tested without a browser. */
export function createGithubModel(api: Api, publish: (view: GithubView) => void) {
  let view = initialGithubView;
  let live = true;
  const set = (next: Partial<GithubView>) => {
    view = { ...view, ...next };
    if (live) publish(view);
  };
  const message = (cause: unknown, fallback: string) =>
    (cause instanceof Error && cause.message) || fallback;
  const refresh = async () => {
    if (!api.githubOverview || view.refreshing || !githubHasToken(view.connection)) return;
    set({ refreshing: true });
    try {
      set({ overview: await api.githubOverview(), refreshing: false, error: "" });
    } catch (cause) {
      set({ refreshing: false, error: message(cause, "Could not read the repository. Retry.") });
    }
  };
  const change = async (action: Parameters<NonNullable<Api["github"]>>[0]) => {
    // Never send a change before the backend has answered, two at once, or one it will refuse.
    if (
      !api.github ||
      view.pending ||
      typeof view.connection !== "object" ||
      githubReadOnly(view.connection)
    )
      return;
    set({ pending: true, error: "" });
    try {
      const connection = await api.github(action);
      set({
        connection,
        pending: false,
        ...(githubHasToken(connection) ? {} : { overview: null }),
      });
    } catch (cause) {
      set({ pending: false, error: message(cause, "Could not update the GitHub connection.") });
      return;
    }
    await refresh();
  };
  return {
    /** Read the connection, then the repository when a token is stored. */
    load: async () => {
      live = true;
      if (!api.github) return set({ connection: "failed" });
      try {
        set({ connection: await api.github({ action: "status" }) });
      } catch {
        return set({ connection: "failed" });
      }
      await refresh();
    },
    refresh,
    /** Connect with trimmed text. Returns whether anything was submitted. */
    connect: (text: string): boolean => {
      const token = text.trim();
      if (!token) return false;
      void change({
        action: "connect",
        token,
        ...(githubNeedsMemory(view.connection) ? { temporary: true } : {}),
      });
      return true;
    },
    disconnect: () => change({ action: "disconnect" }),
    /** Stop publishing, for example after the page unmounts. */
    dispose: () => {
      live = false;
    },
  };
}
