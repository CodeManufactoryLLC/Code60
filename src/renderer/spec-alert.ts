import type { AlertTarget } from "../bridge/index.js";
import { pageAvailable } from "./navigation.js";

/**
 * The spec the Specs page should open on: its project's stored ID and the spec's id, on its
 * Workflow tab when a workflow link asked for it.
 */
export interface SpecRequest {
  project: string;
  specId: string;
  tab?: "workflow" | undefined;
}

/** What opening a spec alert does in the app. */
export interface SpecAlertActions {
  notify(message: string): void;
  request(spec: SpecRequest): void;
  openSpecs(): void;
}

/** The app's ways to tell the person, ask the Specs page for a spec, and open that page. */
export function specAlertActions(
  notify: (message: string, tone: "error") => void,
  request: (spec: SpecRequest) => void,
  open: (target: { kind: "page"; id: "specs" }) => unknown,
): SpecAlertActions {
  return {
    notify: (message) => notify(message, "error"),
    request,
    openSpecs: () => void open({ kind: "page", id: "specs" }),
  };
}

/** Opens a spec alert's spec on the Specs page, or says a database is needed first. */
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
  app.openSpecs();
}
