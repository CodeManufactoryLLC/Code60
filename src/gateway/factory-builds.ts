import {
  type DesktopWorkflows,
  type FactoryBuildState,
  type FactoryBuilds,
  WorkflowCheckoutBusyError,
} from "../application/index.js";

/** How a finished build leaves Code60: the application's push and its one pull request call. */
export interface FactoryDelivery {
  pushFactoryBranch(directory: string, branch: string): Promise<string>;
  openFactoryPullRequest(
    directory: string,
    pull: Parameters<FactoryBuilds["openPullRequest"]>[1],
  ): Promise<{ repository: string; number: number }>;
}

/** Repairs and retries of a Factory build: the defaults of a workflow a person starts. */
const ATTEMPTS = 2;

/**
 * Runs Factory builds as workflows (KB-ARCH-019). Every value comes from the Factory's saved
 * state; the origin marks the record so the engine never waits for a person (SEC-2.3.3).
 */
export function factoryBuilds(
  workflows: Pick<DesktopWorkflows, "startScheduled" | "readScheduledState" | "cancelScheduled">,
  defaultProvider: () => string | null,
  delivery: FactoryDelivery,
): FactoryBuilds {
  return {
    push: (repository, branch) => delivery.pushFactoryBranch(repository, branch),
    openPullRequest: async (repository, pull) => {
      try {
        return { outcome: "done", ...(await delivery.openFactoryPullRequest(repository, pull)) };
      } catch (error) {
        // Fixed words only: a GitHub failure never carries response text (SEC-4.5.7).
        const reason = error instanceof Error ? error.message : "GitHub could not be asked.";
        const unknown = (error as { uncertain?: unknown } | null)?.uncertain === true;
        return { outcome: unknown ? "unknown" : "failed", reason };
      }
    },
    start: async (input) => {
      const provider = defaultProvider();
      if (!provider) throw new Error("Connect a verified provider first.");
      try {
        await workflows.startScheduled({
          workflowId: input.workflowId,
          name: input.name,
          repository: input.repository,
          baseBranch: input.baseBranch,
          branch: input.branch,
          provider,
          tasks: input.tasks,
          repairs: ATTEMPTS,
          retries: ATTEMPTS,
          autoApprove: input.autoApprove,
          workflowTimeoutMinutes: input.maxMinutes,
          origin: {
            kind: "factory",
            taskId: input.taskId,
            specId: input.specId,
            specRevision: input.specRevision,
          },
        });
      } catch (error) {
        if (error instanceof WorkflowCheckoutBusyError) return "busy";
        // Git's own words for a base branch that is not there help nobody.
        if (error instanceof Error && error.message.includes("unknown revision"))
          throw new Error(
            `The base branch ${input.baseBranch} does not exist in this repository. Change it in the Factory's settings.`,
          );
        throw error;
      }
      return "started";
    },
    state: async (workflowId): Promise<FactoryBuildState> => {
      const record = await workflows.readScheduledState(workflowId);
      if (!record) return "missing";
      if (record.state === "preparation_failed") return "failed";
      const status = record.snapshot?.status;
      if (status === "completed" || status === "failed" || status === "cancelled") return status;
      return status === "needs_input" ? "waiting" : "running";
    },
    cancel: async (workflowId) => {
      await workflows.cancelScheduled(workflowId);
    },
  };
}

/** How often the gateway gives each Factory a step. A Factory's own schedule decides starts. */
const FACTORY_TICK_MS = 30_000;

/** Ticks until stopped. A tick that fails is tried again at the next one. */
export function startFactoryLoop(
  tick: () => Promise<void>,
  intervalMs: number = FACTORY_TICK_MS,
): () => void {
  const timer = setInterval(() => {
    void tick().catch(() => {});
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
