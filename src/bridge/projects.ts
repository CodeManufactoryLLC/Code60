import { z } from "zod";
import { parseValue } from "../contracts/index.js";

const projectActionSchema = z.strictObject({
  /** `index-chats` lists a known project's saved chats, by its stored ID, without loading it. */
  type: z.enum(["select", "close", "remove", "stop-folder", "index-chats"]),
  projectId: z.string().uuid(),
});
export type ProjectAction = z.infer<typeof projectActionSchema>;
export const parseProjectAction = (value: unknown): ProjectAction =>
  parseValue(projectActionSchema, value);

/**
 * A project the connected database knows, whether or not it is loaded. `id` is its stored ID,
 * stable until the project is forgotten; `instanceId` names its runtime while one is loaded.
 */
export interface KnownProject {
  id: string;
  path: string;
  openedAt: string;
  instanceId?: string;
  /**
   * Saved chats of a project that is not loaded, read without loading it. Absent while the
   * project is loaded (its live chats are in `chats`) or before its chats were read.
   */
  chats?: IndexedChat[];
  /** Some of its saved chats could not be read. */
  chatsUnreadable?: true;
}

/** A saved chat listed from storage; `id` is its run ID, as in `OpenProject.chatIds`. */
export interface IndexedChat {
  id: string;
  title?: string;
  archived: boolean;
  /** When the chat was last shown, in milliseconds since the epoch. */
  selectedAt: number;
}

export interface OpenProject {
  /** The runtime instance: it changes each time the project is opened. */
  id: string;
  /** The project's stored ID, when the database knows it. */
  knownId?: string;
  /** Loaded for a request, not opened by a person; it unloads once idle. */
  onDemand?: true;
  path: string;
  active: boolean;
  chatIds: string[];
  workerIds: string[];
  workerSummaries?: import("./index.js").DesktopRun[];
}
