import {
  type PluginCall,
  type PluginId,
  type PluginMethodName,
  type PluginParsed,
  type PluginResult,
  parseValue,
  pluginMethodOf,
} from "../../bridge/index.js";
import { AGENT_MESSAGES_MIGRATIONS } from "./agent-messages.js";
import { HostCampaigns } from "./campaigns/host.js";
import { CAMPAIGNS_MIGRATIONS } from "./campaigns/store.js";
import type { PluginHostPorts } from "./ports.js";
import type { PluginMigrations } from "./store.js";

export {
  type AgentMessageRecord,
  type AgentMessageStore,
  agentMessageStore,
} from "./agent-messages.js";
export type { CampaignDelivery } from "./campaigns/delivery.js";
export type {
  ActiveCampaign,
  CampaignAssistants,
  CampaignChats,
  CampaignToolScope,
  HostCampaigns,
} from "./campaigns/host.js";
export type { PluginHostPorts, PluginProjectIdentity } from "./ports.js";
export {
  migratePlugins,
  type PluginMigrations,
  type PluginStore,
  pluginsBehind,
  sqliteStore,
} from "./store.js";

/**
 * Every plugin's table migrations, applied when a database is opened. The tables of the removed
 * specs, tasks and Factory plugins stay in databases that have them, unread.
 */
export const PLUGIN_MIGRATIONS: readonly PluginMigrations[] = [
  AGENT_MESSAGES_MIGRATIONS,
  CAMPAIGNS_MIGRATIONS,
];

type Handlers<P extends PluginId> = {
  [M in PluginMethodName<P>]: (
    input: PluginParsed<P, M>,
  ) => PluginResult<P, M> | Promise<PluginResult<P, M>>;
};

function campaignsHandlers(host: HostCampaigns): Handlers<"campaigns"> {
  return {
    listAll: (input) => host.listAll(input),
    create: (input) => host.create(input),
    rename: (input) => host.rename(input),
    archive: (input) => host.archive(input),
    files: (input) => host.files(input),
    readFile: (input) => host.readFile(input),
    openWithApps: (input) => host.openWithApps(input),
    openWith: (input) => host.openWithItems(input),
    htmlPreview: (input) => host.htmlPreview(input),
    writeFile: (input) => host.writeFile(input),
    saveTask: (input) => host.saveTask(input),
    answer: (input) => host.answer(input),
    defaults: (input) => host.defaults(input),
    setLimits: (input) => host.setLimits(input),
    refresh: (input) => host.refresh(input),
    visit: (input) => host.visit(input),
    brief: (input) => host.brief(input),
    confirm: (input) => host.confirm(input),
    saveRule: (input) => host.saveRule(input),
    answerRule: (input) => host.answerRule(input),
  };
}

/**
 * Routes `plugin-call` to plugin hosts. Input is parsed with the method's bridge
 * schema before a host sees it, and results are checked before they leave the backend.
 */
export class HostPlugins {
  readonly #revisions: Partial<Record<PluginId, number>> = {};
  readonly #handlers: { [P in PluginId]: Handlers<P> };
  /** Campaigns: their records, workspace files and tasks. */
  readonly campaigns: HostCampaigns;

  /** Plugins get these ports, with `changed` wrapped per plugin so each counts its own revisions. */
  constructor(ports: PluginHostPorts) {
    this.campaigns = new HostCampaigns({
      ...ports,
      changed: () => {
        this.#revisions.campaigns = (this.#revisions.campaigns ?? 0) + 1;
        ports.changed();
      },
    });
    this.#handlers = { campaigns: campaignsHandlers(this.campaigns) };
  }

  /** One counter per plugin that has written since the application started. */
  revisions(): Partial<Record<PluginId, number>> {
    return { ...this.#revisions };
  }

  async call(call: PluginCall): Promise<unknown> {
    const method = pluginMethodOf(call);
    const handlers: Readonly<Record<string, (input: unknown) => unknown>> = this.#handlers[
      call.plugin
    ] as never;
    const handler = handlers[call.method];
    if (!handler) throw new Error("Unknown method");
    const result = await handler(method.parse(call.input));
    return parseValue(method.result, result);
  }

  /** Typed call for in-process callers such as tests. */
  invoke<P extends PluginId, M extends PluginMethodName<P>>(
    plugin: P,
    method: M,
    input: unknown,
  ): Promise<PluginResult<P, M>> {
    return this.call({ plugin, method, input }) as Promise<PluginResult<P, M>>;
  }
}
