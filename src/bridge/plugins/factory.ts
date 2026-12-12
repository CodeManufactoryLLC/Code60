import { z } from "zod";
import {
  allFactoriesSchema,
  factorySchema,
  factorySettingsSchema,
  parseValue,
} from "../../contracts/index.js";
import { pluginMethod } from "./method.js";
import { pluginProjectFields } from "./project.js";

export {
  ALL_FACTORIES_LIMIT,
  type AllFactories,
  FACTORY_BRANCH_PREFIX,
  FACTORY_COLUMN_IDS,
  FACTORY_COLUMNS,
  FACTORY_DEFAULT_SETTINGS,
  FACTORY_LIMITS,
  FACTORY_PROTECTED_PATHS,
  FACTORY_RESTART_COLUMNS,
  FACTORY_SPEC_COLUMNS,
  type Factory,
  type FactoryColumnId,
  type FactoryItem,
  type FactoryReview,
  type FactoryReviewInput,
  type FactorySettings,
  factoryProtectedPath,
  isFactoryColumn,
  renderFactoryRepair,
} from "../../contracts/index.js";

const id = z.string().uuid();

const identitySchema = z.strictObject(pluginProjectFields);
const allSchema = z.strictObject({ databaseEpoch: pluginProjectFields.databaseEpoch });
/** Turns the project's Factory on or off at `revision`; a newer revision means it changed. */
const enabledSchema = z.strictObject({
  ...pluginProjectFields,
  enabled: z.boolean(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
const settingsSchema = z.strictObject({
  ...pluginProjectFields,
  settings: factorySettingsSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
const startSpecSchema = z.strictObject({ ...pluginProjectFields, taskId: id });
const startedSpecSchema = z.strictObject({ specId: id });

export type FactoryIdentity = z.infer<typeof identitySchema>;
export type AllFactoriesRequest = z.infer<typeof allSchema>;
export type SetFactoryEnabled = z.infer<typeof enabledSchema>;
export type SaveFactorySettings = z.infer<typeof settingsSchema>;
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
  /** Every known project whose Factory was saved, each by its stored ID. */
  listAll: pluginMethod(
    (value: unknown): AllFactoriesRequest => parseValue(allSchema, value),
    allFactoriesSchema,
  ),
  /** A person turns the Factory on or off. */
  setEnabled: pluginMethod(
    (value: unknown): SetFactoryEnabled => parseValue(enabledSchema, value),
    factorySchema,
  ),
  /** A person saves what the Factory may do. */
  saveSettings: pluginMethod(
    (value: unknown): SaveFactorySettings => parseValue(settingsSchema, value),
    factorySchema,
  ),
  /** Creates the task's spec, or finds the one it has, and moves the task to Spec or Queued. */
  startSpec: pluginMethod(
    (value: unknown): StartFactorySpec => parseValue(startSpecSchema, value),
    startedSpecSchema,
  ),
} as const;
