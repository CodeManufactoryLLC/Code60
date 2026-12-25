import {
  AGENT_PLAN_LIMITS,
  type AgentPlanEntry,
  planEntryPrioritySchema,
  planEntryStatusSchema,
} from "../contracts/index.js";
import type { AgentUpdate } from "./types.js";

/** Clips without leaving half of a surrogate pair at the end. */
function clip(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

/**
 * An ACP `plan` update as a typed run event. Each update is the agent's whole plan, replacing the
 * one before; an empty list clears it. The update is untrusted: an update without an entry list is
 * dropped, an entry without text is skipped, unknown priorities and statuses read as `medium` and
 * `pending`, and only the first `AGENT_PLAN_LIMITS.entries` entries are kept, each clipped.
 */
export function mapPlan(update: { entries?: unknown }): AgentUpdate | undefined {
  if (!Array.isArray(update.entries)) return undefined;
  const entries: AgentPlanEntry[] = [];
  let omitted = 0;
  for (const entry of update.entries as unknown[]) {
    const fields = (typeof entry === "object" && entry !== null ? entry : {}) as {
      content?: unknown;
      priority?: unknown;
      status?: unknown;
    };
    const content = typeof fields.content === "string" ? fields.content.trim() : "";
    if (!content) continue;
    if (entries.length >= AGENT_PLAN_LIMITS.entries) {
      omitted++;
      continue;
    }
    const priority = planEntryPrioritySchema.safeParse(fields.priority);
    const status = planEntryStatusSchema.safeParse(fields.status);
    entries.push({
      content: clip(content, AGENT_PLAN_LIMITS.content),
      priority: priority.success ? priority.data : "medium",
      status: status.success ? status.data : "pending",
    });
  }
  return { type: "plan", entries, ...(omitted ? { omitted } : {}) };
}
