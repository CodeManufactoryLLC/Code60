import type {
  ApplicationClient,
  OpenSpecChange,
  OpenSpecChangeRequest,
  OpenSpecIdentity,
  OpenSpecOverview,
  OpenSpecSpec,
  OpenSpecSpecRequest,
  WebLink,
} from "../../../bridge/index.js";

/** The OpenSpec plugin's methods, plus link opening for rendered markdown. */
export interface OpenSpecApi {
  overview(request: OpenSpecIdentity): Promise<OpenSpecOverview>;
  change(request: OpenSpecChangeRequest): Promise<OpenSpecChange>;
  spec(request: OpenSpecSpecRequest): Promise<OpenSpecSpec>;
  openWebLink(request: WebLink): Promise<boolean>;
}

const adapters = new WeakMap<object, OpenSpecApi>();

/** OpenSpec over `plugin-call`; one adapter per client, so the page keeps a stable api. */
export function openSpecApi(
  client: Pick<ApplicationClient, "pluginCall" | "openWebLink">,
): OpenSpecApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      overview: (request) => client.pluginCall("openspec", "overview", request),
      change: (request) => client.pluginCall("openspec", "change", request),
      spec: (request) => client.pluginCall("openspec", "spec", request),
      openWebLink: (request) => client.openWebLink(request),
    };
    adapters.set(client, api);
  }
  return api;
}
