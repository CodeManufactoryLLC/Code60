import {
  type ApplicationClient,
  specPlanRunProblems,
  specPlanWorkflow,
  type WorkflowList,
  type WorkflowSpec,
} from "../../bridge/index.js";
import { factoryApi } from "./factory/factory-api.js";
import type { LineRuns } from "./factory/factory-line-runs.js";
import { specsApi } from "./specs/specs-api.js";
import type { SpecWork, SpecWorkflows } from "./specs/specs-page.js";
import { projectTasksApi } from "./tasks/project-tasks-session.js";
import type { TaskSpecs } from "./tasks/spec-actions.js";

/** Opens a spec on the Specs page, in its project named by stored ID. */
export type OpenSpec = (project: string, specId: string) => void;

/**
 * What an open spec can do with its status and its project's Factory, and every spec's status for
 * the list. Projects, Specs and Factory are always on, so every action is there.
 */
export function specWork(
  client: Pick<ApplicationClient, "pluginCall" | "workflow">,
): Required<SpecWork> {
  const factory = factoryApi(client);
  const tasks = projectTasksApi(client);
  return {
    queue: (request) => factory.queue(request),
    resume: (request) => factory.resume(request),
    move: (request) => tasks.moveProjectTask(request),
    factory: (request) => factory.get(request),
    statuses: (request) => factory.allTasks(request),
  };
}

/**
 * What a spec's row on the Projects page can do: open the spec, run its plan in the Workflows
 * wizard as Run Manually on the Specs page does, or add it to the Factory queue.
 */
export function taskSpecs(
  client: Pick<ApplicationClient, "openWebLink" | "pluginCall" | "workflow">,
  openSpec: OpenSpec,
  startWorkflow: SpecWorkflows["start"],
): Required<TaskSpecs> {
  const specs = specsApi(client);
  return {
    open: (spec) => openSpec(spec.project, spec.specId),
    run: async (project, specId) => {
      const spec = await specs.get({ ...project, id: specId });
      const problem = specPlanRunProblems(spec)[0];
      if (problem) throw new Error(problem);
      startWorkflow(
        specPlanWorkflow(spec),
        (record) =>
          specs.linkRun({
            ...project,
            id: spec.id,
            revision: spec.revision,
            workflowId: record.id,
          }),
        project,
      );
    },
    queue: (request) => factoryApi(client).queue(request),
  };
}

/**
 * How the Workflows page finds and opens the spec a workflow builds, in the database of
 * `databaseEpoch`; undefined without a database.
 */
export function workflowSpecs(
  client: Pick<ApplicationClient, "openWebLink" | "pluginCall" | "workflow">,
  databaseEpoch: number | undefined,
  openSpec: OpenSpec,
): { find(workflowId: string): Promise<WorkflowSpec>; open: OpenSpec } | undefined {
  if (databaseEpoch === undefined) return undefined;
  const specs = specsApi(client);
  return { find: (workflowId) => specs.ofWorkflow({ databaseEpoch, workflowId }), open: openSpec };
}

/**
 * How the Factory's line reads the workflows building its specs, in the database of
 * `databaseEpoch`; undefined without a database.
 */
export function lineRuns(
  client: Pick<ApplicationClient, "openWebLink" | "pluginCall" | "workflow">,
  databaseEpoch: number | undefined,
): LineRuns | undefined {
  if (databaseEpoch === undefined) return undefined;
  const specs = specsApi(client);
  return {
    list: async () => ((await client.workflow({ action: "list" })) as WorkflowList).entries ?? [],
    specOf: (workflowId) => specs.ofWorkflow({ databaseEpoch, workflowId }),
  };
}
