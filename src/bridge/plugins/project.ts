import { z } from "zod";
import {
  type ProjectRequestIdentity,
  pairedProjectIdentity,
  projectRequestFields,
} from "../project-identity.js";

/**
 * How a plugin method names a project. An open project is addressed by id. A recent project
 * that is not open is addressed by its canonical path instead, always with the database epoch
 * so stale windows cannot act on it.
 */
export const pluginProjectFields = {
  ...projectRequestFields,
  projectPath: z.string().min(1).max(4096).optional(),
};
export const validPluginProject = (
  value: ProjectRequestIdentity & { projectPath?: string | undefined },
) =>
  value.projectPath === undefined
    ? pairedProjectIdentity(value)
    : value.projectId === undefined && value.databaseEpoch !== undefined;

/** What `pluginProjectFields` accepts: a project id or a recent project path, with the epoch. */
export interface PluginProjectRequest extends ProjectRequestIdentity {
  projectPath?: string | undefined;
}
