import { z } from "zod";
import { parseValue } from "../contracts/index.js";

const projectActionSchema = z.strictObject({
  type: z.enum(["select", "close", "remove", "stop-folder"]),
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
