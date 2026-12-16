import type { ApplicationClient, WorkflowList, WorkflowSpec } from "../../bridge/index.js";
import { factoryApi } from "./factory/factory-api.js";
import type { LineRuns } from "./factory/factory-line-runs.js";
import { specsApi } from "./specs/specs-api.js";
import type { SpecWork } from "./specs/specs-page.js";
import type { QueueProvider } from "./tasks/queue-dialog.js";
import type { TaskSpecs } from "./tasks/spec-actions.js";

/** Opens a spec on the Specs page, in its project named by stored ID. */
export type OpenSpec = (project: string, specId: string) => void;

/**
 * What an open spec reads of its project's Factory and how it continues one in Needs attention,
 * and every spec's status for the list. Projects, Specs and Factory are always on, so all are there.
 */
export function specWork(
  client: Pick<ApplicationClient, "pluginCall" | "workflow">,
): Required<SpecWork> {
  const factory = factoryApi(client);
  return {
    resume: (request) => factory.resume(request),
    factory: (request) => factory.get(request),
    statuses: (request) => factory.allTasks(request),
  };
}

/**
 * What a spec's row on the Projects page and the Factory's line can do: open the spec, or add it to
 * the Factory queue, with one of the connected `providers` when there is a choice.
 */
export function taskSpecs(
  client: Pick<ApplicationClient, "openWebLink" | "pluginCall" | "workflow">,
  openSpec: OpenSpec,
  providers: readonly QueueProvider[] = [],
): Required<TaskSpecs> {
  return {
    open: (spec) => openSpec(spec.project, spec.specId),
    queue: (request) => factoryApi(client).queue(request),
    providers,
  };
}

/**
 * Finds the spec a workflow builds, in the database of `databaseEpoch`: a workflow is shown on its
 * spec's Workflow tab.
 */
export function workflowSpec(
  client: Pick<ApplicationClient, "openWebLink" | "pluginCall" | "workflow">,
  databaseEpoch: number,
  workflowId: string,
): Promise<WorkflowSpec> {
  return specsApi(client).ofWorkflow({ databaseEpoch, workflowId });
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
