import { randomUUID } from "node:crypto";
import {
  type Command,
  DEFAULT_PROMPT_TEMPLATES,
  type DeleteCommand,
  type PromptId,
  type PromptTemplates,
  parseDeleteCommand,
  parsePromptTemplateId,
  parseRunSettings,
  parseSaveCommand,
  parseSaveConfiguration,
  parseSavePromptTemplate,
  type RunConfiguration,
  type RunSettings,
  type SaveCommand,
  type SaveConfiguration,
  type SavePromptTemplate,
} from "../bridge/index.js";
import type { Config, CoreDeps } from "../core/index.js";
import type { DesktopDialogs } from "./controller.js";
import type { Projects } from "./host-project-state.js";
import type { ProjectDatabase } from "./projects.js";
import { promptStates } from "./prompt-templates.js";
import type { ScopedPoller } from "./scoped-poller.js";

/** What the saved library reads from the application host that owns it. */
export interface HostLibraryPorts {
  clock: CoreDeps["clock"];
  dialogs: DesktopDialogs;
  projects: Projects;
  poller: Pick<ScopedPoller, "poll">;
  requireDatabase(): ProjectDatabase;
  /** Serialized, epoch-checked database write. */
  databaseWrite<T>(epoch: number | undefined, operation: () => Promise<T>): Promise<T>;
  /** Reloads config.json and keeps only enabled providers. */
  enabledConfig(): Promise<Config>;
  requireEnabled(provider: string): void;
  config(): Config | undefined;
  /** Reads saved template edits, recording skipped ones as warnings. */
  readPrompts(database: ProjectDatabase): Partial<PromptTemplates>;
  configurations(): RunConfiguration[];
  setConfigurations(value: RunConfiguration[]): void;
  setCommands(value: Command[]): void;
  savedPrompts(): Partial<PromptTemplates>;
  setSavedPrompts(value: Partial<PromptTemplates>): void;
  /** Publishes a new snapshot. */
  changed(): void;
}

/** Run configurations, reusable commands and prompt template edits saved in the database. */
export class HostLibrary {
  constructor(private readonly ports: HostLibraryPorts) {}

  saveConfiguration(request: SaveConfiguration, databaseEpoch?: number): Promise<void> {
    request = parseSaveConfiguration(request);
    return this.ports.databaseWrite(databaseEpoch, async () => {
      const database = this.ports.requireDatabase();
      const existing = request.id
        ? this.ports.configurations().find((entry) => entry.id === request.id)
        : undefined;
      if (request.id && !existing) throw new Error("Unknown run configuration");
      // A launch ID is unique across open projects, so the launch names its own project.
      const launchId = request.launchId;
      const launch = launchId
        ? this.ports.projects
            .all()
            .map((owner) => owner.state.launches.get(launchId))
            .find((entry) => entry !== undefined)
        : undefined;
      if (request.launchId && !launch) throw new Error("This launch is no longer available");
      if (launch?.saved) throw new Error("This launch was already saved as a run configuration");
      const settings = parseRunSettings(launch?.settings ?? request.settings);
      const config = await this.ports.enabledConfig();
      for (const name of settings.agents) this.ports.requireEnabled(name);
      if (!launch) {
        for (const name of settings.agents) {
          if (!Object.hasOwn(config.agents, name)) throw new Error(`Unavailable provider: ${name}`);
        }
      }
      const resolved: RunSettings = {
        ...settings,
        parallel:
          settings.parallel ?? String(settings.agents.length === 1 ? 1 : config.maxParallel),
        turnTimeout: settings.turnTimeout ?? config.turnTimeout,
      };
      database.saveConfiguration({
        id: existing?.id ?? randomUUID(),
        name: request.name,
        settings: resolved,
        uses: existing?.uses ?? (launch ? 1 : 0),
        lastUsed: existing?.lastUsed ?? launch?.at ?? null,
      });
      if (launch) launch.saved = true;
      this.ports.setConfigurations(database.configurations());
      void this.ports.poller.poll("configurations", "change").catch(() => {});
      this.ports.changed();
    });
  }

  deleteConfiguration(id: string, databaseEpoch?: number): Promise<boolean> {
    return this.ports.databaseWrite(databaseEpoch, async () => {
      const database = this.ports.requireDatabase();
      const entry = this.ports.configurations().find((item) => item.id === id);
      if (!entry) throw new Error("Unknown run configuration");
      if (
        !(await this.ports.dialogs.confirm(
          "delete-configuration",
          `Delete "${entry.name}"? Existing sessions are not affected.`,
        ))
      )
        return false;
      database.deleteConfiguration(id);
      this.ports.setConfigurations(database.configurations());
      void this.ports.poller.poll("configurations", "change").catch(() => {});
      this.ports.changed();
      return true;
    });
  }

  async saveCommand(value: SaveCommand, databaseEpoch?: number): Promise<void> {
    const request = parseSaveCommand(value);
    return this.ports.databaseWrite(databaseEpoch, async () => {
      this.storeCommand(request);
    });
  }

  /** Caller owns the action queue. MCP passes validated create-only fields. */
  storeCommand(request: ReturnType<typeof parseSaveCommand>): Command {
    const database = this.ports.requireDatabase();
    const previous = request.id
      ? database.commands().find((entry) => entry.id === request.id)
      : undefined;
    if (request.id && !previous) throw new Error("This command no longer exists");
    const at = this.ports.clock.now().toISOString();
    const command = {
      ...request,
      id: request.id ?? randomUUID(),
      createdAt: previous?.createdAt ?? at,
      updatedAt: at,
    };
    database.saveCommand(command);
    this.ports.setCommands(database.commands());
    this.ports.changed();
    return command;
  }

  async deleteCommand(request: DeleteCommand, databaseEpoch?: number): Promise<boolean> {
    request = parseDeleteCommand(request);
    return this.ports.databaseWrite(databaseEpoch, async () => {
      const database = this.ports.requireDatabase();
      const entry = database.commands().find((entry) => entry.id === request.id);
      if (!entry) throw new Error("This command no longer exists");
      if (
        !(await this.ports.dialogs.confirm(
          "delete-command",
          `Delete /${entry.name}? This cannot be undone.`,
        ))
      )
        return false;
      database.deleteCommand(request.id);
      this.ports.setCommands(database.commands());
      this.ports.changed();
      return true;
    });
  }

  /** Saves a template edit for future orchestration turns or handoffs. */
  async savePromptTemplate(request: SavePromptTemplate, databaseEpoch?: number): Promise<void> {
    request = parseSavePromptTemplate(request);
    return this.ports.databaseWrite(databaseEpoch, async () => {
      const database = this.ports.requireDatabase();
      database.savePromptTemplate(
        request.id,
        request.template,
        this.ports.clock.now().toISOString(),
      );
      this.ports.setSavedPrompts(this.ports.readPrompts(database));
      this.ports.changed();
    });
  }

  /** Removes a saved template edit after confirmation. Resolves false when declined. */
  async resetPromptTemplate(id: PromptId, databaseEpoch?: number): Promise<boolean> {
    id = parsePromptTemplateId(id);
    return this.ports.databaseWrite(databaseEpoch, async () => {
      const database = this.ports.requireDatabase();
      if (this.ports.savedPrompts()[id] === undefined) return true;
      const restores =
        promptStates(this.ports.config()?.prompts ?? DEFAULT_PROMPT_TEMPLATES, {}).find(
          (state) => state.id === id,
        )?.fallbackSource === "config"
          ? "the template from config.json"
          : "the built-in template";
      if (
        !(await this.ports.dialogs.confirm(
          "reset-prompt",
          `Remove the saved ${id} edit from ${database.path}? Future uses of this template use ${restores}. Turns already in progress are not affected.`,
        ))
      )
        return false;
      database.deletePromptTemplate(id);
      this.ports.setSavedPrompts(this.ports.readPrompts(database));
      this.ports.changed();
      return true;
    });
  }
}
