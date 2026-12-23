import { basename } from "node:path";
import type { ConversationSchedules, ScheduleHub } from "./conversation-schedules.js";

/** The person's End, Pause, Resume and Run Now on one of a chat's schedules. */
export interface ScheduleAction {
  type: "end-schedule" | "pause-schedule" | "resume-schedule" | "run-schedule";
  scheduleId: string;
}

const SCHEDULE_ACTIONS = new Set([
  "end-schedule",
  "pause-schedule",
  "resume-schedule",
  "run-schedule",
]);

export function isScheduleAction<T extends { type: string }>(
  request: T,
): request is T & ScheduleAction {
  return SCHEDULE_ACTIONS.has(request.type);
}

/** Does the person's action on the conversation's schedules, which is told of any change. */
export async function runScheduleAction(
  schedules: ConversationSchedules | undefined,
  action: ScheduleAction,
): Promise<undefined> {
  if (!schedules) throw new Error("This schedule has already ended.");
  if (action.type === "end-schedule") await schedules.end(action.scheduleId);
  else if (action.type === "run-schedule") await schedules.runNow(action.scheduleId);
  else await schedules.setEnabled(action.scheduleId, action.type === "resume-schedule");
  return undefined;
}

/** The schedules a project chat owns, by its folder's id, which stays the same across restarts. */
export function chatSchedules(
  hub: ScheduleHub | undefined,
  chatDirectory: string | null | undefined,
): ConversationSchedules | undefined {
  return hub && chatDirectory ? hub.for({ kind: "chat", id: basename(chatDirectory) }) : undefined;
}
