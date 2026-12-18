import { z } from "zod";

z.config({ jitless: true });

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const VALUE_LIMIT = 16_000;
const parameterKeySchema = z.string().regex(KEY, "Use lowercase letters, digits and underscores");

/**
 * Which template and values produced a workflow definition. Evidence, never authority. Workflow
 * templates were removed with the New workflow wizard; Workflow records and scheduled jobs saved
 * by older versions still carry this, so it is still read.
 */
export const workflowTemplateUseSchema = z.strictObject({
  templateId: z.uuid(),
  templateName: z.string().max(160),
  templateRevision: z.number().int().nonnegative(),
  values: z.record(parameterKeySchema, z.string().max(VALUE_LIMIT)),
  /** True when the tasks differ from what the template and values produce. */
  modified: z.boolean(),
});
export type WorkflowTemplateUse = z.infer<typeof workflowTemplateUseSchema>;
