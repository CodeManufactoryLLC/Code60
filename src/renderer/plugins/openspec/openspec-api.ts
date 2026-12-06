import type {
  ApplicationClient,
  OpenSpecArchive,
  OpenSpecArchiveRequest,
  OpenSpecChange,
  OpenSpecChangeRequest,
  OpenSpecCli,
  OpenSpecCreateRequest,
  OpenSpecIdentity,
  OpenSpecOverview,
  OpenSpecSpec,
  OpenSpecSpecRequest,
  OpenSpecValidateRequest,
  OpenSpecValidation,
  WebLink,
} from "../../../bridge/index.js";

/** The OpenSpec plugin's methods, plus link opening for rendered markdown. */
export interface OpenSpecApi {
  overview(request: OpenSpecIdentity): Promise<OpenSpecOverview>;
  change(request: OpenSpecChangeRequest): Promise<OpenSpecChange>;
  spec(request: OpenSpecSpecRequest): Promise<OpenSpecSpec>;
  cli(): Promise<OpenSpecCli>;
  validate(request: OpenSpecValidateRequest): Promise<OpenSpecValidation>;
  /** Asks for confirmation; null when declined. */
  archive(request: OpenSpecArchiveRequest): Promise<OpenSpecArchive>;
  create(request: OpenSpecCreateRequest): Promise<{ name: string }>;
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
      cli: () => client.pluginCall("openspec", "cli", {}),
      validate: (request) => client.pluginCall("openspec", "validate", request),
      archive: (request) => client.pluginCall("openspec", "archive", request),
      create: (request) => client.pluginCall("openspec", "create", request),
      openWebLink: (request) => client.openWebLink(request),
    };
    adapters.set(client, api);
  }
  return api;
}
