import type { StopReason, ToolKind } from "../agents/index.js";
import type { PermissionRule, PromptTemplates } from "../contracts/index.js";
import type { RunStatus } from "./record-schemas.js";
import type { TurnOutcome } from "./stop-reasons.js";

export type { ModeChange, PermissionRule, SessionState } from "../contracts/index.js";
export type { RunEvent, RunEventBody, RunRecord, RunStatus } from "./record-schemas.js";
export type { StopReason, ToolKind };

export type FinalRunStatus = Extract<
  RunStatus,
  "finished" | "failed" | "cancelled" | "timed_out" | "interrupted"
>;

export const ACTIVE_STATUSES: ReadonlySet<RunStatus> = new Set([
  "queued",
  "running",
  "waiting",
  "idle",
]);

export type Mode = "interactive" | "headless";

export type PermissionPolicy = Partial<Record<ToolKind, PermissionRule>> & {
  default: PermissionRule;
};

/** How a paused run came back: in its restored ACP session, or in a fresh one with a summary. */
export type ResumeResult = { type: "restored" } | { type: "handoff" };

export type RecoveryResult = { type: "restored" } | { type: "handoff-required"; reason: string };

export interface AgentConfig {
  command: readonly [string, ...string[]];
}

export interface Config {
  defaultAgent: string;
  maxParallel: number;
  turnTimeout: string;
  worktreeDir: string | null;
  permissions: PermissionPolicy;
  agents: Readonly<Record<string, AgentConfig>>;
  /** Built-in prompt templates with the user's overrides applied. */
  prompts: Readonly<PromptTemplates>;
  /** Automatic continues a headless run may send after turns that stop at a limit; 0 is off. */
  autoContinue: number;
}

/** A permission request waiting for the user (desktop app only). */
export interface PendingPermission {
  id: string;
  runId: string;
  toolCallId: string;
  title: string;
  kind: ToolKind;
  /** The script of a Code Mode call. Absent for other requests and after a restart. */
  script?: string | undefined;
  /** The person may choose "Allow for this session". Absent when they may not. */
  allowForSession?: true;
}

/** A request a person chose to allow for the rest of the agent session. */
export interface SessionApproval {
  /** Revokes the rule as the permission answer "revoke". */
  id: string;
  title: string;
  kind: ToolKind;
}

/** What the CLI renders for one run. */
export interface RunView {
  /** Only the live physical session can grant this capability. */
  imageSupported?: boolean;
  id: string;
  agent: string;
  status: RunStatus;
  reason?: string;
  turns: number;
  branch: string | null;
  worktree: string;
  lastStopReason?: StopReason;
  /** Actual last completed interactive turn outcome, independent of the idle session status. */
  lastOutcome?: TurnOutcome;
  /** Automatic continue prompts sent after turns that stopped at a limit. */
  autoContinues?: number;
  pending: readonly PendingPermission[];
  /** Requests allowed for this agent session, held in memory only. Absent when there are none. */
  sessionApprovals?: readonly SessionApproval[];
  /** The run is ending and its agent is being stopped. */
  stopping: boolean;
  /** When this run left the batch queue and acquired a slot. Never persisted. */
  admittedAt?: string;
  /** When the turn in progress began. Never persisted. */
  turnStartedAt?: string;
  /** This live turn is cancelling; independent of ending the agent process. Never persisted. */
  cancelling?: boolean;
  sessionState?: import("../contracts/index.js").SessionState;
  modeChanging?: boolean;
  /** A pause was requested and has not completed yet. */
  pausing?: "turnEnd" | "now";
}

export interface RunResult {
  id: string;
  agent: string;
  /** `paused` when the run was shut down while paused; it can still be resumed. */
  status: FinalRunStatus | "paused";
  reason: string | null;
  branch: string | null;
  worktree: string;
  /** Null when the worktree was never created or could not be read. */
  changedFiles: number | null;
  /** Automatic continue prompts sent after turns that stopped at a limit. */
  autoContinues?: number;
}

/** Invalid usage or configuration (exit code 2). */
export class UsageError extends Error {
  override name = "UsageError";
}

/** A command refused to act, for example on an active run (exit code 1). */
export class RefusedError extends Error {
  override name = "RefusedError";
}
