export type { AutomationRequest } from "../contracts/index.js";
export { subscribeService } from "./protocol.js";
export type { ScheduleSignals } from "./schedules.js";
export {
  automationClient,
  automationRoot,
  startSchedulerRuntime,
} from "./service.js";
