import { basename } from "node:path";
import type {
  Command,
  FileContext,
  OrchestrationProvider,
  PollKey,
  PollSettingsPatch,
  PollVisibility,
  PromptTemplates,
  RunConfiguration,
} from "../bridge/index.js";
import {
  type ProjectRequestIdentity,
  parseFileContext,
  parsePollKeys,
  parsePollSettings,
  parsePollVisibility,
} from "../bridge/index.js";
import {
  type Config,
  type CoreDeps,
  commandDeps,
  listRuns,
  listWorktrees as readWorktrees,
  type Workspace,
} from "../core/index.js";
import { samePath } from "../platform/index.js";
import { readFiles } from "./files.js";
import type { HostChats } from "./host-chats.js";
import type { HostMemoryExtraction } from "./host-memory-extraction.js";
import type { Projects } from "./host-project-state.js";
import type { HostProviders } from "./host-providers.js";
import type { HostSearch } from "./host-search.js";
import type { DesktopPreferences } from "./preferences.js";
import type { ProjectDatabase } from "./projects.js";
import type { RelayFiles } from "./relay-files.js";
import type { PollOwner, ScopedPoller } from "./scoped-poller.js";

/** What polling and file contexts read from the application host that owns them. */
export interface HostPollingPorts {
  deps: CoreDeps;
  preferences: DesktopPreferences;
  projects: Projects;
  poller: ScopedPoller;
  relayFiles: RelayFiles;
  providers: HostProviders;
  memoryExtractions: HostMemoryExtraction;
  search: HostSearch;
  chats: HostChats;
  /** True when the application-owned Relay runtime is present. */
  relayMode(): boolean;
  hasActiveWork(): boolean;
  /** True while the current project has a live batch. */
  active(): boolean;
  readonly database: ProjectDatabase | undefined;
  requireDatabase(): ProjectDatabase;
  /** Checks the database epoch a request captured. */
  assertDatabaseRequest(epoch: number | undefined): number;
  requireWorkspace(): Workspace;
  readConfig(): Promise<Config>;
  config(): Config | undefined;
  setConfig(config: Config): Promise<void>;
  orchestration(): OrchestrationProvider;
  setOrchestration(value: OrchestrationProvider): void;
  /** Reads saved template edits, recording skipped ones as warnings. */
  readPrompts(database: ProjectDatabase): Partial<PromptTemplates>;
  configurations(): RunConfiguration[];
  setConfigurations(value: RunConfiguration[]): void;
  commands(): Command[];
  setCommands(value: Command[]): void;
  savedPrompts(): Partial<PromptTemplates>;
  setSavedPrompts(value: Partial<PromptTemplates>): void;
  /** Serializes with every other lifecycle action. */
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Publishes a new snapshot. */
  changed(): void;
}

/** Repeated external reads (history, config, configurations, worktrees, files) and file contexts. */
export class HostPolling {
  constructor(private readonly ports: HostPollingPorts) {}

  pollOverrides: PollSettingsPatch = {};

  visibility: PollVisibility = { visible: false, worktrees: false, files: false };

  pollOwner(key: PollKey): PollOwner {
    if (key === "config") {
      return {
        scope: { kind: "application", id: "configuration" },
        keys: ["config"],
        alive: () => true,
        active: () => this.ports.hasActiveWork(),
        visible: () => true,
        available: () => true,
        read: (source, current) =>
          this.ports.projects.run(this.ports.projects.fallback, () =>
            this.readSource(source, current),
          ),
      };
    }
    if (key === "configurations") {
      const database = this.ports.database;
      const epoch = this.ports.projects.databaseEpoch;
      return {
        scope: { kind: "database", id: String(epoch) },
        keys: ["configurations"],
        alive: () =>
          database === this.ports.database && epoch === this.ports.projects.databaseEpoch,
        active: () => this.ports.hasActiveWork(),
        visible: () => true,
        available: () => database !== undefined,
        read: (source, current) =>
          this.ports.projects.run(this.ports.projects.fallback, () =>
            this.readSource(source, current),
          ),
      };
    }
    // Polling follows the view: the scoped project, or outside a scope the project shown.
    const owner = this.ports.projects.scopeOrSelected;
    return {
      scope: { kind: "target", id: owner.id },
      keys: ["history", "worktrees", "files"],
      alive: () => !owner.closed && owner.epoch === this.ports.projects.databaseEpoch,
      active: () => [...owner.state.batches.values()].some((batch) => batch.active),
      visible: () => owner === this.ports.projects.selected,
      available: (source) =>
        source === "files" ? owner.state.fileContext !== null : owner.state.workspace !== undefined,
      read: (source, current) =>
        this.ports.projects.run(owner, () => this.readSource(source, current)),
    };
  }

  private async readSource(key: PollKey, current: () => boolean): Promise<void> {
    if (key === "files") {
      const context = this.ports.projects.current.state.fileContext;
      if (!context) return;
      await this.validateFileRoot(context);
      const files = await readFiles(
        context,
        () => current() && this.ports.projects.current.state.fileContext === context,
      );
      if (current() && this.ports.projects.current.state.fileContext === context)
        this.ports.projects.current.state.files = files;
      return;
    }
    if (key === "worktrees") {
      const workspace = this.ports.requireWorkspace();
      const owner = this.ports.projects.current;
      const visible = () =>
        current() &&
        owner === this.ports.projects.selected &&
        this.visibility.visible &&
        this.visibility.worktrees;
      const worktrees = await readWorktrees(this.ports.deps, workspace, {
        sizes: visible(),
        current: visible,
      });
      if (current() && this.ports.projects.current.state.workspace === workspace) {
        this.ports.projects.current.state.worktrees = {
          repository: workspace.repo ? basename(workspace.repo.topLevel) : null,
          worktrees,
        };
      }
      return;
    }
    if (key === "history") {
      const workspace = this.ports.requireWorkspace();
      const history = await listRuns(commandDeps(this.ports.deps, workspace));
      if (current() && this.ports.projects.current.state.workspace === workspace) {
        this.ports.projects.current.state.history = history;
        const records = new Map(history.map(({ record }) => [record.id, record]));
        // An overlapping read may predate completion. Retain terminal views until history agrees.
        for (const [batch, state] of this.ports.projects.current.state.batches) {
          if (
            !state.active &&
            batch.runs().every((view) => {
              const record = records.get(view.id);
              return (
                record?.status === view.status &&
                record.turns === view.turns &&
                record.reason === view.reason &&
                record.lastStopReason === view.lastStopReason
              );
            })
          )
            this.ports.projects.current.state.batches.delete(batch);
        }
      }
      return;
    }
    await this.ports.exclusive(async () => {
      if (!current()) return;
      if (key === "config") {
        const config = await this.ports.readConfig();
        if (current()) {
          const provider = this.ports.orchestration().provider;
          if (
            provider &&
            JSON.stringify(this.ports.config()?.agents[provider]) !==
              JSON.stringify(config.agents[provider])
          ) {
            await this.ports.providers.cancelOrchestrationTest();
            await this.ports.memoryExtractions.stopAllMemoryExtractions();
            await this.ports.search.cancelSearchSummary();
            this.ports.setOrchestration({
              ...this.ports.orchestration(),
              connection: "idle",
              error: null,
            });
          }
          await this.ports.setConfig(config);
          await this.ports.chats.syncOrchestrationChat();
        }
      } else {
        const database = this.ports.requireDatabase();
        this.ports.setConfigurations(database.configurations());
        this.ports.setSavedPrompts(this.ports.readPrompts(database));
        this.ports.setCommands(database.commands());
      }
    });
  }

  async validateFileRoot(context: FileContext): Promise<void> {
    const workspace = this.ports.requireWorkspace();
    if (!(await samePath(context.project, workspace.dir)))
      throw new Error("The open project has changed.");
    if (await samePath(context.root, workspace.dir)) return;
    for (const worktree of this.ports.projects.current.state.worktrees?.worktrees ?? []) {
      if (await samePath(worktree.path, context.root)) return;
    }
    throw new Error("This file root is not in the open project.");
  }

  async setFileContext(value: FileContext | null): Promise<void> {
    const context = parseFileContext(value);
    if (this.ports.relayMode() && context && context.projectId === undefined)
      throw new Error("File context requires the project instance and database epoch");
    // Only clearing the file view may omit the project: it clears the view that is shown.
    const owner = context?.projectId
      ? this.ports.projects.byId(context.projectId)
      : this.ports.projects.scopeOrSelected;
    if (context?.databaseEpoch !== undefined && context.databaseEpoch !== owner.epoch)
      throw new Error("The file context database changed");
    return this.ports.projects.run(owner, async () => {
      this.ports.projects.assertCurrent(owner);
      if (this.ports.relayMode() && context === null && this.ports.projects.current.state.workspace)
        throw new Error("Deactivate a file context using its project identity");
      if (
        this.ports.relayMode() &&
        context?.active !== false &&
        owner !== this.ports.projects.selected
      )
        throw new Error("This project file view is inactive");
      const workspace = this.ports.projects.current.state.workspace;
      if (context) await this.validateFileRoot(context);
      this.ports.projects.assertCurrent(owner);
      if (this.ports.projects.current.state.workspace !== workspace)
        throw new Error("The open project has changed.");
      if (
        this.ports.relayMode() &&
        context?.active !== false &&
        owner !== this.ports.projects.selected
      )
        throw new Error("This project file view is inactive");
      const active = context?.active === false ? null : context;
      if (JSON.stringify(active) === JSON.stringify(this.ports.projects.current.state.fileContext))
        return;
      this.ports.projects.current.state.fileContext = active;
      if (
        !active ||
        this.ports.projects.current.state.files?.context.root !== active.root ||
        this.ports.projects.current.state.files.context.project !== active.project
      )
        this.ports.projects.current.state.files = null;
      this.ports.poller.invalidate(["files"]);
      this.ports.changed();
      if (active) await this.ports.poller.poll("files", "change");
    });
  }

  async poll(keys: PollKey[], identity?: ProjectRequestIdentity): Promise<void> {
    keys = parsePollKeys(keys);
    if (identity) {
      if (keys.some((key) => key !== "config"))
        this.ports.assertDatabaseRequest(identity.databaseEpoch);
      if (keys.some((key) => key === "history" || key === "worktrees" || key === "files")) {
        if (this.ports.relayMode() && !identity.projectId)
          throw new Error("This poll needs the current project identity");
        const owner = identity.projectId
          ? this.ports.projects.byId(identity.projectId)
          : this.ports.projects.implied("This poll needs the current project identity");
        this.ports.projects.assertCurrent(owner);
        if (identity.databaseEpoch !== undefined && identity.databaseEpoch !== owner.epoch)
          throw new Error("The polling database changed");
        return this.ports.projects.run(owner, () => this.poll(keys));
      }
    }
    const results = await Promise.allSettled(keys.map((key) => this.ports.poller.poll(key)));
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }

  setPollSettings(patch: PollSettingsPatch): Promise<void> {
    patch = parsePollSettings(patch);
    return this.ports.exclusive(async () => {
      // Persist only explicit overrides so built-in defaults can change later.
      const overrides = { ...this.pollOverrides };
      for (const [key, setting] of Object.entries(patch)) {
        if (setting === null) delete overrides[key as PollKey];
        else overrides[key as PollKey] = setting;
      }
      await this.ports.preferences.setPolling?.(overrides);
      this.pollOverrides = overrides;
      this.ports.poller.configure(patch);
      this.ports.relayFiles.configure(patch);
    });
  }

  setPollingPaused(paused: boolean): void {
    if (typeof paused !== "boolean") throw new Error("Expected a boolean");
    this.ports.poller.pause(paused);
    this.ports.relayFiles.pause(paused);
  }

  setVisibility(visibility: PollVisibility): void {
    visibility = parsePollVisibility(visibility);
    this.visibility = visibility;
    this.ports.poller.context(this.ports.active(), visibility);
    this.ports.relayFiles.visibility(visibility);
  }
}
