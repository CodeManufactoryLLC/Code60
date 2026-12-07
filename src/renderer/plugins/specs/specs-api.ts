import type {
  ApplicationClient,
  ApproveSpecStep,
  Spec,
  SpecIdentity,
  SpecList,
  SpecRequest,
  WebLink,
} from "../../../bridge/index.js";

/** The Specs plugin's methods, plus link opening for rendered markdown. */
export interface SpecsApi {
  list(request: SpecIdentity): Promise<SpecList>;
  get(request: SpecRequest): Promise<Spec>;
  approve(request: ApproveSpecStep): Promise<Spec>;
  /** Asks for confirmation; null when declined. */
  delete(request: SpecRequest): Promise<{ deleted: true } | null>;
  openWebLink(request: WebLink): Promise<boolean>;
}

const adapters = new WeakMap<object, SpecsApi>();

/** Specs over `plugin-call`; one adapter per client, so the page keeps a stable api. */
export function specsApi(client: Pick<ApplicationClient, "pluginCall" | "openWebLink">): SpecsApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      list: (request) => client.pluginCall("specs", "list", request),
      get: (request) => client.pluginCall("specs", "get", request),
      approve: (request) => client.pluginCall("specs", "approve", request),
      delete: (request) => client.pluginCall("specs", "delete", request),
      openWebLink: (request) => client.openWebLink(request),
    };
    adapters.set(client, api);
  }
  return api;
}
