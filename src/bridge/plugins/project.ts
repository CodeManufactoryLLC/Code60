import { z } from "zod";
import type { ProjectRequestIdentity } from "../project-identity.js";

/**
 * How a plugin method names a project: by its stored ID, which needs no loaded runtime, or by the
 * instance ID of its loaded runtime, always with the database epoch so stale windows cannot act on
 * it. Every known project is reachable; there is no implied current project.
 */
export const pluginProjectFields = {
  projectId: z.string().uuid(),
  databaseEpoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
};

/** What `pluginProjectFields` accepts. */
export interface PluginProjectRequest extends ProjectRequestIdentity {
  projectId: string;
  databaseEpoch: number;
}
