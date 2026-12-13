import type {
  AllFactories,
  AllFactoriesRequest,
  ApplicationClient,
  Factory,
  FactoryIdentity,
  ProjectTaskBoard,
  QueueFactoryTask,
  SaveFactorySettings,
  SetFactoryEnabled,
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
  /** The project's tasks, read from the Tasks plugin for the stages of the detail page. */
  tasks(request: FactoryIdentity): Promise<ProjectTaskBoard>;
}

const adapters = new WeakMap<object, FactoryApi>();

/** The Factory over `plugin-call`; one adapter per client, so pages keep a stable api. */
export function factoryApi(client: Pick<ApplicationClient, "pluginCall">): FactoryApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      get: (request) => client.pluginCall("factory", "get", request),
      listAll: (request) => client.pluginCall("factory", "listAll", request),
      setEnabled: (request) => client.pluginCall("factory", "setEnabled", request),
      saveSettings: (request) => client.pluginCall("factory", "saveSettings", request),
      queue: (request) => client.pluginCall("factory", "queue", request),
      tasks: (request) => client.pluginCall("tasks", "list", request),
    };
    adapters.set(client, api);
  }
  return api;
}
