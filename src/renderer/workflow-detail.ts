import type { ApplicationClient, WorkflowEvent, WorkflowRead } from "../bridge/index.js";
import { errorMessage } from "./error-message.js";
import {
  advanceWorkflowClock,
  type emptyWorkflowClock,
  retainWorkflowActivity,
} from "./workflow-activity.js";

export interface WorkflowActivity {
  events: WorkflowEvent[];
  trimmed: boolean;
  clock: typeof emptyWorkflowClock;
}

/** What one refresh learned about the selected workflow. */
export interface WorkflowDetailRefresh {
  /** The newest read, or `undefined` when the read itself failed and the last one is kept. */
  detail: WorkflowRead | undefined;
  activity: WorkflowActivity;
  /** Why the workflow's worktree, branch or repository is not usable, in plain words. */
  damage: string;
  /** Why this refresh could not read the workflow or its history; shown on the workflow only. */
  failure: string;
}

/**
 * Reads the selected workflow and up to four pages of its new events. It never throws: a
 * failure that belongs to this one workflow is returned for the workflow's own status line, so
 * it cannot fail the refresh of the whole Workflows page. Returns `null` once the page no longer
 * owns the refresh.
 */
export async function readWorkflowDetail(
  api: Pick<ApplicationClient, "workflow">,
  id: string,
  retained: WorkflowActivity,
  owns: () => boolean,
): Promise<WorkflowDetailRefresh | null> {
  let detail: WorkflowRead;
  try {
    detail = (await api.workflow({ action: "read", id })) as WorkflowRead;
  } catch (cause) {
    if (!owns()) return null;
    return {
      detail: undefined,
      activity: retained,
      damage: "",
      failure: errorMessage(cause, "Could not read this workflow."),
    };
  }
  if (!owns()) return null;
  const damage = detail.health?.state === "damaged" ? detail.health.reason : "";
  let failure = detail.error ?? "";
  let activity = retained;
  const snapshot = detail.record.snapshot;
  try {
    for (
      let page = 0;
      snapshot && page < 4 && activity.clock.cursor < snapshot.eventCursor;
      page++
    ) {
      const after = activity.clock.cursor;
      const result = (await api.workflow({ action: "events", id, after })) as {
        events: WorkflowEvent[];
      };
      if (!owns()) return null;
      const events = result.events.filter((event) => event.sequence <= snapshot.eventCursor);
      if (!events.length) break;
      const window = retainWorkflowActivity(activity.events, events);
      activity = {
        events: window.events,
        trimmed: window.trimmed || activity.trimmed,
        clock: advanceWorkflowClock(activity.clock, events, detail.record.definition.tasks.length),
      };
    }
  } catch (cause) {
    if (!owns()) return null;
    failure ||= errorMessage(cause, "Could not read this workflow's history.");
  }
  return { detail, activity, damage, failure };
}
