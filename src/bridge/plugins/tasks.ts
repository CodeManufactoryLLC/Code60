import { z } from "zod";
import {
  PROJECT_TASK_LIMIT,
  type ProjectTask,
  parseValue,
  projectTaskFieldsSchema,
  projectTaskSchema,
  projectTaskStatusSchema,
} from "../../contracts/index.js";
import {
  type ProjectRequestIdentity,
  pairedProjectIdentity,
  projectRequestFields,
} from "../project-identity.js";
import { pluginMethod } from "./method.js";

const id = z.string().uuid();
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/**
 * An open project is addressed by id. A recent project that is not open is addressed by its
 * canonical path instead, always with the database epoch so stale windows cannot write.
 */
const taskProjectFields = {
  ...projectRequestFields,
  projectPath: z.string().min(1).max(4096).optional(),
};
const validTaskProject = (value: ProjectRequestIdentity & { projectPath?: string | undefined }) =>
  value.projectPath === undefined
    ? pairedProjectIdentity(value)
    : value.projectId === undefined && value.databaseEpoch !== undefined;

const identitySchema = z
  .strictObject(taskProjectFields)
  .refine(validTaskProject, "Invalid project identity");
const saveSchema = z
  .strictObject({
    ...taskProjectFields,
    ...projectTaskFieldsSchema.shape,
    id: id.optional(),
    revision: revision.optional(),
  })
  .refine(validTaskProject, "Invalid project identity")
  .refine(
    (value) => (value.id === undefined) === (value.revision === undefined),
    "Edits need the task revision",
  );
/** Puts a task at `index` of the `status` column: a reorder, a column change, or both. */
const placeSchema = z
  .strictObject({
    ...taskProjectFields,
    id,
    status: projectTaskStatusSchema,
    revision,
    // A column never holds more than the project's task limit; a larger index lands at the end.
    index: z.number().int().min(0).max(PROJECT_TASK_LIMIT),
  })
  .refine(validTaskProject, "Invalid project identity");
const deleteSchema = z
  .strictObject({ ...taskProjectFields, id })
  .refine(validTaskProject, "Invalid project identity");

export type ProjectTaskIdentity = z.infer<typeof identitySchema>;
export type SaveProjectTask = z.input<typeof saveSchema>;
export type ParsedSaveProjectTask = z.output<typeof saveSchema>;
export type PlaceProjectTask = z.infer<typeof placeSchema>;
export type DeleteProjectTask = z.infer<typeof deleteSchema>;

export const parseProjectTaskIdentity = (value: unknown): ProjectTaskIdentity =>
  parseValue(identitySchema, value);
export const parseSaveProjectTask = (value: unknown): ParsedSaveProjectTask =>
  parseValue(saveSchema, value);
export const parsePlaceProjectTask = (value: unknown): PlaceProjectTask =>
  parseValue(placeSchema, value);
export const parseDeleteProjectTask = (value: unknown): DeleteProjectTask =>
  parseValue(deleteSchema, value);

const taskList = z.array(projectTaskSchema);

/** Methods the Project Tasks plugin answers through `plugin-call`. */
export const TASKS_METHODS = {
  /** Tasks of one open or recent project, in board order. */
  list: pluginMethod(parseProjectTaskIdentity, taskList),
  /** Creates a task (no id) or edits one (id and current revision); returns the project's tasks. */
  save: pluginMethod<ParsedSaveProjectTask, ProjectTask[], SaveProjectTask>(
    parseSaveProjectTask,
    taskList,
  ),
  /** Puts a task at an exact position in a column; returns the project's tasks. */
  place: pluginMethod(parsePlaceProjectTask, taskList),
  /** Asks for confirmation; null when declined. */
  delete: pluginMethod(parseDeleteProjectTask, taskList.nullable()),
} as const;
