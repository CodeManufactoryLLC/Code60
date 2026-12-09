import type { specPlanWorkflow } from "../../../bridge/index.js";

/**
 * Where a Factory build stands. `waiting` means the workflow wants an answer from a person, which
 * the Factory never gives (SEC-2.3.3). `missing` means no record of the workflow was found.
 */
export type FactoryBuildState =
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled"
  | "missing";

/** Everything a build is started with. The Factory takes each value from its own saved state. */
export interface FactoryBuildStart {
  workflowId: string;
  taskId: string;
  specId: string;
  specRevision: number;
  name: string;
  /** The project's repository root. */
  repository: string;
  baseBranch: string;
  branch: string;
  tasks: ReturnType<typeof specPlanWorkflow>["tasks"];
  autoApprove: boolean;
  /** Minutes of running time before the workflow stops itself (SEC-2.3.4). */
  maxMinutes: number;
}

/**
 * The workflows a Factory builds with (KB-ARCH-019). The gateway provides it once the workflow
 * service exists; until then the Factory starts nothing.
 */
export interface FactoryBuilds {
  /** `busy` when another workflow is using the project's checkout. Throws when it cannot start. */
  start(input: FactoryBuildStart): Promise<"started" | "busy">;
  state(workflowId: string): Promise<FactoryBuildState>;
  cancel(workflowId: string): Promise<void>;
}
