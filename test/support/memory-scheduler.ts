import type { ScheduleHub } from "../../src/application/conversation-schedules.js";
import { ActionRegistry } from "../../src/automation/handlers.js";
import { Scheduler } from "../../src/automation/scheduler.js";
import { emptyState, type StateWriter } from "../../src/automation/store.js";
import type { AutomationState } from "../../src/contracts/index.js";

/**
 * A scheduler whose state lives in memory, attached to an application's schedule hub, so a test
 * can set, run and end conversation schedules without the backend's private state folder.
 */
export function attachMemoryScheduler(
  hub: ScheduleHub,
  now: () => Date = () => new Date(),
  /** What an earlier launch saved, for a restart. */
  saved?: AutomationState,
) {
  const store: StateWriter = {
    state: saved ? structuredClone(saved) : emptyState(),
    async save(state: AutomationState) {
      Object.assign(store, { state: structuredClone(state) });
    },
  };
  const scheduler = new Scheduler(store, new ActionRegistry(), now, hub);
  hub.attach({ request: (request) => scheduler.request(request) });
  return { scheduler, store };
}
