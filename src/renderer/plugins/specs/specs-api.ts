import type {
  AddSpecContext,
  AllSpecs,
  AllSpecsRequest,
  ApplicationClient,
  ApproveSpec,
  CapabilityFilesResult,
  FilesRequest,
  LinkSpecRun,
  RefreshSpecContext,
  RemoveSpecContext,
  RevealRequest,
  Spec,
  SpecIdentity,
  SpecList,
  SpecRequest,
  SpecTask,
  UpdateSpecContext,
  WebLink,
  WorkflowRead,
  WorkflowSpec,
  WorkflowSpecRequest,
} from "../../../bridge/index.js";

/** The Specs plugin's methods, plus link opening for rendered markdown. */
export interface SpecsApi {
  list(request: SpecIdentity): Promise<SpecList>;
  /** Every known project's specs, each naming its project. */
  listAll(request: AllSpecsRequest): Promise<AllSpecs>;
  get(request: SpecRequest): Promise<Spec>;
  /** The spec's task and whether its project's Factory is on. */
  task(request: SpecRequest): Promise<SpecTask>;
  files?(request: FilesRequest): Promise<CapabilityFilesResult>;
  reveal?(request: RevealRequest): Promise<boolean>;
  decideAmendment?(
    request: SpecRequest & { proposal: string; revision: number; choice: "approved" | "declined" },
  ): Promise<boolean>;
  approve(request: ApproveSpec): Promise<Spec>;
  /** Saves the workflow that runs the spec's approved plan. */
  linkRun(request: LinkSpecRun): Promise<Spec>;
  /** The spec a workflow builds, or null. */
  ofWorkflow(request: WorkflowSpecRequest): Promise<WorkflowSpec>;
  /** The person's context on a spec: notes, project files and links. */
  addContext(request: AddSpecContext): Promise<Spec>;
  updateContext(request: UpdateSpecContext): Promise<Spec>;
  refreshContext(request: RefreshSpecContext): Promise<Spec>;
  removeContext(request: RemoveSpecContext): Promise<Spec>;
  /** Asks for confirmation; null when declined. */
  delete(request: SpecRequest): Promise<{ deleted: true } | null>;
  openWebLink(request: WebLink): Promise<boolean>;
  /** The workflow that runs a spec's plan, with its tasks' states. */
  readWorkflow(id: string): Promise<WorkflowRead>;
}

const adapters = new WeakMap<object, SpecsApi>();

/** Specs over `plugin-call`; one adapter per client, so the page keeps a stable api. */
export function specsApi(
  client: Pick<ApplicationClient, "pluginCall" | "openWebLink" | "workflow">,
): SpecsApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      list: (request) => client.pluginCall("specs", "list", request),
      listAll: (request) => client.pluginCall("specs", "listAll", request),
      get: (request) => client.pluginCall("specs", "get", request),
      files: (request) => client.pluginCall("specs", "files", request),
      reveal: (request) => client.pluginCall("specs", "reveal", request),
      task: (request) => client.pluginCall("specs", "task", request),
      decideAmendment: (request) => client.pluginCall("specs", "decideAmendment", request),
      approve: (request) => client.pluginCall("specs", "approve", request),
      linkRun: (request) => client.pluginCall("specs", "linkRun", request),
      ofWorkflow: (request) => client.pluginCall("specs", "ofWorkflow", request),
      addContext: (request) => client.pluginCall("specs", "addContext", request),
      updateContext: (request) => client.pluginCall("specs", "updateContext", request),
      refreshContext: (request) => client.pluginCall("specs", "refreshContext", request),
      removeContext: (request) => client.pluginCall("specs", "removeContext", request),
      delete: (request) => client.pluginCall("specs", "delete", request),
      openWebLink: (request) => client.openWebLink(request),
      readWorkflow: (id) => client.workflow({ action: "read", id }) as Promise<WorkflowRead>,
    };
    adapters.set(client, api);
  }
  return api;
}
