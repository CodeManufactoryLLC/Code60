import { z } from "zod";
import {
  parseValue,
  projectTaskFieldsSchema,
  projectTaskStatusSchema,
} from "../contracts/index.js";
import {
  type ProjectRequestIdentity,
  pairedProjectIdentity,
  projectRequestFields,
} from "./project-identity.js";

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
const moveSchema = z
  .strictObject({ ...taskProjectFields, id, status: projectTaskStatusSchema, revision })
  .refine(validTaskProject, "Invalid project identity");
const deleteSchema = z
  .strictObject({ ...taskProjectFields, id })
  .refine(validTaskProject, "Invalid project identity");

export type ProjectTaskIdentity = z.infer<typeof identitySchema>;
export type SaveProjectTask = z.input<typeof saveSchema>;
export type ParsedSaveProjectTask = z.output<typeof saveSchema>;
export type MoveProjectTask = z.infer<typeof moveSchema>;
export type DeleteProjectTask = z.infer<typeof deleteSchema>;

export const parseProjectTaskIdentity = (value: unknown): ProjectTaskIdentity =>
  parseValue(identitySchema, value);
export const parseSaveProjectTask = (value: unknown): ParsedSaveProjectTask =>
  parseValue(saveSchema, value);
export const parseMoveProjectTask = (value: unknown): MoveProjectTask =>
  parseValue(moveSchema, value);
export const parseDeleteProjectTask = (value: unknown): DeleteProjectTask =>
  parseValue(deleteSchema, value);
