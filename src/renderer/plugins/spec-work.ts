import type { ApplicationClient } from "../../bridge/index.js";
import { factoryApi } from "./factory/factory-api.js";
import type { SpecWork } from "./specs/specs-page.js";
import { projectTasksApi } from "./tasks/project-tasks-session.js";

/**
 * What an open spec can do with its status and its project's Factory. Projects, Specs and Factory
 * are always on, so every action is there. `openFactory` shows the Factory page.
 */
export function specWork(
  client: Pick<ApplicationClient, "pluginCall" | "workflow">,
  openFactory: () => void,
): Required<SpecWork> {
  const factory = factoryApi(client);
  const tasks = projectTasksApi(client);
  return {
    queue: (request) => factory.queue(request),
    move: (request) => tasks.moveProjectTask(request),
    factory: (request) => factory.get(request),
    openFactory,
  };
}
