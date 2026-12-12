import type {
  AllFactories,
  AllFactoriesRequest,
  ApplicationClient,
  Factory,
  FactoryIdentity,
  SaveFactorySettings,
  SetFactoryEnabled,
  StartedFactorySpec,
  StartFactorySpec,
} from "../../../bridge/index.js";

/** The Factory plugin's methods, as its page and the Projects page call them. */
export interface FactoryApi {
  get(request: FactoryIdentity): Promise<Factory>;
  /** Every known project whose Factory was saved; the rest are off. */
  listAll(request: AllFactoriesRequest): Promise<AllFactories>;
  setEnabled(request: SetFactoryEnabled): Promise<Factory>;
  saveSettings(request: SaveFactorySettings): Promise<Factory>;
  /** Creates the task's spec, or finds the one it has, and moves the task to Spec or Queued. */
  startSpec(request: StartFactorySpec): Promise<StartedFactorySpec>;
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
      startSpec: (request) => client.pluginCall("factory", "startSpec", request),
    };
    adapters.set(client, api);
  }
  return api;
}
