import { z } from "zod";
import { OPENSPEC_TESTED_VERSION, parseValue } from "../../contracts/index.js";
import { pluginMethod } from "./method.js";
import { pluginProjectFields, validPluginProject } from "./project.js";

/** Largest file the OpenSpec plugin reads; a larger one is listed but shown as too large. */
export const OPENSPEC_FILE_BYTES = 262_144;
/** Most changes, archived changes or specs one overview lists. */
export const OPENSPEC_ITEM_LIMIT = 500;

/**
 * A change, archived change or spec folder name. One path segment only, so a name can never
 * leave the `openspec/` folder.
 */
export const OPENSPEC_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const itemName = z
  .string()
  .regex(OPENSPEC_NAME, "Use up to 128 letters, digits, dots, dashes or underscores");
const text = z.string().max(OPENSPEC_FILE_BYTES);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const list = <T extends z.ZodType>(item: T) => z.array(item).max(OPENSPEC_ITEM_LIMIT * 4);

const scenarioSchema = z.strictObject({ name: text, body: text });
const requirementSchema = z.strictObject({ name: text, text, scenarios: list(scenarioSchema) });
const OPENSPEC_DELTA_OPERATIONS = ["added", "modified", "removed", "renamed"] as const;
const deltaSchema = z.strictObject({
  operation: z.enum(OPENSPEC_DELTA_OPERATIONS),
  requirements: list(requirementSchema),
  text,
});
const openSpecDocumentSchema = z.strictObject({
  title: text,
  preamble: text,
  requirements: list(requirementSchema),
  deltas: list(deltaSchema),
});
const taskSchema = z.strictObject({
  number: z.string().max(64).nullable(),
  text,
  done: z.boolean(),
  section: text.nullable(),
});
const openSpecTaskListSchema = z.strictObject({
  tasks: list(taskSchema),
  done: count,
  total: count,
});

const changeSummary = z.strictObject({
  name: itemName,
  done: count,
  total: count,
  /** ISO time the change folder last changed. */
  modified: z.string().max(64),
  capabilities: list(itemName),
});
const specSummary = z.strictObject({ name: itemName, title: text, requirements: count });
const overviewSchema = z.strictObject({
  /** False when the project has no `openspec/` folder. */
  found: z.boolean(),
  changes: z.array(changeSummary).max(OPENSPEC_ITEM_LIMIT),
  archived: z
    .array(z.strictObject({ name: itemName, modified: z.string().max(64) }))
    .max(OPENSPEC_ITEM_LIMIT),
  specs: z.array(specSummary).max(OPENSPEC_ITEM_LIMIT),
  /** True when a list stopped at `OPENSPEC_ITEM_LIMIT`. */
  truncated: z.boolean(),
});
/**
 * A document's text, or null when it is missing or over the size limit; the change's `skipped`
 * list names the oversized ones.
 */
const documentText = z.union([text, z.literal(null)]);
const changeSchema = z.strictObject({
  name: itemName,
  archived: z.boolean(),
  proposal: documentText,
  design: documentText,
  tasks: openSpecTaskListSchema.nullable(),
  deltas: list(
    z.strictObject({ capability: itemName, markdown: text, document: openSpecDocumentSchema }),
  ),
  /** Files skipped because they were over `OPENSPEC_FILE_BYTES`. */
  skipped: list(z.string().max(512)),
});
const specSchema = z.strictObject({
  name: itemName,
  markdown: text,
  document: openSpecDocumentSchema,
});

const identitySchema = z
  .strictObject(pluginProjectFields)
  .refine(validPluginProject, "Invalid project identity");
const changeRequest = z
  .strictObject({ ...pluginProjectFields, name: itemName, archived: z.boolean().default(false) })
  .refine(validPluginProject, "Invalid project identity");
const specRequest = z
  .strictObject({ ...pluginProjectFields, name: itemName })
  .refine(validPluginProject, "Invalid project identity");

export { OPENSPEC_TESTED_VERSION };

/** New change names as OpenSpec asks for them: lowercase words joined by single dashes. */
export const OPENSPEC_CHANGE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const changeName = z
  .string()
  .max(100, "Use at most 100 characters")
  .regex(OPENSPEC_CHANGE_NAME, "Use lowercase letters, digits and single dashes, like add-sign-in");
/** No control characters, so the description stays one line in OpenSpec's README. */
const singleLine = (value: string) =>
  [...value].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127;
  });
const validateRequest = z
  .strictObject({ ...pluginProjectFields, name: itemName.optional() })
  .refine(validPluginProject, "Invalid project identity");
const createRequest = z
  .strictObject({
    ...pluginProjectFields,
    name: changeName,
    description: z
      .string()
      .max(500, "Use at most 500 characters")
      .refine(singleLine, "Use a single line")
      .optional(),
  })
  .refine(validPluginProject, "Invalid project identity");

const cliSchema = z.strictObject({
  /** False when no `openspec` command could be run from PATH. */
  installed: z.boolean(),
  version: z.string().max(64).nullable(),
  /** The release this Code60 was tested with (COMPATIBILITY.md). */
  tested: z.literal(OPENSPEC_TESTED_VERSION),
});
const validationSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: z.string().max(256),
        type: z.enum(["change", "spec"]),
        valid: z.boolean(),
        issues: z
          .array(
            z.strictObject({
              level: z.enum(["error", "warning", "info"]),
              path: z.string().max(1024),
              message: z.string().max(4096),
            }),
          )
          .max(500),
      }),
    )
    .max(OPENSPEC_ITEM_LIMIT * 2),
});
const archiveSchema = z.strictObject({ archivedAs: itemName }).nullable();
const createdSchema = z.strictObject({ name: changeName });

export type OpenSpecIdentity = z.infer<typeof identitySchema>;
export type OpenSpecCli = z.infer<typeof cliSchema>;
export type OpenSpecValidation = z.infer<typeof validationSchema>;
export type OpenSpecValidateRequest = z.infer<typeof validateRequest>;
export type OpenSpecArchiveRequest = z.infer<typeof specRequest>;
export type OpenSpecArchive = z.infer<typeof archiveSchema>;
export type OpenSpecCreateRequest = z.infer<typeof createRequest>;
export type OpenSpecOverview = z.infer<typeof overviewSchema>;
export type OpenSpecChange = z.infer<typeof changeSchema>;
export type OpenSpecSpec = z.infer<typeof specSchema>;
export type OpenSpecDocument = z.infer<typeof openSpecDocumentSchema>;
export type OpenSpecTaskList = z.infer<typeof openSpecTaskListSchema>;
export type OpenSpecChangeRequest = z.input<typeof changeRequest>;
type ParsedChangeRequest = z.output<typeof changeRequest>;
export type OpenSpecSpecRequest = z.infer<typeof specRequest>;

/**
 * Methods the OpenSpec plugin answers through `plugin-call`. `overview`, `change` and `spec` read
 * files; `validate`, `archive` and `create` run the user's own `openspec` command.
 */
export const OPENSPEC_METHODS = {
  /** Changes with task progress, archived changes and specs of one project's `openspec/` folder. */
  overview: pluginMethod((value) => parseValue(identitySchema, value), overviewSchema),
  /** One change's proposal, design, tasks and spec deltas. */
  change: pluginMethod<ParsedChangeRequest, OpenSpecChange, OpenSpecChangeRequest>(
    (value) => parseValue(changeRequest, value),
    changeSchema,
  ),
  /** One main spec, parsed into requirements and scenarios. */
  spec: pluginMethod((value) => parseValue(specRequest, value), specSchema),
  /** Whether `openspec` can be run, and its version. */
  cli: pluginMethod((value) => parseValue(z.strictObject({}), value), cliSchema),
  /** `openspec validate` for one change, or for every change and spec. */
  validate: pluginMethod((value) => parseValue(validateRequest, value), validationSchema),
  /** Asks for confirmation, then `openspec archive`; null when declined. */
  archive: pluginMethod((value) => parseValue(specRequest, value), archiveSchema),
  /** `openspec new change`. */
  create: pluginMethod((value) => parseValue(createRequest, value), createdSchema),
} as const;
