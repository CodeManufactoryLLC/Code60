import {
  canApproveSpec,
  type FactoryLineStage,
  lineDueAt,
  lineFull,
  lineStepToWrite,
  lineUpstream,
  renderSpecGateRequest,
  renderSpecWriteStep,
  SPEC_STEP_LABELS,
  type SpecStep,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import type { HostSpecs } from "../specs/host.js";
import { specStore } from "../specs/store.js";
import { projectTaskStore } from "../tasks/store.js";
import type { HostFactory } from "./host.js";
import { factoryLineStore, type LineSpec, lineCounts, lineSpecs } from "./line.js";

/**
 * Has the built-in Relay write one step of a spec, as an automatic turn of its own: never queued
 * behind other work and never shown as a person's message. `current` is asked again just before
 * Relay gets the request, and the request is dropped once it says the step no longer needs
 * writing. Resolves true once Relay took the request, false when it did not.
 */
export type SpecStepWriter = (request: {
  text: string;
  current: () => boolean;
}) => Promise<boolean>;

/** The stages a system gate pulls into by writing, approving or queueing a spec. */
const SPEC_GATES = ["requirements", "design", "plan", "ready", "factory-queued"] as const;

/** The gates that may have Relay write a step, as the Factory page names them. */
const WRITING_GATES: Partial<Record<FactoryLineStage, string>> = {
  requirements: "Requirements",
  design: "Design",
  plan: "Plan",
  ready: "Ready",
};

/**
 * The system's gates on the stages a spec is written, approved and queued in (SEC-2.3.10): each
 * gate a person set to the system takes, once its minutes have passed and while its stage is under
 * its backpressure limit, the step play takes on the spec in the stage before it that waited
 * longest: Relay writes the next step, the spec is approved once all four are written, or a Ready
 * spec joins its Factory's queue. Only open projects' specs are pulled. The Factory's own stages
 * are gated in its host.
 */
export class FactoryLineGates {
  /**
   * The spec revision each spec was at when Relay last took a request to write one of its steps;
   * memory only. A spec is not asked about again while it stays at that revision: Relay is still
   * writing, declined or made no change, and only a change to the spec (Relay's step, or a
   * person's edit) lets the gate ask again.
   */
  private readonly asked = new Map<string, number>();
  private running = false;

  constructor(
    private readonly hosts: {
      ports: PluginHostPorts;
      factory: Pick<HostFactory, "queue">;
      specs: Pick<HostSpecs, "approve">;
      writer: () => SpecStepWriter | undefined;
    },
  ) {}

  async step(loaded: readonly string[], epoch: number | undefined): Promise<void> {
    // Every step is a write, which needs the database the tick was given.
    if (this.running || epoch === undefined) return;
    this.running = true;
    try {
      for (const stage of SPEC_GATES)
        try {
          await this.pull(stage, loaded, epoch);
        } catch {
          // The next tick reads the saved state again.
        }
    } finally {
      this.running = false;
    }
  }

  private async pull(
    stage: (typeof SPEC_GATES)[number],
    loaded: readonly string[],
    epoch: number,
  ): Promise<void> {
    const { ports } = this.hosts;
    let storage: ReturnType<PluginHostPorts["storage"]>;
    try {
      storage = ports.storage();
    } catch {
      // No database is connected.
      return;
    }
    const line = factoryLineStore(storage);
    const { settings, pulledAt } = line.read();
    const gate = settings[stage];
    const now = ports.now();
    if (gate.control !== "system" || lineDueAt(gate, pulledAt[stage]) > Date.parse(now)) return;
    const known = ports.knownProjects();
    const all = lineSpecs(
      storage,
      known.map(({ path }) => path),
    );
    if (lineFull(gate, lineCounts(all)[stage] ?? 0)) return;
    const from = lineUpstream(stage);
    const waiting = all
      .filter((spec) => spec.stage === from && loaded.includes(spec.project))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    for (const spec of waiting) {
      const projectId = known.find(({ path }) => path === spec.project)?.id;
      if (!projectId) continue;
      const pulled = await this.take(stage, spec, projectId, epoch);
      if (!pulled) continue;
      await ports.write(epoch, async () => line.pulled(stage, now));
      return;
    }
  }

  /** Takes play's step on `spec` toward `stage`; true when it was taken. */
  private async take(
    stage: FactoryLineStage,
    spec: LineSpec,
    projectId: string,
    epoch: number,
  ): Promise<boolean> {
    const storage = this.hosts.ports.storage();
    const identity = { databaseEpoch: epoch, projectId };
    if (stage === "factory-queued") {
      const task = projectTaskStore(storage)
        .projectTasks(spec.project)
        .find((entry) => entry.id === spec.taskId);
      if (!task) return false;
      await this.hosts.factory.queue(
        { ...identity, taskId: task.id, revision: task.revision },
        "line",
      );
      return true;
    }
    const full = specStore(storage).get(spec.project, spec.specId);
    const step = lineStepToWrite(full.steps);
    if (!step) {
      if (stage !== "ready" || !canApproveSpec(full.steps)) return false;
      await this.hosts.specs.approve({ ...identity, id: full.id, revision: full.revision });
      return true;
    }
    const writer = this.hosts.writer();
    const gate = WRITING_GATES[stage];
    if (!writer || !gate || this.asked.get(full.id) === full.revision) return false;
    const taken = await writer({
      text: renderSpecGateRequest({
        gate,
        project: spec.project,
        specId: full.id,
        request: renderSpecWriteStep({
          specId: full.id,
          title: full.title,
          step: SPEC_STEP_LABELS[step].toLowerCase(),
          contextItems: full.context.length,
        }),
      }),
      current: () => this.stillToWrite(stage, spec.project, full.id, step),
    });
    if (!taken) return false;
    this.asked.set(full.id, full.revision);
    return true;
  }

  /**
   * Whether `step` is still the spec's next step to write and the gate is still the system's, read
   * again from the database when Relay is about to get the request.
   */
  private stillToWrite(
    stage: FactoryLineStage,
    project: string,
    specId: string,
    step: SpecStep,
  ): boolean {
    try {
      const storage = this.hosts.ports.storage();
      if (factoryLineStore(storage).read().settings[stage].control !== "system") return false;
      return lineStepToWrite(specStore(storage).get(project, specId).steps) === step;
    } catch {
      // The spec, or the database, is gone.
      return false;
    }
  }
}
