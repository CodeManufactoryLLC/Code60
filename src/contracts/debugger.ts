import { z } from "zod";
import { HEALTH_CHECK_IDS, type HealthCheckId } from "./health-check.js";
import {
  HEARTBEAT_ACTION_IDS,
  HEARTBEAT_FINDING_CODES,
  type HeartbeatActionId,
  type HeartbeatArea,
  type HeartbeatFindingCode,
  type HeartbeatPolicy,
} from "./heartbeat.js";

// Keep code generation disabled when this module is imported directly.
z.config({ jitless: true });

/**
 * Incidents: one case per problem on one subject, opened by Code60's own detectors (Health
 * Check, Heartbeat, failures of runs, scheduled jobs and workflows, and Factory specs in Needs
 * attention) or by a person. Each open case climbs a fixed ladder: the Supervisor repairs it
 * from the catalog within a budget, optionally briefs Relay, then asks a person. A case is
 * resolved when a later check passes, when a repair fixes it, or when a person closes it.
 */
export const DEBUG_STATE_FORMAT = 8;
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
  /** Wait before automatic repair attempt 1, 2 and 3 of a case. */
  repairBackoffMinutes: [0, 2, 10],
  /** Briefs Relay receives for one case before it goes to a person. */
  relayBriefs: 2,
  /** How long Relay has to act on one brief. */
  relayMinutes: 20,
  /**
   * How long a case waits for a busy Relay (in a turn, or with other work first) before it goes
   * to a person. An unreachable Relay hands it on after `relayMinutes`.
   */
  relayBusyMinutes: 120,
  /** System-started Relay turns allowed in any 24 hours, across all cases. */
  relayDailyBriefs: 12,
  /** How often a case waiting on a person is checked again. */
  personRecheckMinutes: 15,
  questionChars: 300,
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
  "workflow",
  "job",
  "spec",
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
  workflow: "Workflow",
  job: "Scheduled job",
  spec: "Factory spec",
};

/** How a problem is expected to go away: Code60 handles it, or a person follows a next step. */
const DEBUG_REMEDIES = ["automatic", "guided"] as const;
export type DebugRemedy = (typeof DEBUG_REMEDIES)[number];

const DEBUG_CASE_STATES = ["open", "resolved", "closed"] as const;

/**
 * `automatic`: a repair or Maintenance fixed it. `relay`: it cleared while Relay owned it.
 * `cleared`: a later check passed. `person`: closed by hand.
 */
const DEBUG_RESOLUTIONS = ["automatic", "relay", "cleared", "person"] as const;
export type DebugResolution = (typeof DEBUG_RESOLUTIONS)[number];

export const DEBUG_RESOLUTION_LABELS: Readonly<Record<DebugResolution, string>> = {
  automatic: "Fixed automatically",
  relay: "Fixed by Relay",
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
  /**
   * A floor item: only a person can fix it (a sign-in, an install), so the case skips Relay and
   * goes straight to a person with the step to take. A row with a catalog repair is not one: a
   * missing provider goes to Relay, which may run its pinned install.
   */
  floor?: true;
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
  "providers-installed": { subject: "provider", remedy: "guided", floor: true },
  "providers-authenticated": { subject: "provider", remedy: "guided", floor: true },
  "git-toolchain": { subject: "toolchain", remedy: "guided", floor: true },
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
const DEBUG_AUTONOMY_DOMAINS = ["runs", "sidecars", "disk", "worktrees", "retries"] as const;
export type DebugAutonomyDomain = (typeof DEBUG_AUTONOMY_DOMAINS)[number];

type AutonomyFlag =
  | "autoStopVerifiedOrphans"
  | "autoClearVerifiedLeftoverBlock"
  | "autoHealSidecars"
  | "lowDiskGuard"
  | "autoPruneCleanWorktrees"
  | "autoRetryFailedWork";

export const DEBUG_AUTONOMY: Readonly<
  Record<DebugAutonomyDomain, { label: string; flags: readonly AutonomyFlag[] }>
> = {
  runs: {
    label: "Recover stuck runs",
    flags: ["autoStopVerifiedOrphans", "autoClearVerifiedLeftoverBlock"],
  },
  sidecars: {
    label: "Restart stuck helpers",
    flags: ["autoHealSidecars"],
  },
  disk: {
    label: "Guard low disk",
    flags: ["lowDiskGuard"],
  },
  worktrees: {
    label: "Remove clean worktrees",
    flags: ["autoPruneCleanWorktrees"],
  },
  retries: {
    label: "Retry failed work",
    flags: ["autoRetryFailedWork"],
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
  "rerun-job",
  "requeue-spec",
  "install-provider",
] as const;
export type DebugRepairId = (typeof DEBUG_REPAIR_IDS)[number];

interface DebugRepairDefinition {
  label: string;
  /**
   * The one Heartbeat action the repair runs, in maintain mode. A repair without one starts the
   * failed work again through the part of Code60 that owns it.
   */
  actionId?: HeartbeatActionId;
  /** The autonomy domain that must be on; none when the action only reconciles or cleans. */
  domain?: DebugAutonomyDomain;
  /**
   * `relay`: the repair spends provider budget or changes what is installed, so the Supervisor
   * never starts it. Relay runs it at its step, or a person does, and only once for a case.
   */
  rung?: "relay";
}

/**
 * Grade A repairs (design section 4): each loses nothing and is what Maintenance already does on
 * its schedule, run now for one case and followed by a check. The exceptions are `rerun-job` and
 * `requeue-spec`, which start work again and so wait for Relay and for their switch.
 * `requeue-spec` does what a person's Back to Ready and Add to Factory queue do for a spec in
 * Needs attention: it queues the spec again at the revision a person approved, with no new
 * approval, and the build counts toward the spec's limit (KB-SUB-001). `install-provider` does
 * what a person's Install in Providers does for a connected provider whose executable is missing:
 * it installs the catalog release pinned in policy, and never signs in (SEC-4.2.1).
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
  "rerun-job": { label: "Run the job again", domain: "retries", rung: "relay" },
  "requeue-spec": { label: "Queue the spec again", domain: "retries", rung: "relay" },
  "install-provider": { label: "Install the provider", domain: "retries", rung: "relay" },
};

/** Failures of a job that started and then went wrong. A job that could not start has none. */
const RERUN_EVENTS: ReadonlySet<DebugEventCode> = new Set([
  "job_failed",
  "job_timed_out",
  "job_interrupted",
]);

/**
 * Health Check rows with a repair. Low disk space has none: the low disk guard pauses new
 * scheduled work but frees no space, so a person follows the runbook instead. Memory has one only
 * while its sidecar does not answer, which is the one state a restart can change. A connected
 * provider whose executable is missing (an error) gets the pinned catalog install; a launch command
 * that drifted (a warning) has none, since installing cannot change a command a person set.
 */
function healthRepair(
  checkId: HealthCheckId,
  status: "warning" | "error" | "unavailable",
): DebugRepairId | undefined {
  if (checkId === "relay-health") return "heal-relay-and-sidecars";
  if (checkId === "memory-health" && status === "unavailable") return "heal-relay-and-sidecars";
  if (checkId === "providers-installed" && status === "error") return "install-provider";
  return undefined;
}

const HEARTBEAT_REPAIRS: Partial<Record<HeartbeatActionId, DebugRepairId>> = {
  "dead-owner-reconcile": "reconcile-dead-runs",
  "stuck-execution-watchdog": "recover-stuck-runs",
  "runtime-self-heal": "heal-relay-and-sidecars",
  "disk-pressure-guard": "guard-low-disk",
  "temp-and-git-hygiene": "clean-temporary-files",
  "clean-worktree-prune": "prune-clean-worktrees",
};

/**
 * Findings that running their action again cannot change: the guard frees no disk space, and a
 * capped restart stays capped. They skip the repair rung.
 */
const UNREPAIRABLE_FINDINGS: ReadonlySet<HeartbeatFindingCode> = new Set([
  "low_disk_warning",
  "sidecar_restart_capped",
]);

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, "Invalid debug target");
const isoInstant = z.iso.datetime();
const summary = z.string().min(1).max(300);

const debugSubjectSchema = z.strictObject({
  kind: z.enum(DEBUG_SUBJECT_KINDS),
  id: token.optional(),
});
export type DebugSubject = z.infer<typeof debugSubjectSchema>;

const linkLabel = z.string().min(1).max(80);
const debugDeepLinkSchema = z.union([
  z.strictObject({
    kind: z.enum(["page", "settings", "relay"]),
    id: z.string().min(1).max(64),
    label: linkLabel,
  }),
  /** A spec on the Specs page, in its project named by stored ID. */
  z.strictObject({ kind: z.literal("spec"), id: z.uuid(), projectId: z.uuid(), label: linkLabel }),
]);
export type DebugDeepLink = z.infer<typeof debugDeepLinkSchema>;

/**
 * Failures reported at the moment they happen, by the part of Code60 that failed. Fixed codes
 * only, so a case never carries a prompt, a path or provider output.
 */
export const DEBUG_EVENT_CODES = [
  "run_failed",
  "run_timed_out",
  "run_interrupted",
  "job_failed",
  "job_timed_out",
  "job_interrupted",
  "job_blocked",
  "workflow_failed",
  "workflow_sign_in",
  /** A Factory spec in Needs attention; settles when the spec leaves that column. */
  "factory_attention",
  /** A Factory build waiting on a question; settles when the question ends. */
  "factory_waiting",
] as const;
export type DebugEventCode = (typeof DEBUG_EVENT_CODES)[number];

/** Event codes only a person can clear, because they need a sign-in. */
export const DEBUG_FLOOR_EVENTS: ReadonlySet<DebugEventCode> = new Set(["workflow_sign_in"]);

/** Who holds an open case now. A case always has exactly one owner. */
const DEBUG_OWNERS = ["supervisor", "relay", "person"] as const;
export type DebugOwner = (typeof DEBUG_OWNERS)[number];

/**
 * Why a case reached a person. Every case a person owns names one, which is how "people last"
 * is checked: a floor item, Relay asking, Relay out of budget for the case or for the day,
 * Relay switched off or unreachable, or the end of the owner chain of a Factory spec's question
 * or stop (its Work Owner, then Relay, then the person).
 */
export const DEBUG_PERSON_REASONS = [
  "floor",
  "relay_asked",
  "relay_budget",
  "relay_off",
  "relay_unavailable",
  "relay_daily_budget",
  "owner_chain",
] as const;
export type DebugPersonReason = (typeof DEBUG_PERSON_REASONS)[number];

export const DEBUG_PERSON_REASON_LABELS: Readonly<Record<DebugPersonReason, string>> = {
  floor: "Only you can do this step",
  relay_asked: "Relay asks",
  relay_budget: "Relay could not fix this",
  relay_off: "Automatic reports to Relay are off",
  relay_unavailable: "Relay could not be reached",
  relay_daily_budget: "Relay reached its daily limit",
  owner_chain: "The Work Owner and Relay did not settle this",
};

/** The one thing that happens next on an open case, and by when. */
const DEBUG_NEXT_ACTIONS = ["repair", "brief_relay", "await_relay", "await_person"] as const;
export type DebugNextAction = (typeof DEBUG_NEXT_ACTIONS)[number];

const debugSymptomSchema = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("event"),
    /** The reporter, e.g. `scheduler` or `workflow:<id>`; it alone can clear the case. */
    origin: z.string().regex(/^[a-z][a-z0-9:-]{0,79}$/),
    code: z.enum(DEBUG_EVENT_CODES),
    summary,
    observedAt: isoInstant,
  }),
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
  trigger: z.enum(["automatic", "relay", "person"]),
  startedAt: isoInstant,
  endedAt: isoInstant,
  /**
   * `refused`: policy switched the action off, or the owner of the work refused it with its
   * reason (a spec that changed after approval). `failed`: the repair itself errored. `started`:
   * the work is running again, and the case clears if it succeeds.
   */
  outcome: z.enum(["resolved", "unresolved", "refused", "failed", "started"]),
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
  /** Set while the case is open: who holds it, and what happens next by when. */
  owner: z.enum(DEBUG_OWNERS).optional(),
  next: z.strictObject({ action: z.enum(DEBUG_NEXT_ACTIONS), by: isoInstant }).optional(),
  /** Only a person can fix this, so it never goes to Relay. */
  floor: z.literal(true).optional(),
  /** Relay's part: how often it was briefed, when, and what it last reported. */
  relay: z
    .strictObject({
      briefs: z.number().int().min(0).max(DEBUG_LIMITS.relayBriefs),
      briefedAt: isoInstant.optional(),
      /** When a person last handed the case to Relay; from then on only Relay's limits return it. */
      handedAt: isoInstant.optional(),
      note: z.string().min(1).max(DEBUG_LIMITS.questionChars).optional(),
    })
    .optional(),
  /** The one question for a person, written by Relay or by the Supervisor for a floor item. */
  question: z
    .strictObject({
      text: z.string().min(1).max(DEBUG_LIMITS.questionChars),
      reason: z.enum(DEBUG_PERSON_REASONS),
      askedAt: isoInstant,
    })
    .optional(),
  openedAt: isoInstant,
  updatedAt: isoInstant,
  resolvedAt: isoInstant.optional(),
});
export type DebugCase = z.infer<typeof debugCaseSchema>;

export const debugPersistedStateSchema = z.strictObject({
  format: z.literal(DEBUG_STATE_FORMAT),
  revision: z.number().int().min(0),
  lastHeartbeatRunId: z.uuid().nullable(),
  /** Whether the Supervisor may start a Relay turn for a case it could not repair. */
  relayEscalation: z.boolean(),
  /** Workflow questions can start assistant turns independently of Debugger reports. */
  workflowQuestions: z.boolean(),
  /** When system-started Relay turns were delivered, newest first, for the daily limit. */
  relayBriefs: z.array(isoInstant).max(DEBUG_LIMITS.relayDailyBriefs),
  cases: z.array(debugCaseSchema).max(DEBUG_LIMITS.openCases + DEBUG_LIMITS.history),
});
export type DebugPersistedState = z.infer<typeof debugPersistedStateSchema>;

/**
 * Through format 7 one default-on switch covered both reports and workflow questions.
 * Keep the workflow preference, but never infer consent to reports from that old default.
 */
export function parseDebugState(raw: unknown): DebugPersistedState {
  const format = raw && typeof raw === "object" ? (raw as { format?: unknown }).format : undefined;
  if (typeof format === "number" && format > DEBUG_STATE_FORMAT)
    throw new Error(
      `A newer version of Code60 wrote Debugger state format ${format}. This version reads up to format ${DEBUG_STATE_FORMAT}. Update Code60 to read it.`,
    );
  if (format === 1) {
    return debugPersistedStateSchema.parse({
      ...(raw as object),
      format: DEBUG_STATE_FORMAT,
      relayEscalation: false,
      workflowQuestions: true,
      relayBriefs: [],
    });
  }
  if (typeof format === "number" && Number.isInteger(format) && format >= 2 && format <= 7) {
    return debugPersistedStateSchema.parse({
      ...(raw as object),
      format: DEBUG_STATE_FORMAT,
      workflowQuestions: (raw as { relayEscalation?: unknown }).relayEscalation,
      relayEscalation: false,
    });
  }
  return debugPersistedStateSchema.parse(raw);
}

/** The repair that fits a case's latest symptom, if any. */
export function debugRepairFor(item: Pick<DebugCase, "symptoms">): DebugRepairId | undefined {
  const latest = item.symptoms[0];
  if (!latest) return undefined;
  if (latest.source === "event") {
    if (latest.code === "factory_attention") return "requeue-spec";
    return RERUN_EVENTS.has(latest.code) ? "rerun-job" : undefined;
  }
  if (latest.source === "health-check") return healthRepair(latest.checkId, latest.status);
  if (UNREPAIRABLE_FINDINGS.has(latest.code)) return undefined;
  // A stop that was tried and refused (reported as an error) is refused again on every retry.
  if (latest.code === "orphan_agent_unverified" && latest.severity === "error") return undefined;
  return HEARTBEAT_REPAIRS[latest.actionId];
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
  // A repair that spends provider budget needs its switch read as on: unknown counts as off.
  const off = autonomy ? !autonomy[domain ?? "runs"] : DEBUG_REPAIRS[repairId].rung === "relay";
  if (domain && off) {
    return {
      available: false,
      repairId,
      reason: `Turn on ${DEBUG_AUTONOMY[domain].label} to let Code60 repair this.`,
    };
  }
  // A refused attempt changed nothing, so it does not use up the one try for this failure.
  if (
    DEBUG_REPAIRS[repairId].rung === "relay" &&
    item.attempts?.some((attempt) => attempt.outcome !== "refused")
  ) {
    return {
      available: false,
      repairId,
      reason: "Code60 already tried this once for this failure.",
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
  fixedByRelay: number;
  clearedOnRecheck: number;
  closedByPerson: number;
  /** Open cases by owner: the ladder at a glance. */
  owners: Record<DebugOwner, number>;
  /** Share of resolved cases Code60 or Relay fixed, or null before anything resolved. */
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
  /** Whether cases Code60 cannot repair are handed to Relay. */
  relayEscalation: boolean;
  workflowQuestions: boolean;
  /** Whether Relay can take a brief right now. */
  relayReady: boolean;
  /** Set by `open`: the case the Debug action should show. */
  focusCaseId?: string;
}

export const debugRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("snapshot") }),
  z.strictObject({ action: z.literal("diagnose") }),
  z.strictObject({ action: z.literal("recheck"), caseId: z.uuid() }),
  z.strictObject({ action: z.literal("close"), caseId: z.uuid() }),
  z.strictObject({ action: z.literal("repair"), caseId: z.uuid() }),
  /** Ask Relay: hand an open case to Relay now, whatever rung it is on. */
  z.strictObject({ action: z.literal("escalate"), caseId: z.uuid() }),
  z.strictObject({ action: z.literal("escalation"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("workflowQuestions"), enabled: z.boolean() }),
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
