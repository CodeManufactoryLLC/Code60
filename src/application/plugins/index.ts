import {
  type FactoryTool,
  type PluginCall,
  type PluginId,
  type PluginMethodName,
  type PluginParsed,
  type PluginResult,
  parseValue,
  pluginMethodOf,
  type SpecTool,
} from "../../bridge/index.js";
import { AGENT_MESSAGES_MIGRATIONS } from "./agent-messages.js";
import type { FactoryBuilds } from "./factory/builds.js";
import {
  type FactoryAttention,
  type FactoryAttentionEscalation,
  type FactoryNotices,
  HostFactory,
} from "./factory/host.js";
import { FactoryLineGates, type SpecStepWriter } from "./factory/line-gates.js";
import { FACTORY_MIGRATIONS } from "./factory/store.js";
import { type FactoryToolScope, FactoryTools } from "./factory/tools.js";
import { PAIRING_MIGRATIONS, TaskSpecPairs } from "./pairs.js";
import type { PluginHostPorts } from "./ports.js";
import { HostSpecs, type SpecToolScope } from "./specs/host.js";
import { SPECS_MIGRATIONS } from "./specs/store.js";
import type { PluginMigrations } from "./store.js";
import { HostProjectTasks } from "./tasks/host.js";
import { TASKS_MIGRATIONS } from "./tasks/store.js";
import { HostWorkstreams } from "./workstreams/host.js";
import { WORKSTREAMS_MIGRATIONS } from "./workstreams/store.js";

export {
  type AgentMessageRecord,
  type AgentMessageStore,
  agentMessageStore,
} from "./agent-messages.js";
export type { FactoryBuildState, FactoryBuilds } from "./factory/builds.js";
export type { FactoryAttention, FactoryAttentionEscalation } from "./factory/host.js";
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
export type { WorkstreamDelivery } from "./workstreams/delivery.js";
export type { HostWorkstreams, WorkstreamChats } from "./workstreams/host.js";

/** Every plugin's table migrations, applied when a database is opened. */
export const PLUGIN_MIGRATIONS: readonly PluginMigrations[] = [
  TASKS_MIGRATIONS,
  SPECS_MIGRATIONS,
  FACTORY_MIGRATIONS,
  AGENT_MESSAGES_MIGRATIONS,
  WORKSTREAMS_MIGRATIONS,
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

function specsHandlers(host: HostSpecs, factory: HostFactory): Handlers<"specs"> {
  return {
    list: (input) => host.list(input),
    listAll: (input) => host.listAll(input),
    get: (input) => host.get(input),
    files: (input) => host.files(input),
    reveal: (input) => host.reveal(input),
    task: (input) => host.task(input),
    decideAmendment: (input) => factory.decideAmendment(input),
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
    get: (input) => host.show(input),
    listAll: (input) => host.listAll(input),
    setEnabled: (input) => host.setEnabled(input),
    saveSettings: (input) => host.saveSettings(input),
    modelOptions: (input) => host.modelOptions(input),
    queue: (input) => host.queue(input),
    resume: (input) => host.resume(input),
    pullNow: (input) => host.pullNow(input),
    reviewStream: (input) => host.reviewStream(input),
    workingAgents: (input) => host.workingAgents(input),
    tokens: (input) => host.tokens(input),
    specTokens: (input) => host.specTokens(input),
    line: (input) => host.line(input),
    saveLine: (input) => host.saveLine(input),
    advance: (input) => host.advance(input),
  };
}

function workstreamsHandlers(host: HostWorkstreams): Handlers<"workstreams"> {
  return {
    listAll: (input) => host.listAll(input),
    create: (input) => host.create(input),
    rename: (input) => host.rename(input),
    archive: (input) => host.archive(input),
    files: (input) => host.files(input),
    readFile: (input) => host.readFile(input),
    writeFile: (input) => host.writeFile(input),
    saveTask: (input) => host.saveTask(input),
    answer: (input) => host.answer(input),
    defaults: (input) => host.defaults(input),
    setLimits: (input) => host.setLimits(input),
    refresh: (input) => host.refresh(input),
    confirm: (input) => host.confirm(input),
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
  /** Workstreams: their records, workspace files and tasks. */
  readonly workstreams: HostWorkstreams;
  #builds: FactoryBuilds | undefined;
  #writer: SpecStepWriter | undefined;
  #specMoved: FactoryNotices["moved"];
  /** Runs the Factory's next check now; the gateway attaches it once its loop runs. */
  #wake: (() => void) | undefined;
  readonly #lineGates: FactoryLineGates;

  /** Plugins get these ports, with `changed` wrapped per plugin so each counts its own revisions. */
  constructor(ports: PluginHostPorts) {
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
      {
        tasks: () => tasks.changed(),
        specs: () => specs.changed(),
        opened: () => ports.changed(),
        moved: (...move) => this.#specMoved?.(...move),
      },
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
    this.workstreams = new HostWorkstreams(scoped("workstreams"));
    this.#handlers = {
      tasks: tasksHandlers(this.#tasks),
      specs: specsHandlers(this.#specs, factory),
      factory: factoryHandlers(factory),
      workstreams: workstreamsHandlers(this.workstreams),
    };
  }

  /** The gateway provides the workflows the Factory builds with once they exist. */
  attachFactoryBuilds(builds: FactoryBuilds): void {
    this.#builds = builds;
  }

  /** The gateway provides Relay, which writes a spec's steps for the line's system gates. */
  attachSpecWriter(writer: SpecStepWriter): void {
    this.#writer = writer;
  }

  /** Whether a line gate's request to write a spec's step, saved as data, is still wanted. */
  specGateCurrent(ask: Parameters<FactoryLineGates["current"]>[0]): boolean {
    return this.#lineGates.current(ask);
  }

  /** The application host's Work Owners, which hear when the Factory moves their spec. */
  attachSpecChatNotes(moved: NonNullable<FactoryNotices["moved"]>): void {
    this.#specMoved = moved;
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
   * approved (KB-SUB-001). Resolves with the reason when it may not be queued again.
   */
  factoryRequeue(specId: string, databaseEpoch: number | undefined): Promise<string | undefined> {
    return this.#factory.requeue(specId, databaseEpoch);
  }

  /** Every spec in the Factory's Needs attention, for the Inbox; throws without a database. */
  factoryAttention(): FactoryAttention[] {
    return this.#factory.needingAttention();
  }

  /** The Needs attention stops the escalation router follows; throws without a database. */
  factoryEscalations(): FactoryAttentionEscalation[] {
    return this.#factory.attentionEscalations();
  }

  /** Saves a Needs attention stop's escalation on its Factory task; undefined removes it. */
  saveFactoryEscalation(...save: Parameters<HostFactory["saveEscalation"]>): Promise<void> {
    return this.#factory.saveEscalation(...save);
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

  /**
   * A project chat's spec tool call (Specs plugin). The chat names no project: `scope` is
   * the chat's own project and the database epoch it runs against.
   */
  assertBuildScope(scope: SpecToolScope) {
    this.#specs.assertFileScope(scope);
  }

  proposeAmendment(project: string, epoch: number, specId: string, revision: number) {
    return this.#factory.proposeAmendment(project, epoch, specId, revision);
  }

  async specTool(name: SpecTool, args: unknown, scope: SpecToolScope): Promise<unknown> {
    return this.#specs.tool(name, args, scope);
  }

  /**
   * The built-in Relay's Factory tool call, in the known project `scope` names. Only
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
