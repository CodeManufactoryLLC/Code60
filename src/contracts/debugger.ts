import { z } from "zod";
import { HEALTH_CHECK_IDS, type HealthCheckId } from "./health-check.js";
import {
  HEARTBEAT_ACTION_IDS,
  HEARTBEAT_FINDING_CODES,
  type HeartbeatActionId,
  type HeartbeatArea,
  type HeartbeatPolicy,
} from "./heartbeat.js";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * Universal Debugger: one case per problem on one subject, opened by Code60's own detectors
 * (Health Check and Heartbeat) or by a person, and resolved when a later check passes, when a
 * repair or Maintenance fixes it, or when a person closes it. Phase 2 adds grade A repairs,
 * each one Heartbeat action run on demand and checked afterwards. Grants and decisions arrive
 * in later phases (ad-hoc-plans/universal-debugger-design.md).
 */
export const DEBUG_STATE_FORMAT = 1;
export const DEBUG_LIMITS = {
  openCases: 100,
  history: 100,
  symptoms: 16,
  stateBytes: 512 * 1024,
  metricWindowDays: 7,
  attempts: 8,
  /** Repair attempts allowed per case in one budget window. */
  repairBudget: 3,
  repairBudgetMinutes: 60,
} as const;

const DEBUG_SUBJECT_KINDS = [
  "backend",
  "toolchain",
  "provider",
  "scheduler",
  "relay",
  "runtime",
  "storage",
  "memory",
  "index",
  "mcp",
  "run",
  "worktree",
] as const;
export type DebugSubjectKind = (typeof DEBUG_SUBJECT_KINDS)[number];

export const DEBUG_SUBJECT_LABELS: Readonly<Record<DebugSubjectKind, string>> = {
  backend: "Backend",
  toolchain: "Toolchain",
  provider: "Agent provider",
  scheduler: "Scheduler",
  relay: "Relay",
  runtime: "Sidecars",
  storage: "Storage",
  memory: "Memory",
  index: "Search index",
  mcp: "MCP servers",
  run: "Agent run",
  worktree: "Worktree",
};

/** How a problem is expected to go away: Code60 handles it, or a person follows a next step. */
const DEBUG_REMEDIES = ["automatic", "guided"] as const;
export type DebugRemedy = (typeof DEBUG_REMEDIES)[number];

export const DEBUG_REMEDY_LABELS: Readonly<Record<DebugRemedy, string>> = {
  automatic: "Code60 handles this",
  guided: "Needs a person",
};

const DEBUG_CASE_STATES = ["open", "resolved", "closed"] as const;

/** `automatic`: a repair or Maintenance fixed it. `cleared`: a later check passed. `person`: closed by hand. */
const DEBUG_RESOLUTIONS = ["automatic", "cleared", "person"] as const;
export type DebugResolution = (typeof DEBUG_RESOLUTIONS)[number];

export const DEBUG_RESOLUTION_LABELS: Readonly<Record<DebugResolution, string>> = {
  automatic: "Fixed automatically",
  cleared: "Cleared on recheck",
  person: "Closed by a person",
};

/** Operations runbooks a guided case can point to (knowledge/operations/runbooks). */
export const DEBUG_RUNBOOKS = {
  "KB-OPS-001": "Backend and Scheduled Jobs Recovery",
  "KB-OPS-002": "Low Disk Space Recovery",
  "KB-OPS-003": "Diagnostic Log Storage Recovery",
  "KB-OPS-004": "Damaged Relay History Recovery",
  "KB-OPS-005": "MCP Configuration Storage and Transaction Recovery",
  "KB-OPS-006": "MCP Connection, Authentication, and Troubleshooting Recovery",
} as const;
export type DebugRunbookId = keyof typeof DEBUG_RUNBOOKS;
const runbookIds = Object.keys(DEBUG_RUNBOOKS) as [DebugRunbookId, ...DebugRunbookId[]];

interface HealthPlaybook {
  subject: DebugSubjectKind;
  remedy: DebugRemedy;
  runbook?: DebugRunbookId;
}

/**
 * Deterministic playbook per Health Check: which subject a failing row concerns, whether
 * Maintenance already repairs it, and the runbook a person follows otherwise.
 */
export const DEBUG_HEALTH_PLAYBOOKS: Readonly<Record<HealthCheckId, HealthPlaybook>> = {
  "backend-connection": { subject: "backend", remedy: "guided", runbook: "KB-OPS-001" },
  "backend-version": { subject: "backend", remedy: "guided" },
  "mcp-gateway": { subject: "backend", remedy: "guided", runbook: "KB-OPS-006" },
  "scheduler-status": { subject: "scheduler", remedy: "guided", runbook: "KB-OPS-001" },
  "scheduler-health": { subject: "scheduler", remedy: "guided", runbook: "KB-OPS-001" },
  "providers-installed": { subject: "provider", remedy: "guided" },
  "providers-authenticated": { subject: "provider", remedy: "guided" },
  "git-toolchain": { subject: "toolchain", remedy: "guided" },
  "relay-health": { subject: "relay", remedy: "automatic", runbook: "KB-OPS-004" },
  "database-health": { subject: "storage", remedy: "guided" },
  "storage-safety": { subject: "storage", remedy: "guided", runbook: "KB-OPS-003" },
  "memory-health": { subject: "memory", remedy: "guided" },
  "embeddings-rag": { subject: "index", remedy: "guided" },
  "mcp-servers": { subject: "mcp", remedy: "guided", runbook: "KB-OPS-006" },
  "disk-space": { subject: "storage", remedy: "guided", runbook: "KB-OPS-002" },
  "code60-quotas": { subject: "storage", remedy: "guided", runbook: "KB-OPS-002" },
  "diagnostic-logs": { subject: "storage", remedy: "guided", runbook: "KB-OPS-003" },
};

/** The subject a Heartbeat finding concerns, by the area of the action that reported it. */
export const DEBUG_HEARTBEAT_SUBJECTS: Readonly<Record<HeartbeatArea, DebugSubjectKind>> = {
  health: "backend",
  disk: "storage",
  scheduler: "scheduler",
  runs: "run",
  sidecars: "runtime",
  storage: "storage",
  worktrees: "worktree",
};

/**
 * Autonomy domains: one switch per kind of automatic repair. Each maps to the Heartbeat policy
 * flags that already govern that behavior, so the Debugger and Heartbeat share one setting.
 */
const DEBUG_AUTONOMY_DOMAINS = ["runs", "sidecars", "disk", "worktrees"] as const;
export type DebugAutonomyDomain = (typeof DEBUG_AUTONOMY_DOMAINS)[number];

type AutonomyFlag =
  | "autoStopVerifiedOrphans"
  | "autoClearVerifiedLeftoverBlock"
  | "autoHealSidecars"
  | "lowDiskGuard"
  | "autoPruneCleanWorktrees";

export const DEBUG_AUTONOMY: Readonly<
  Record<
    DebugAutonomyDomain,
    { label: string; description: string; flags: readonly AutonomyFlag[] }
  >
> = {
  runs: {
    label: "Recover stuck runs",
    description: "Stop verified orphan agents and clear verified leftover blocks.",
    flags: ["autoStopVerifiedOrphans", "autoClearVerifiedLeftoverBlock"],
  },
  sidecars: {
    label: "Restart sidecars",
    description: "Retire unresponsive sidecars so they start fresh, under a restart cap.",
    flags: ["autoHealSidecars"],
  },
  disk: {
    label: "Guard low disk",
    description: "Pause new scheduled work below 2 GiB free and resume above 4 GiB.",
    flags: ["lowDiskGuard"],
  },
  worktrees: {
    label: "Remove clean worktrees",
    description: "Remove worktrees with no changes once they reach the minimum age.",
    flags: ["autoPruneCleanWorktrees"],
  },
};

/** A domain is on only while every Heartbeat flag it maps to is on. */
export function debugAutonomy(policy: HeartbeatPolicy): Record<DebugAutonomyDomain, boolean> {
  const entries = DEBUG_AUTONOMY_DOMAINS.map(
    (domain) => [domain, DEBUG_AUTONOMY[domain].flags.every((flag) => policy[flag])] as const,
  );
  return Object.fromEntries(entries) as Record<DebugAutonomyDomain, boolean>;
}

/** The Heartbeat policy with one autonomy domain switched on or off. */
export function withDebugAutonomy(
  policy: HeartbeatPolicy,
  domain: DebugAutonomyDomain,
  enabled: boolean,
): HeartbeatPolicy {
  const next = { ...policy };
  for (const flag of DEBUG_AUTONOMY[domain].flags) next[flag] = enabled;
  return next;
}

const DEBUG_REPAIR_IDS = [
  "reconcile-dead-runs",
  "recover-stuck-runs",
  "heal-relay-and-sidecars",
  "guard-low-disk",
  "clean-temporary-files",
  "prune-clean-worktrees",
] as const;
export type DebugRepairId = (typeof DEBUG_REPAIR_IDS)[number];

interface DebugRepairDefinition {
  label: string;
  /** The one Heartbeat action the repair runs, in maintain mode. */
  actionId: HeartbeatActionId;
  /** The autonomy domain that must be on; none when the action only reconciles or cleans. */
  domain?: DebugAutonomyDomain;
}

/**
 * Grade A repairs (design section 4): each loses nothing and is what Maintenance already does on
 * its schedule, run now for one case and followed by a check.
 */
export const DEBUG_REPAIRS: Readonly<Record<DebugRepairId, DebugRepairDefinition>> = {
  "reconcile-dead-runs": {
    label: "Reconcile runs whose owner is gone",
    actionId: "dead-owner-reconcile",
  },
  "recover-stuck-runs": {
    label: "Recover stuck runs",
    actionId: "stuck-execution-watchdog",
    domain: "runs",
  },
  "heal-relay-and-sidecars": {
    label: "Recover Relay and sidecars",
    actionId: "runtime-self-heal",
    domain: "sidecars",
  },
  "guard-low-disk": { label: "Guard low disk", actionId: "disk-pressure-guard", domain: "disk" },
  "clean-temporary-files": {
    label: "Clean stale temporary files",
    actionId: "temp-and-git-hygiene",
  },
  "prune-clean-worktrees": {
    label: "Remove clean worktrees",
    actionId: "clean-worktree-prune",
    domain: "worktrees",
  },
};

/**
 * Health Check rows with a repair. Low disk space has none: the low disk guard pauses new
 * scheduled work but frees no space, so a person follows the runbook instead.
 */
const HEALTH_REPAIRS: Partial<Record<HealthCheckId, DebugRepairId>> = {
  "relay-health": "heal-relay-and-sidecars",
};

const HEARTBEAT_REPAIRS: Partial<Record<HeartbeatActionId, DebugRepairId>> = {
  "dead-owner-reconcile": "reconcile-dead-runs",
  "stuck-execution-watchdog": "recover-stuck-runs",
  "runtime-self-heal": "heal-relay-and-sidecars",
  "disk-pressure-guard": "guard-low-disk",
  "temp-and-git-hygiene": "clean-temporary-files",
  "clean-worktree-prune": "prune-clean-worktrees",
};

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, "Invalid debug target");
const isoInstant = z.iso.datetime();
const summary = z.string().min(1).max(300);

const debugSubjectSchema = z.strictObject({
  kind: z.enum(DEBUG_SUBJECT_KINDS),
  id: token.optional(),
});
export type DebugSubject = z.infer<typeof debugSubjectSchema>;

const debugDeepLinkSchema = z.strictObject({
  kind: z.enum(["page", "settings", "relay"]),
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
});
export type DebugDeepLink = z.infer<typeof debugDeepLinkSchema>;

const debugSymptomSchema = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("health-check"),
    checkId: z.enum(HEALTH_CHECK_IDS),
    status: z.enum(["warning", "error", "unavailable"]),
    summary,
    observedAt: isoInstant,
  }),
  z.strictObject({
    source: z.literal("heartbeat"),
    actionId: z.enum(HEARTBEAT_ACTION_IDS),
    code: z.enum(HEARTBEAT_FINDING_CODES),
    severity: z.enum(["info", "warning", "error"]),
    summary,
    observedAt: isoInstant,
  }),
]);
export type DebugSymptom = z.infer<typeof debugSymptomSchema>;

const debugRepairAttemptSchema = z.strictObject({
  repairId: z.enum(DEBUG_REPAIR_IDS),
  trigger: z.enum(["automatic", "person"]),
  startedAt: isoInstant,
  endedAt: isoInstant,
  /** `refused`: policy switched the action off. `failed`: the repair itself errored. */
  outcome: z.enum(["resolved", "unresolved", "refused", "failed"]),
  summary,
});
export type DebugRepairAttempt = z.infer<typeof debugRepairAttemptSchema>;

const debugCaseSchema = z.strictObject({
  id: z.uuid(),
  signature: z.string().regex(/^[a-f0-9]{16}$/),
  subject: debugSubjectSchema,
  title: z.string().min(1).max(160),
  trigger: z.enum(["detector", "person"]),
  state: z.enum(DEBUG_CASE_STATES),
  resolution: z.enum(DEBUG_RESOLUTIONS).optional(),
  remedy: z.enum(DEBUG_REMEDIES),
  howToFix: z.string().min(1).max(300).optional(),
  runbook: z.enum(runbookIds).optional(),
  link: debugDeepLinkSchema.optional(),
  symptoms: z.array(debugSymptomSchema).min(1).max(DEBUG_LIMITS.symptoms),
  /** Newest first. */
  attempts: z.array(debugRepairAttemptSchema).max(DEBUG_LIMITS.attempts).optional(),
  openedAt: isoInstant,
  updatedAt: isoInstant,
  resolvedAt: isoInstant.optional(),
});
export type DebugCase = z.infer<typeof debugCaseSchema>;

export const debugPersistedStateSchema = z.strictObject({
  format: z.literal(DEBUG_STATE_FORMAT),
  revision: z.number().int().min(0),
  lastHeartbeatRunId: z.uuid().nullable(),
  cases: z.array(debugCaseSchema).max(DEBUG_LIMITS.openCases + DEBUG_LIMITS.history),
});
export type DebugPersistedState = z.infer<typeof debugPersistedStateSchema>;

/** The repair that fits a case's latest symptom, if any. */
export function debugRepairFor(item: Pick<DebugCase, "symptoms">): DebugRepairId | undefined {
  const latest = item.symptoms[0];
  if (!latest) return undefined;
  return latest.source === "health-check"
    ? HEALTH_REPAIRS[latest.checkId]
    : HEARTBEAT_REPAIRS[latest.actionId];
}

export type DebugRepairAvailability =
  | { available: true; repairId: DebugRepairId }
  | { available: false; repairId?: DebugRepairId; reason: string };

/**
 * Whether a repair may run on a case now, and if not, the reason a person sees. Shared by the
 * service, which enforces it, and the page, which explains a disabled Repair now.
 */
export function debugRepairAvailability(
  item: Pick<DebugCase, "state" | "symptoms" | "attempts">,
  autonomy: Readonly<Record<DebugAutonomyDomain, boolean>> | null,
  now: Date,
): DebugRepairAvailability {
  const repairId = debugRepairFor(item);
  if (!repairId) return { available: false, reason: "Code60 has no repair for this problem." };
  if (item.state !== "open")
    return { available: false, repairId, reason: "This case is already resolved." };
  const domain = DEBUG_REPAIRS[repairId].domain;
  if (domain && autonomy && !autonomy[domain]) {
    return {
      available: false,
      repairId,
      reason: `Turn on ${DEBUG_AUTONOMY[domain].label} to let Code60 repair this.`,
    };
  }
  const windowStart = now.getTime() - DEBUG_LIMITS.repairBudgetMinutes * 60_000;
  const recent = (item.attempts ?? []).filter(
    (attempt) => Date.parse(attempt.startedAt) >= windowStart,
  ).length;
  if (recent >= DEBUG_LIMITS.repairBudget) {
    return {
      available: false,
      repairId,
      reason: `Code60 tried this ${DEBUG_LIMITS.repairBudget} times in the last hour. Check again later or follow the next step.`,
    };
  }
  return { available: true, repairId };
}

export interface DebugMetrics {
  windowDays: number;
  open: number;
  fixedAutomatically: number;
  clearedOnRecheck: number;
  closedByPerson: number;
  /** Share of resolved cases Code60 fixed itself, or null before anything resolved. */
  autonomousRate: number | null;
  medianMinutesToResolve: number | null;
}

export interface DebugSnapshot {
  revision: number;
  diagnosing: boolean;
  lastDiagnosedAt: string | null;
  open: DebugCase[];
  history: DebugCase[];
  metrics: DebugMetrics;
  storageWarning: string | null;
  /** Which automatic repairs are switched on; null when Maintenance is unavailable. */
  autonomy: Record<DebugAutonomyDomain, boolean> | null;
  /** Cases with a repair running or queued. */
  repairing: string[];
  /** Set by `open`: the case the Debug action should show. */
  focusCaseId?: string;
}

export const debugRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("snapshot") }),
  z.strictObject({ action: z.literal("diagnose") }),
  z.strictObject({ action: z.literal("recheck"), caseId: z.uuid() }),
  z.strictObject({ action: z.literal("close"), caseId: z.uuid() }),
  z.strictObject({ action: z.literal("repair"), caseId: z.uuid() }),
  z.strictObject({
    action: z.literal("autonomy"),
    domain: z.enum(DEBUG_AUTONOMY_DOMAINS),
    enabled: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("open"),
    checkId: z.enum(HEALTH_CHECK_IDS),
    targetId: token.optional(),
  }),
]);
export type DebugRequest = z.infer<typeof debugRequestSchema>;
