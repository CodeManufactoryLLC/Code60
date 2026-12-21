import type { AlertTarget } from "../bridge/index.js";
import { errorMessage } from "./error-message.js";
import { pageAvailable } from "./navigation.js";

/**
 * The spec the dialog should show: its project's stored ID and the spec's id, on the tab
 * that shows its workflow when a workflow link asked for it. With `play`, the dialog takes the spec's
 * next step as it opens.
 */
export interface SpecRequest {
  project: string;
  specId: string;
  tab?: "workflow" | undefined;
  play?: boolean | undefined;
}

/** What opening a spec alert does in the app. */
export interface SpecAlertActions {
  notify(message: string): void;
  request(spec: SpecRequest): void;
}

/** Open the spec dialog or show an error. */
export function specAlertActions(
  notify: (message: string, tone: "error") => void,
  request: (spec: SpecRequest) => void,
): SpecAlertActions {
  return {
    notify: (message) => notify(message, "error"),
    request,
  };
}

/** Opens a spec alert's spec in a dialog, or says a database is needed first. */
export function openSpecAlert(
  target: Extract<AlertTarget, { kind: "spec" }>,
  database: string | null,
  app: SpecAlertActions,
): void {
  if (!pageAvailable("specs", database)) {
    app.notify("Connect to a database first.");
    return;
  }
  app.request({ project: target.projectId, specId: target.specId });
}

/** The spec a workflow builds, as `workflowSpec` finds it; nothing when it builds none. */
type WorkflowSpecFinder = (
  databaseEpoch: number,
  workflowId: string,
) => Promise<{ projectId: string; specId: string } | null | undefined>;

/**
 * Opens the spec a workflow builds on its Building tab, where the workflow is shown, or says why
 * it cannot: no database, a workflow that builds no spec, or a failed lookup.
 */
export async function openWorkflowSpec(
  workflowId: string,
  database: string | null,
  databaseEpoch: number | undefined,
  find: WorkflowSpecFinder,
  app: SpecAlertActions,
): Promise<void> {
  if (!pageAvailable("specs", database) || databaseEpoch === undefined) {
    app.notify("Connect to a database first.");
    return;
  }
  try {
    const spec = await find(databaseEpoch, workflowId);
    if (!spec) {
      app.notify("This workflow builds no spec. Ask the chat that started it.");
      return;
    }
    app.request({ project: spec.projectId, specId: spec.specId, tab: "workflow" });
  } catch (cause) {
    app.notify(errorMessage(cause, "Could not find the workflow's spec."));
  }
}
