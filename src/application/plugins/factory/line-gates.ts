import {
  canApproveSpec,
  type FactoryLineStage,
  lineDueAt,
  lineFull,
  lineStepToWrite,
  lineUpstream,
  renderSpecWriteStep,
  SPEC_STEP_LABELS,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import type { HostSpecs } from "../specs/host.js";
import { specStore } from "../specs/store.js";
import { projectTaskStore } from "../tasks/store.js";
import type { HostFactory } from "./host.js";
import { factoryLineStore, type LineSpec, lineCounts, lineSpecs } from "./line.js";

/**
 * Has Relay write one step of a spec, with the request play sends from the Specs page. Resolves
 * once Relay took it, or rejects when Relay cannot be told.
 */
export type SpecStepWriter = (project: string, specId: string, text: string) => Promise<void>;

/** The stages a system gate pulls into by writing, approving or queueing a spec. */
const SPEC_GATES = ["requirements", "design", "plan", "ready", "factory-queued"] as const;

/** How long a step Relay was asked to write waits before it is asked again. */
const WRITE_AGAIN_MS = 30 * 60_000;

/**
 * The system's gates on the stages a spec is written, approved and queued in (SEC-2.3.10): each
 * gate a person set to the system takes, once its minutes have passed and while its stage is under
 * its backpressure limit, the step play takes on the spec in the stage before it that waited
 * longest: Relay writes the next step, the spec is approved once all four are written, or a Ready
 * spec joins its Factory's queue. Only open projects' specs are pulled. The Factory's own stages
 * are gated in its host.
 */
export class FactoryLineGates {
  /** Steps Relay was asked to write, by spec and step, and when; memory only. */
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
    const key = `${spec.specId}\n${step}`;
    const at = Date.parse(this.hosts.ports.now());
    if (!writer || at - (this.asked.get(key) ?? Number.NEGATIVE_INFINITY) < WRITE_AGAIN_MS)
      return false;
    await writer(
      spec.project,
      spec.specId,
      renderSpecWriteStep({
        specId: full.id,
        title: full.title,
        step: SPEC_STEP_LABELS[step].toLowerCase(),
        contextItems: full.context.length,
      }),
    );
    this.asked.set(key, at);
    return true;
  }
}
