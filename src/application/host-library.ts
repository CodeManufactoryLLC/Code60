import { randomUUID } from "node:crypto";
import {
  type Command,
  DEFAULT_PROMPT_TEMPLATES,
  type DeleteCommand,
  type PromptId,
  type PromptTemplates,
  parseDeleteCommand,
  parsePromptTemplateId,
  parseSaveCommand,
  parseSavePromptTemplate,
  type SaveCommand,
  type SavePromptTemplate,
} from "../bridge/index.js";
import type { Config, CoreDeps } from "../core/index.js";
import type { DesktopDialogs } from "./controller.js";
import type { ProjectDatabase } from "./projects.js";
import { promptStates } from "./prompt-templates.js";

/** What the saved library reads from the application host that owns it. */
export interface HostLibraryPorts {
  clock: CoreDeps["clock"];
  dialogs: DesktopDialogs;
  requireDatabase(): ProjectDatabase;
  /** Serialized, epoch-checked database write. */
  databaseWrite<T>(epoch: number | undefined, operation: () => Promise<T>): Promise<T>;
  config(): Config | undefined;
  /** Reads saved template edits, recording skipped ones as warnings. */
  readPrompts(database: ProjectDatabase): Partial<PromptTemplates>;
  setCommands(value: Command[]): void;
  savedPrompts(): Partial<PromptTemplates>;
  setSavedPrompts(value: Partial<PromptTemplates>): void;
  /** Publishes a new snapshot. */
  changed(): void;
}

/** Reusable commands and prompt template edits saved in the database. */
export class HostLibrary {
  constructor(private readonly ports: HostLibraryPorts) {}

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
