import type {
  Automation,
  AutomationAction,
  AutomationActionDraft,
  AutomationActionType,
  AutomationDiff,
  AutomationTranscript,
  Execution,
  ExecutionArtifact,
  ExecutionReason,
} from "../contracts/index.js";

export class ExecutionRefused extends Error {
  constructor(readonly reason: ExecutionReason) {
    super(reason);
  }
}

/** Preparation failed before any child agent process was launched. */
export class PrelaunchPreparationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

interface LaneRequirement {
  name: string;
  limit: number;
}

export interface ConcurrencySpec {
  lanes: readonly LaneRequirement[];
  resources: readonly string[];
}

export type AbortKind = "user" | "shutdown" | null;

export interface ActionExecutionContext {
  signal: AbortSignal;
  abortKind: () => AbortKind;
  updateArtifact: (updater: (current: ExecutionArtifact) => ExecutionArtifact) => Promise<void>;
  notify: () => void;
}

export interface ActionExecutionOutcome {
  status: "finished" | "failed" | "cancelled" | "timed_out";
  reason: ExecutionReason | null;
  artifact?: (current: ExecutionArtifact) => ExecutionArtifact;
  /** True when execution settled before any agent launch was attempted (in-memory only). */
  neverStarted?: boolean;
}

type RestartReconciliation =
  | { kind: "blocked"; runId?: string | null }
  | { kind: "interrupted"; reason?: ExecutionReason }
  | { kind: "settled"; outcome: ActionExecutionOutcome };

type PromptArtifact = Extract<ExecutionArtifact, { type: "prompt" }>;

interface ActionSummary {
  agent: string;
  repository?: { dev: string; ino: string };
}

export interface ActionHandler {
  readonly type: AutomationActionType;
  concurrency(action: AutomationAction): ConcurrencySpec;
  validate(draft: AutomationActionDraft): Promise<AutomationAction>;
  summarize(action: AutomationAction): ActionSummary;
  prepareClaim(action: AutomationAction, skipped: boolean): PromptArtifact;
  execute(
    automation: Automation,
    execution: Execution,
    ctx: ActionExecutionContext,
  ): Promise<ActionExecutionOutcome>;
  reconcileOnRestart(execution: Execution): Promise<RestartReconciliation>;
  inspect(execution: Execution): Promise<"gone" | "blocked">;
  readEvidence?(
    execution: Execution,
    kind: "transcript" | "diff",
  ): Promise<AutomationTranscript | AutomationDiff>;
}

export class ActionRegistry {
  private readonly handlers = new Map<string, ActionHandler>();

  constructor(handlers: readonly ActionHandler[] = []) {
    for (const handler of handlers) this.register(handler);
  }

  register(handler: ActionHandler): void {
    this.handlers.set(handler.type, handler);
  }

  /** The handler of an action type; none for `workflow`, which only old history rows hold. */
  get(type: Execution["actionType"]): ActionHandler | undefined {
    return this.handlers.get(type);
  }
}
