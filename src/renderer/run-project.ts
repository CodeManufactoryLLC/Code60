import type { Action, ApplicationClient, DesktopRun } from "../bridge/index.js";

/**
 * Names the open project that holds the run an action addresses, so the backend never has to
 * guess from the project shown. Relay workers carry no project and are left as they are.
 */
export function withRunProject(action: Action, runs: readonly DesktopRun[] | undefined): Action {
  if (action.projectId !== undefined) return action;
  const run = runs?.find((candidate) =>
    action.type === "permission"
      ? candidate.view?.pending.some((pending) => pending.id === action.id)
      : candidate.record.id === action.id,
  );
  return run?.projectId === undefined ? action : { ...action, projectId: run.projectId };
}

/** Every run action sent through the returned client names the project of its run. */
export function bindRunProjects(
  api: ApplicationClient,
  runs: () => readonly DesktopRun[] | undefined,
): ApplicationClient {
  return { ...api, action: (action) => api.action(withRunProject(action, runs())) };
}
