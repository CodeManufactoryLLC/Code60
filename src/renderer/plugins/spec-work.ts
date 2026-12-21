import type { ApplicationClient, WorkflowList, WorkflowSpec } from "../../bridge/index.js";
import { factoryApi } from "./factory/factory-api.js";
import type { LineRuns } from "./factory/factory-line-runs.js";
import { specsApi } from "./specs/specs-api.js";
import type { SpecWork } from "./specs/specs-page.js";
import type { QueueProvider } from "./tasks/queue-dialog.js";
import type { TaskSpecs } from "./tasks/spec-actions.js";

/**
 * Opens a spec dialog for its stored project ID. With `play`, the dialog takes
 * the spec's next step as it opens.
 */
export type OpenSpec = (project: string, specId: string, play?: boolean) => void;

/**
 * What an open spec reads of its project's Factory and what its play button asks of it (queue,
 * pull now, continue), and every spec's status for the list. Projects, Specs and Factory are always on, so all are there.
 */
export function specWork(
  client: Pick<ApplicationClient, "pluginCall" | "workflow">,
  providers: readonly QueueProvider[] = [],
): Required<SpecWork> {
  const factory = factoryApi(client);
  return {
    modelOptions: factory.modelOptions,
    resume: (request) => factory.resume(request),
    queue: (request) => factory.queue(request),
    pullNow: (request) => factory.pullNow(request),
    advance: (request) => factory.advance(request),
    factory: (request) => factory.get(request),
    line: (request) => factory.line(request),
    statuses: (request) => factory.allTasks(request),
    providers,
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
  const factory = factoryApi(client);
  return {
    factory: factory.get,
    modelOptions: factory.modelOptions,
    open: (spec) => openSpec(spec.project, spec.specId, spec.play),
    summaries: (request) => specsApi(client).listAll(request),
    approve: (request) => specsApi(client).approve(request),
    resume: (request) => factory.resume(request),
    queue: (request) => factory.queue(request),
    providers,
  };
}

/**
 * Finds the spec a workflow builds, in the database of `databaseEpoch`: a workflow is shown on its
 * spec's Building tab.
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

/**
 * Reads the Factory item of the spec a Factory build's workflow builds, in the database of
 * `databaseEpoch`, so the workflow can show that it was handed back to the Factory. Undefined
 * without a database; the read answers undefined when the spec's item has moved to another build.
 */
export function workflowFactoryItem(
  client: Pick<ApplicationClient, "openWebLink" | "pluginCall" | "workflow">,
  databaseEpoch: number | undefined,
): ((record: { id: string }) => Promise<{ asked?: boolean | undefined } | undefined>) | undefined {
  if (databaseEpoch === undefined) return undefined;
  return async (record) => {
    const spec = await specsApi(client).ofWorkflow({ databaseEpoch, workflowId: record.id });
    if (!spec) return undefined;
    const factory = await factoryApi(client).get({ databaseEpoch, projectId: spec.projectId });
    const item = factory.items.find(
      (entry) => entry.specId === spec.specId && entry.workflowId === record.id,
    );
    return item ? { asked: item.asked } : undefined;
  };
}
