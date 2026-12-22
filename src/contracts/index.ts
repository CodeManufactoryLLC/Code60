import { z } from "zod";

export * from "./agent-prompts.js";
export * from "./agent-routes.js";
export * from "./chat-state-prompts.js";
export * from "./chat-state-tools.js";
export * from "./comms-tools.js";
export * from "./dev-telemetry.js";
export * from "./factory-prompts.js";
export * from "./factory-tools.js";
export * from "./logs.js";
export * from "./mailbox.js";
export * from "./memory.js";
export * from "./memory-tools.js";
export * from "./mission-control.js";
export * from "./schedule-prompts.js";
export * from "./schedule-tools.js";
export * from "./spec-chat-tools.js";
export * from "./spec-prompts.js";
export { projectRequirements, renderRequirements } from "./spec-requirements.js";
export * from "./spec-tools.js";
export * from "./spec-workflow.js";
export * from "./usage.js";
export * from "./worker-stall-prompts.js";
export * from "./workstream-prompts.js";
export * from "./workstream-tools.js";

import { type OperatingContractClauses, type PromptId, validatePromptTemplate } from "./prompts.js";

// Disable code generation before constructing objects: even the eval capability probe
// triggers a CSP violation in the sandboxed renderer. Apply the same mode in Node.
z.config({ jitless: true });

export * from "./github.js";
export * from "./knowledge.js";
export * from "./navigation.js";
export * from "./values.js";

/** Return one concise message, never a serialized Zod issue containing input data. */
export function parseValue<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value, { jitless: true });
  if (!result.success) throw new Error(result.error.issues[0]?.message ?? "Invalid value");
  return result.data;
}

export * from "./activity.js";
export * from "./agent-message.js";
export * from "./alerts.js";
export * from "./automation.js";
export * from "./browser.js";
export * from "./code-mode.js";
export * from "./codebase-search.js";
export * from "./commands.js";
export * from "./compatibility.js";
export * from "./debugger.js";
export * from "./escalation.js";
export * from "./health-check.js";
export * from "./heartbeat.js";
export * from "./incidents.js";
export * from "./keybindings.js";
export * from "./mail-routes.js";
export * from "./mcp-connector-text.js";
export * from "./mcp-connectors.js";
export * from "./mcp-tools.js";
export * from "./owner.js";
export * from "./plugins/index.js";
export * from "./product.js";
export * from "./project-search.js";
export * from "./prompt-catalog.js";
export * from "./prompt-evals.js";
export * from "./prompts.js";
export * from "./provider-login.js";
export * from "./schedules.js";
export * from "./search-summary.js";
export * from "./session-state.js";

const promptTemplateSchema = (id: PromptId) =>
  z.string().superRefine((template, ctx) => {
    const problem = validatePromptTemplate(id, template);
    if (problem) ctx.addIssue({ code: "custom", message: `prompts.${id}: ${problem}` });
  });
export const operatingContractSchema = z
  .custom<OperatingContractClauses>(
    (value) => validatePromptTemplate("contract.operating", value) === undefined,
    { error: "Invalid Operating Contract clauses" },
  )
  .transform((clauses) => ({ ...clauses }));
/** User overrides for the editable built-in prompt templates, keyed by canonical dotted ID. */
export const promptTemplatesSchema = z.strictObject({
  "contract.operating": operatingContractSchema.optional(),
  "handoff.summary": promptTemplateSchema("handoff.summary").optional(),
  "handoff.first-turn": promptTemplateSchema("handoff.first-turn").optional(),
  "worker.updates.project": promptTemplateSchema("worker.updates.project").optional(),
  "plan.accepted.project": promptTemplateSchema("plan.accepted.project").optional(),
  "task.continue": promptTemplateSchema("task.continue").optional(),
  "task.continue-after-limit": promptTemplateSchema("task.continue-after-limit").optional(),
  "review.conflict-revision.project": promptTemplateSchema(
    "review.conflict-revision.project",
  ).optional(),
  "utility.chat-title": promptTemplateSchema("utility.chat-title").optional(),
  "utility.search-overview": promptTemplateSchema("utility.search-overview").optional(),
  /** Retired with the Memory Tester: still accepted so an older config loads, then ignored. */
  "memory.episodic-instructions": z.string().optional(),
});

/** IPC limits historically count UTF-16 code units, including surrogate pairs. */
export function boundedString(label: string, max: number) {
  return z
    .string({ error: `Invalid ${label}` })
    .refine((value) => value.length <= max, `Invalid ${label}`);
}

export * from "./capability-files.js";
export * from "./mcp-authentication.js";
export * from "./mcp-editing.js";
export * from "./mcp-management.js";
export * from "./mcp-recovery.js";
export type {
  McpRuntimeRequest,
  McpRuntimeResponse,
} from "./mcp-runtime.js";
export { mcpRuntimeRequestSchema } from "./mcp-runtime.js";
export * from "./mcp-troubleshooting.js";
export * from "./messages.js";
export * from "./workflow-actions.js";
export * from "./workflow-roles.js";
export * from "./workflow-stages.js";
export * from "./workflow-templates.js";
export * from "./workflow-tools.js";
export * from "./workflows.js";
