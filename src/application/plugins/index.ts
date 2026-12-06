import {
  PLUGINS,
  type PluginCall,
  type PluginEnabled,
  type PluginId,
  type PluginMethodName,
  type PluginParsed,
  type PluginResult,
  type PluginSwitches,
  parseValue,
  pluginMethodOf,
  pluginStates,
} from "../../bridge/index.js";
import { HostOpenSpec } from "./openspec/host.js";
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
    saveColumn: (input) => host.saveColumn(input),
    placeColumn: (input) => host.placeColumn(input),
    deleteColumn: (input) => host.deleteColumn(input),
  };
}

function openSpecHandlers(ports: PluginHostPorts): Handlers<"openspec"> {
  const host = new HostOpenSpec(ports);
  return {
    overview: (input) => host.overview(input),
    change: (input) => host.change(input),
    spec: (input) => host.spec(input),
    cli: () => host.cli(),
    validate: (input) => host.validate(input),
    archive: (input) => host.archive(input),
    create: (input) => host.create(input),
  };
}

/** Where Settings → Plugins choices are kept (the desktop preferences, not a database). */
export interface PluginSwitchesStore {
  read(): Promise<PluginSwitches>;
  write(switches: PluginSwitches): Promise<void>;
}

/** Switches kept in the desktop preferences; saving fails when the preferences cannot be written. */
export function preferenceSwitches(preferences: {
  plugins?(): Promise<PluginSwitches>;
  setPlugins?(switches: PluginSwitches): Promise<void>;
}): PluginSwitchesStore {
  return {
    read: async () => (await preferences.plugins?.()) ?? {},
    write: async (switches) => {
      if (!preferences.setPlugins) throw new Error("Plugin settings cannot be saved");
      await preferences.setPlugins(switches);
    },
  };
}

/**
 * Routes `plugin-call` to plugin hosts (KB-ARCH-016). Input is parsed with the method's bridge
 * schema before a host sees it, and results are checked before they leave the backend.
 */
export class HostPlugins {
  readonly #revisions: Partial<Record<PluginId, number>> = {};
  readonly #handlers: { [P in PluginId]: Handlers<P> };
  readonly #switches: PluginSwitchesStore;
  readonly #changed: () => void;
  #saved: PluginSwitches = {};
  /** Settles once saved switches are read; calls wait for it so a switched-off plugin never runs. */
  readonly #loaded: Promise<void>;
  /** Switch writes run one at a time so two quick changes cannot lose each other. */
  #writes: Promise<void> = Promise.resolve();

  /**
   * `switches` stays with this class; plugins get the other ports, with `changed` wrapped per
   * plugin so each plugin counts its own revisions.
   */
  constructor({ switches, ...ports }: PluginHostPorts & { switches: PluginSwitchesStore }) {
    this.#switches = switches;
    this.#changed = () => ports.changed();
    // Unreadable preferences leave every plugin at its default; Settings shows the same state.
    this.#loaded = switches.read().then(
      (saved) => {
        this.#saved = saved;
        ports.changed();
      },
      () => undefined,
    );
    const scoped = (plugin: PluginId): PluginHostPorts => ({
      ...ports,
      changed: () => {
        this.#revisions[plugin] = (this.#revisions[plugin] ?? 0) + 1;
        ports.changed();
      },
    });
    this.#handlers = {
      tasks: tasksHandlers(scoped("tasks")),
      openspec: openSpecHandlers(scoped("openspec")),
    };
  }

  /** One counter per plugin that has written since the application started. */
  revisions(): Partial<Record<PluginId, number>> {
    return { ...this.#revisions };
  }

  /** Whether each plugin is on, for the snapshot and Settings → Plugins. */
  states(): Record<PluginId, boolean> {
    return pluginStates(this.#saved);
  }

  setEnabled({ plugin, enabled }: PluginEnabled): Promise<void> {
    const write = this.#writes.then(async () => {
      await this.#loaded;
      const next = { ...this.#saved, [plugin]: enabled };
      await this.#switches.write(next);
      this.#saved = next;
      this.#changed();
    });
    this.#writes = write.catch(() => undefined);
    return write;
  }

  async call(call: PluginCall): Promise<unknown> {
    await this.#loaded;
    if (!this.states()[call.plugin]) {
      const label = PLUGINS.find((plugin) => plugin.id === call.plugin)?.label ?? call.plugin;
      throw new Error(`${label} is turned off. Turn it on in Settings → Plugins.`);
    }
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
