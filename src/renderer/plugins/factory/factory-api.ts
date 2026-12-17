import type {
  AdvanceFactoryTask,
  AllFactories,
  AllFactoriesRequest,
  AllProjectTasks,
  AllProjectTasksRequest,
  ApplicationClient,
  Factory,
  FactoryIdentity,
  FactoryLine,
  FactoryReviewStream,
  FactorySpecTokens,
  FactoryTaskRequest,
  FactoryTokens,
  ProjectTaskBoard,
  QueueFactoryTask,
  ResumeFactoryTask,
  SaveFactoryLine,
  SaveFactorySettings,
  SetFactoryEnabled,
  WorkflowRead,
} from "../../../bridge/index.js";

/** The Factory plugin's methods, as its page and the Projects page call them. */
export interface FactoryApi {
  get(request: FactoryIdentity): Promise<Factory>;
  /** Every known project whose Factory was saved; the rest are off. */
  listAll(request: AllFactoriesRequest): Promise<AllFactories>;
  setEnabled(request: SetFactoryEnabled): Promise<Factory>;
  saveSettings(request: SaveFactorySettings): Promise<Factory>;
  /** Adds a Ready task to the end of the project's queue; returns the project's tasks. */
  queue(request: QueueFactoryTask): Promise<ProjectTaskBoard>;
  /** Lets the Factory go on with a task in Needs attention from where it stopped. */
  resume(request: ResumeFactoryTask): Promise<ProjectTaskBoard>;
  /** Lets the project's Factory pull from its queue now; returns its Factory. */
  pullNow(request: FactoryIdentity): Promise<Factory>;
  /** The line's gates, how many specs each stage holds and when each system gate last pulled. */
  line(request: AllFactoriesRequest): Promise<FactoryLine>;
  /** Saves the line's gates. */
  saveLine(request: SaveFactoryLine): Promise<FactoryLine>;
  /** Lets a spec a gate holds go on; returns its project's tasks. */
  advance(request: AdvanceFactoryTask): Promise<ProjectTaskBoard>;
  /** What the reviewer has written so far in a task's running review; null when none runs. */
  reviewStream(request: FactoryTaskRequest): Promise<FactoryReviewStream>;
  /** Estimated tokens spent building each spec the Factory built. */
  tokens(request: AllFactoriesRequest): Promise<FactoryTokens>;
  /** One spec's estimated tokens by the stage of the line it was in when they were spent. */
  specTokens(request: FactoryTaskRequest): Promise<FactorySpecTokens>;
  /** The project's tasks, read from the Tasks plugin for the stages of the detail page. */
  tasks(request: FactoryIdentity): Promise<ProjectTaskBoard>;
  /** Every known project's specs, for the line. */
  allTasks(request: AllProjectTasksRequest): Promise<AllProjectTasks>;
  /** Reads one workflow run without changing it; `null` when no run has that id. */
  readWorkflow(id: string): Promise<WorkflowRead | null>;
}

/**
 * The text the backend's workflow service throws for an id it has no record of
 * (`src/application/workflows.ts`); the gateway passes it on as a sentence.
 */
const unknownWorkflow = /^Unknown workflow\.?$/;

const adapters = new WeakMap<object, FactoryApi>();

/** The Factory over `plugin-call`; one adapter per client, so pages keep a stable api. */
export function factoryApi(client: Pick<ApplicationClient, "pluginCall" | "workflow">): FactoryApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      get: (request) => client.pluginCall("factory", "get", request),
      listAll: (request) => client.pluginCall("factory", "listAll", request),
      setEnabled: (request) => client.pluginCall("factory", "setEnabled", request),
      saveSettings: (request) => client.pluginCall("factory", "saveSettings", request),
      queue: (request) => client.pluginCall("factory", "queue", request),
      resume: (request) => client.pluginCall("factory", "resume", request),
      pullNow: (request) => client.pluginCall("factory", "pullNow", request),
      line: (request) => client.pluginCall("factory", "line", request),
      saveLine: (request) => client.pluginCall("factory", "saveLine", request),
      advance: (request) => client.pluginCall("factory", "advance", request),
      reviewStream: (request) => client.pluginCall("factory", "reviewStream", request),
      tokens: (request) => client.pluginCall("factory", "tokens", request),
      specTokens: (request) => client.pluginCall("factory", "specTokens", request),
      tasks: (request) => client.pluginCall("tasks", "list", request),
      allTasks: (request) => client.pluginCall("tasks", "listAll", request),
      readWorkflow: async (id) => {
        try {
          return (await client.workflow({ action: "read", id })) as WorkflowRead;
        } catch (cause) {
          if (cause instanceof Error && unknownWorkflow.test(cause.message)) return null;
          throw cause;
        }
      },
    };
    adapters.set(client, api);
  }
  return api;
}
