import {
  type FactoryTool,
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
  pluginSwitchable,
  type SpecTool,
} from "../../bridge/index.js";
import type { FactoryBuilds } from "./factory/builds.js";
import { type FactoryAttention, HostFactory } from "./factory/host.js";
import { FactoryLineGates, type SpecStepWriter } from "./factory/line-gates.js";
import { FACTORY_MIGRATIONS } from "./factory/store.js";
import { type FactoryToolScope, FactoryTools } from "./factory/tools.js";
import { HostOpenSpec } from "./openspec/host.js";
import { PAIRING_MIGRATIONS, TaskSpecPairs } from "./pairs.js";
import type { PluginHostPorts } from "./ports.js";
import { HostSpecs, type SpecToolScope } from "./specs/host.js";
import { SPECS_MIGRATIONS } from "./specs/store.js";
import type { PluginMigrations } from "./store.js";
import { HostProjectTasks } from "./tasks/host.js";
import { TASKS_MIGRATIONS } from "./tasks/store.js";

export type { FactoryBuildState, FactoryBuilds } from "./factory/builds.js";
export type { FactoryAttention } from "./factory/host.js";
export type { FactoryToolScope } from "./factory/tools.js";
export type { PluginHostPorts, PluginProjectIdentity } from "./ports.js";
export { readProjectText } from "./project-text.js";
export type { SpecToolScope } from "./specs/host.js";
export { specStore } from "./specs/store.js";
export {
  migratePlugins,
  type PluginMigrations,
  type PluginStore,
  pluginsBehind,
  sqliteStore,
} from "./store.js";
export { projectTaskStore } from "./tasks/store.js";

/** Every plugin's table migrations, applied when a database is opened. */
export const PLUGIN_MIGRATIONS: readonly PluginMigrations[] = [
  TASKS_MIGRATIONS,
  SPECS_MIGRATIONS,
  FACTORY_MIGRATIONS,
  // Last: it reads and fills the tables of all three.
  PAIRING_MIGRATIONS,
];

type Handlers<P extends PluginId> = {
  [M in PluginMethodName<P>]: (
    input: PluginParsed<P, M>,
  ) => PluginResult<P, M> | Promise<PluginResult<P, M>>;
};

function tasksHandlers(host: HostProjectTasks): Handlers<"tasks"> {
  return {
    list: (input) => host.list(input),
    listAll: (input) => host.listAll(input),
    save: (input) => host.save(input),
    move: (input) => host.move(input),
    reorder: (input) => host.reorder(input),
    delete: (input) => host.delete(input),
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

function specsHandlers(host: HostSpecs): Handlers<"specs"> {
  return {
    list: (input) => host.list(input),
    listAll: (input) => host.listAll(input),
    get: (input) => host.get(input),
    task: (input) => host.task(input),
    approve: (input) => host.approve(input),
    linkRun: (input) => host.linkRun(input),
    ofWorkflow: (input) => host.ofWorkflow(input),
    addContext: (input) => host.addContext(input),
    updateContext: (input) => host.updateContext(input),
    refreshContext: (input) => host.refreshContext(input),
    removeContext: (input) => host.removeContext(input),
    delete: (input) => host.delete(input),
  };
}

function factoryHandlers(host: HostFactory): Handlers<"factory"> {
  return {
    get: (input) => host.get(input),
    listAll: (input) => host.listAll(input),
    setEnabled: (input) => host.setEnabled(input),
    saveSettings: (input) => host.saveSettings(input),
    queue: (input) => host.queue(input),
    resume: (input) => host.resume(input),
    pullNow: (input) => host.pullNow(input),
    reviewStream: (input) => host.reviewStream(input),
    tokens: (input) => host.tokens(input),
    specTokens: (input) => host.specTokens(input),
    line: (input) => host.line(input),
    saveLine: (input) => host.saveLine(input),
    advance: (input) => host.advance(input),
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
 * Routes `plugin-call` to plugin hosts. Input is parsed with the method's bridge
 * schema before a host sees it, and results are checked before they leave the backend.
 */
export class HostPlugins {
  readonly #revisions: Partial<Record<PluginId, number>> = {};
  readonly #handlers: { [P in PluginId]: Handlers<P> };
  readonly #specs: HostSpecs;
  readonly #tasks: HostProjectTasks;
  readonly #factory: HostFactory;
  readonly #factoryTools: FactoryTools;
  #builds: FactoryBuilds | undefined;
  #writer: SpecStepWriter | undefined;
  /** Runs the Factory's next check now; the gateway attaches it once its loop runs. */
  #wake: (() => void) | undefined;
  readonly #lineGates: FactoryLineGates;
  readonly #switches: PluginSwitchesStore;
  readonly #changed: () => void;
  readonly #project: PluginHostPorts["project"];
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
    this.#project = ports.project;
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
    const tasks = scoped("tasks");
    const specs = scoped("specs");
    const factory = new HostFactory(
      scoped("factory"),
      { tasks: () => tasks.changed(), opened: () => ports.changed() },
      () => this.#builds,
      () => this.#wake?.(),
    );
    this.#factory = factory;
    // A task and its spec are made, moved and removed together whichever plugins are on;
    // only stopping a build needs the Factory.
    const pairs = new TaskSpecPairs(
      () => ports.storage(),
      { tasks: () => tasks.changed(), specs: () => specs.changed() },
      (_project, item) => factory.stopWork(item),
    );
    this.#specs = new HostSpecs(specs, pairs);
    this.#tasks = new HostProjectTasks(tasks, pairs, {
      release: (project, taskId, note) => factory.release(project, taskId, note),
    });
    this.#lineGates = new FactoryLineGates({
      ports: scoped("factory"),
      factory,
      specs: this.#specs,
      writer: () => this.#writer,
    });
    this.#factoryTools = new FactoryTools({
      ports,
      factory,
      specs: this.#specs,
      tasks: this.#tasks,
    });
    this.#handlers = {
      tasks: tasksHandlers(this.#tasks),
      openspec: openSpecHandlers(scoped("openspec")),
      specs: specsHandlers(this.#specs),
      factory: factoryHandlers(factory),
    };
  }

  /**
   * The canonical folder of a project a plugin page names, checked as plugin requests are: a
   * known project by its stored ID, with the database epoch.
   * A spec's plan uses it to run its workflow in the spec's project (#613).
   */
  projectFolder(identity: Parameters<PluginHostPorts["project"]>[0]): string {
    return this.#project(identity);
  }

  /** The gateway provides the workflows the Factory builds with once they exist. */
  attachFactoryBuilds(builds: FactoryBuilds): void {
    this.#builds = builds;
  }

  /** The gateway provides Relay, which writes a spec's steps for the line's system gates. */
  attachSpecWriter(writer: SpecStepWriter): void {
    this.#writer = writer;
  }

  /** The gateway's way to run the Factory's next check now, for a person's play. */
  attachFactoryWake(wake: () => void): void {
    this.#wake = wake;
  }

  /**
   * One Factory step for each open project, against the database of `databaseEpoch`, then each
   * manual run is followed. Factory and Projects are always on.
   */
  async factoryTick(loadedPaths: readonly string[], databaseEpoch?: number): Promise<void> {
    await this.#factory.tick(loadedPaths, databaseEpoch);
    // The line's system gates on the stages a spec is written, approved and queued in.
    await this.#lineGates.step(loadedPaths, databaseEpoch);
    const builds = this.#builds;
    if (builds)
      await this.#tasks.followRuns((workflowId) => builds.state(workflowId), databaseEpoch);
  }

  /**
   * The Debugger's repair for a spec in Needs attention: queue it again at the revision a person
   * approved (SEC-2.3.2). Resolves with the reason when it may not be queued again.
   */
  factoryRequeue(specId: string, databaseEpoch: number | undefined): Promise<string | undefined> {
    return this.#factory.requeue(specId, databaseEpoch);
  }

  /** Every spec in the Factory's Needs attention, for the Inbox; throws without a database. */
  factoryAttention(): FactoryAttention[] {
    return this.#factory.needingAttention();
  }

  /** Every spec whose Factory build waits on a question; throws without a database. */
  factoryWaiting(): FactoryAttention[] {
    return this.#factory.waitingOnQuestion();
  }

  /** Changes when the open projects do, which can change `factoryWaiting` with no write. */
  factoryOpenedRevision(): number {
    return this.#factory.openedRevision();
  }

  /** One counter per plugin that has written since the application started. */
  revisions(): Partial<Record<PluginId, number>> {
    return { ...this.#revisions };
  }

  /** Whether each plugin is on, for the snapshot and Settings → Plugins. */
  states(): Record<PluginId, boolean> {
    return pluginStates(this.#saved);
  }

  /**
   * Saves a Settings → Plugins switch. Projects, Specs and Factory are always on: turning one on
   * does nothing, and turning one off is refused.
   */
  setEnabled({ plugin, enabled }: PluginEnabled): Promise<void> {
    if (!pluginSwitchable(plugin)) {
      if (enabled) return Promise.resolve();
      const label = PLUGINS.find((entry) => entry.id === plugin)?.label ?? plugin;
      return Promise.reject(new Error(`Could not turn off ${label}. It is part of Code60.`));
    }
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

  /**
   * A project chat's spec tool call (Specs plugin). The chat names no project: `scope` is
   * the chat's own project and the database epoch it runs against.
   */
  async specTool(name: SpecTool, args: unknown, scope: SpecToolScope): Promise<unknown> {
    return this.#specs.tool(name, args, scope);
  }

  /**
   * The built-in Relay's Factory tool call (SEC-2.3.9), in the known project `scope` names. Only
   * the built-in Relay is offered these tools; the caller refuses everyone else.
   */
  async factoryTool(name: FactoryTool, args: unknown, scope: FactoryToolScope): Promise<unknown> {
    return this.#factoryTools.call(name, args, scope);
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
