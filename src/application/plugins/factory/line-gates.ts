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
  systemActor,
} from "../../../bridge/index.js";
import type { PluginHostPorts } from "../ports.js";
import type { HostSpecs } from "../specs/host.js";
import { specStore } from "../specs/store.js";
import { projectTaskStore } from "../tasks/store.js";
import type { HostFactory } from "./host.js";
import {
  factoryLineStore,
  heldAsks,
  type LineAsk,
  type LineSpec,
  lineCounts,
  lineSpecs,
} from "./line.js";

/**
 * A gate's request to write a spec's next step, as data: the spec at `revision`, asked by the
 * gate of `stage`. It is still wanted while that gate is the system's and the spec is unchanged
 * (`FactoryLineGates.current`), which the Work Owner's mailbox asks again before its turn.
 */
export interface SpecStepAsk {
  /** The spec's project folder. */
  project: string;
  specId: string;
  stage: FactoryLineStage;
  revision: number;
}

/**
 * Has the spec's Work Owner write one step of it, as an automatic message, delivered after its
 * current turn and never shown as a person's message; the request is dropped once
 * `FactoryLineGates.current` says it is no longer wanted. Resolves true once the request was
 * posted for the Work Owner, false when it was not (the gate then asks again at its next period).
 */
export type SpecStepWriter = (request: SpecStepAsk & { text: string }) => Promise<boolean>;

/** The stages a system gate pulls into by writing, approving or queueing a spec. */
const SPEC_GATES = ["requirements", "design", "plan", "ready", "factory-queued"] as const;

/** The gates that may have the Work Owner write a step, as the Factory page names them. */
const WRITING_GATES: Partial<Record<FactoryLineStage, string>> = {
  requirements: "Requirements",
  design: "Design",
  plan: "Plan",
  ready: "Ready",
};

/**
 * The system's gates on the stages a spec is written, approved and queued in: each
 * gate a person set to the system takes, once its minutes have passed and while its stage is under
 * its backpressure limit, the step play takes on the spec in the stage before it that waited
 * longest: the spec's Work Owner writes the next step, the spec is approved once all four are written, or a Ready
 * spec joins its Factory's queue. Only open projects' specs are pulled. The Factory's own stages
 * are gated in its host.
 */
export class FactoryLineGates {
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
    const { settings, pulledAt, asked } = line.read();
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
      const pulled = await this.take(stage, spec, projectId, epoch, asked);
      if (!pulled) continue;
      await ports.write(epoch, async () => line.pulled(stage, now));
      return;
    }
  }

  /**
   * Takes play's step on `spec` toward `stage`; true when it was taken. A spec whose Work Owner was
   * already asked to write a step of it is not asked about again while it stays at that revision:
   * the Work Owner is still writing, declined or made no change. Only a change to the spec (the
   * Work Owner's step, or a person's edit) lets the gate ask again. The record is saved, so a
   * restart does not ask again.
   */
  private async take(
    stage: FactoryLineStage,
    spec: LineSpec,
    projectId: string,
    epoch: number,
    asked: readonly LineAsk[],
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
      await this.hosts.specs.approve(
        { ...identity, id: full.id, revision: full.revision },
        systemActor("line"),
      );
      return true;
    }
    const writer = this.hosts.writer();
    const gate = WRITING_GATES[stage];
    const held = asked.some((ask) => ask.specId === full.id && ask.revision === full.revision);
    if (!writer || !gate || held) return false;
    const taken = await writer({
      project: spec.project,
      specId: full.id,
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
      stage,
      revision: full.revision,
    });
    if (!taken) return false;
    const { ports } = this.hosts;
    await ports.write(epoch, async () => {
      const store = ports.storage();
      const ask = { project: spec.project, specId: full.id, revision: full.revision, step, stage };
      // Records of specs that changed since have done their work.
      factoryLineStore(store).asked(
        { ...ask, at: ports.now() },
        (earlier) => heldAsks(store, [earlier]).length > 0,
      );
    });
    return true;
  }

  /**
   * Whether a gate's request to write a spec's step is still wanted, read again from the database
   * when the Work Owner is about to get it: the stage's gate is still the system's, and the spec is
   * at the revision it was asked at with a step left to write. Writing the step, or a person's
   * edit, changes the revision.
   */
  current(ask: Omit<SpecStepAsk, "stage"> & { stage: string }): boolean {
    const stage = ask.stage as FactoryLineStage;
    if (!Object.hasOwn(WRITING_GATES, stage)) return false;
    try {
      const storage = this.hosts.ports.storage();
      if (factoryLineStore(storage).read().settings[stage].control !== "system") return false;
      const spec = specStore(storage).get(ask.project, ask.specId);
      return spec.revision === ask.revision && lineStepToWrite(spec.steps) !== undefined;
    } catch {
      // The spec, or the database, is gone.
      return false;
    }
  }
}
