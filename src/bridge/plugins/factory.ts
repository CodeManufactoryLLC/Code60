import { z } from "zod";
import { factorySchema, parseValue } from "../../contracts/index.js";
import { pluginMethod } from "./method.js";
import { pluginProjectFields, validPluginProject } from "./project.js";

export {
  FACTORY_COLUMN_IDS,
  FACTORY_COLUMNS,
  FACTORY_SPEC_COLUMNS,
  type Factory,
  type FactoryColumnId,
  type FactoryItem,
  isFactoryColumn,
} from "../../contracts/index.js";

const id = z.string().uuid();

const identitySchema = z
  .strictObject(pluginProjectFields)
  .refine(validPluginProject, "Invalid project identity");
/** Turns the project's Factory on or off at `revision`; a newer revision means it changed. */
const enabledSchema = z
  .strictObject({
    ...pluginProjectFields,
    enabled: z.boolean(),
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .refine(validPluginProject, "Invalid project identity");
const startSpecSchema = z
  .strictObject({ ...pluginProjectFields, taskId: id })
  .refine(validPluginProject, "Invalid project identity");
const startedSpecSchema = z.strictObject({ specId: id });

export type FactoryIdentity = z.infer<typeof identitySchema>;
export type SetFactoryEnabled = z.infer<typeof enabledSchema>;
export type StartFactorySpec = z.infer<typeof startSpecSchema>;
export type StartedFactorySpec = z.infer<typeof startedSpecSchema>;

/**
 * Methods the Factory plugin answers through `plugin-call`. Only the browser reaches them: no
 * agent tool turns a Factory on or puts a task in its queue (SEC-2.3.1, SEC-2.3.2).
 */
export const FACTORY_METHODS = {
  /** The Factory of one open or recent project. */
  get: pluginMethod(
    (value: unknown): FactoryIdentity => parseValue(identitySchema, value),
    factorySchema,
  ),
  /** A person turns the Factory on or off. */
  setEnabled: pluginMethod(
    (value: unknown): SetFactoryEnabled => parseValue(enabledSchema, value),
    factorySchema,
  ),
  /** Creates the task's spec, or finds the one it has, and moves the task to Spec or Queued. */
  startSpec: pluginMethod(
    (value: unknown): StartFactorySpec => parseValue(startSpecSchema, value),
    startedSpecSchema,
  ),
} as const;
