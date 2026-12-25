import { z } from "zod";

// Disable code generation before constructing schemas in directly imported modules.
z.config({ jitless: true });

/** Browser-safe values shared by IPC, configuration, and persisted records. */

/**
 * Whether a value is an absolute local path in a form some Code60 host uses: POSIX (`/home/a`) or
 * a Windows drive path (`C:\Users\a`, `C:/Users/a`). The browser cannot know the backend's
 * operating system, so it accepts both; the backend checks a path under its own system's rules.
 */
export const isAbsoluteLocalPath = (value: string): boolean =>
  value.startsWith("/") || isWindowsDrivePath(value);

/**
 * A Windows path from a drive root (`C:\Users\a`). No other colon may follow the drive's: that
 * would name an alternate data stream, not a folder.
 */
export const isWindowsDrivePath = (value: string): boolean => /^[A-Za-z]:[\\/][^:]*$/.test(value);

/** Names Windows reserves for devices, with or without an extension. */
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

/**
 * Whether one path segment is a name Windows can give a file or folder: no reserved device name,
 * none of `<>:"/\|?*` or a control character, and no trailing dot or space.
 */
export const isWindowsFileName = (name: string): boolean =>
  name !== "" &&
  !WINDOWS_DEVICE_NAME.test(name) &&
  !/[<>:"/\\|?*]/.test(name) &&
  [...name].every((character) => character.charCodeAt(0) >= 32) &&
  !/[. ]$/.test(name);

export const TOOL_KINDS = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
] as const;
export const toolKindSchema = z.enum(TOOL_KINDS);
export type ToolKind = z.infer<typeof toolKindSchema>;
export const stopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
]);
export type StopReason = z.infer<typeof stopReasonSchema>;
/** How an agent's session notice reads; an unknown severity from the agent is shown as `info`. */
export const noticeSeveritySchema = z.enum(["info", "warning", "error"]);
export type NoticeSeverity = z.infer<typeof noticeSeveritySchema>;
/** Where an agent's context compaction stands; an unknown status from the agent is `in_progress`. */
export const compactionStatusSchema = z.enum(["in_progress", "completed", "failed", "cancelled"]);
export type CompactionStatus = z.infer<typeof compactionStatusSchema>;
/** Upper bounds, in characters, on agent-written notice and compaction text kept with a run. */
export const AGENT_NOTICE_LIMITS = { title: 512, description: 4096, summary: 16_384 } as const;
/** Where one entry of an agent's plan stands; an unknown status from the agent is `pending`. */
export const planEntryStatusSchema = z.enum(["pending", "in_progress", "completed"]);
/** How much one plan entry matters to the agent; an unknown priority is `medium`. */
export const planEntryPrioritySchema = z.enum(["high", "medium", "low"]);
/** Upper bounds on an agent's plan kept with a run: entries per plan, characters per entry. */
export const AGENT_PLAN_LIMITS = { entries: 100, content: AGENT_NOTICE_LIMITS.title } as const;
/** One entry of an agent's plan. The content is untrusted agent text, shown only as text. */
export const agentPlanEntrySchema = z.object({
  content: z.string().min(1).max(AGENT_PLAN_LIMITS.content),
  priority: planEntryPrioritySchema,
  status: planEntryStatusSchema,
});
export type AgentPlanEntry = z.infer<typeof agentPlanEntrySchema>;
export const runIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const runStatusSchema = z.enum([
  "queued",
  "running",
  "waiting",
  "idle",
  "finished",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
  /** Suspended on request: its agent is stopped and it never starts again on its own. */
  "paused",
]);
export const permissionRuleSchema = z.enum(["allow", "deny", "ask"]);
export type PermissionRule = z.infer<typeof permissionRuleSchema>;

const units: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60000, h: 3600000 };
/** Preserve the duration grammar; reject totals that cannot be represented exactly. */
export const durationSchema = z.string().transform((text, ctx) => {
  const trimmed = text.trim();
  if (!/^(\d+(ms|s|m|h))+$/.test(trimmed)) {
    ctx.addIssue({
      code: "custom",
      message: `invalid duration '${text}' (use e.g. 30m, 90s, 1h30m)`,
    });
    return z.NEVER;
  }
  const total = [...trimmed.matchAll(/(\d+)(ms|s|m|h)/g)].reduce(
    (sum, match) => sum + Number(match[1]) * (units[match[2] ?? ""] ?? 0),
    0,
  );
  if (total <= 0 || !Number.isSafeInteger(total)) {
    ctx.addIssue({
      code: "custom",
      message:
        total <= 0
          ? `duration '${text}' must be greater than zero`
          : "duration must be a safe integer number of milliseconds",
    });
    return z.NEVER;
  }
  return total;
});
