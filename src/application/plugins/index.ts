import {
  type PluginCall,
  type PluginId,
  type PluginMethodName,
  type PluginParsed,
  type PluginResult,
  parseValue,
  pluginMethodOf,
} from "../../bridge/index.js";
import type { PluginHostPorts } from "./ports.js";
import type { PluginMigrations } from "./store.js";
import { HostProjectTasks } from "./tasks/host.js";
import { TASKS_MIGRATIONS } from "./tasks/store.js";

export type { PluginHostPorts, PluginProjectIdentity } from "./ports.js";
export {
  migratePlugins,
  type PluginMigrations,
  type PluginStore,
  pluginsBehind,
  sqliteStore,
} from "./store.js";
export { projectTaskStore } from "./tasks/store.js";

/** Every plugin's table migrations, applied when a database is opened. */
export const PLUGIN_MIGRATIONS: readonly PluginMigrations[] = [TASKS_MIGRATIONS];

type Handlers<P extends PluginId> = {
  [M in PluginMethodName<P>]: (
    input: PluginParsed<P, M>,
  ) => PluginResult<P, M> | Promise<PluginResult<P, M>>;
};

function tasksHandlers(ports: PluginHostPorts): Handlers<"tasks"> {
  const host = new HostProjectTasks(ports);
  return {
    list: (input) => host.list(input),
    save: (input) => host.save(input),
    place: (input) => host.place(input),
    delete: (input) => host.delete(input),
  };
}

/**
 * Routes `plugin-call` to plugin hosts (KB-ARCH-015). Input is parsed with the method's bridge
 * schema before a host sees it, and results are checked before they leave the backend.
 */
export class HostPlugins {
  readonly #revisions: Partial<Record<PluginId, number>> = {};
  readonly #handlers: { [P in PluginId]: Handlers<P> };

  /** `ports.changed` is wrapped per plugin so each plugin counts its own revisions. */
  constructor(ports: PluginHostPorts) {
    const scoped = (plugin: PluginId): PluginHostPorts => ({
      ...ports,
      changed: () => {
        this.#revisions[plugin] = (this.#revisions[plugin] ?? 0) + 1;
        ports.changed();
      },
    });
    this.#handlers = { tasks: tasksHandlers(scoped("tasks")) };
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
