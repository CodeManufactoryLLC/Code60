import { z } from "zod";
import { SPEC_STEPS, type SpecStep, type SpecSteps } from "./specs.js";
import type { ProjectTaskStatus } from "./tasks.js";

z.config({ jitless: true });

/**
 * The ten stages of the Factory line, in order: a spec's trajectory. The first four are the spec's
 * steps as it is written; the rest are its task's statuses.
 */
export const FACTORY_LINE_STAGES = [
  "intent",
  "requirements",
  "design",
  "plan",
  "ready",
  "factory-queued",
  "factory-building",
  "factory-review",
  "factory-deploying",
  "done",
] as const satisfies readonly (SpecStep | ProjectTaskStatus)[];
export type FactoryLineStage = (typeof FACTORY_LINE_STAGES)[number];

/** The stage before `stage`, whose specs its gate pulls from; none for Intent. */
export const lineUpstream = (stage: FactoryLineStage): FactoryLineStage | undefined =>
  FACTORY_LINE_STAGES[FACTORY_LINE_STAGES.indexOf(stage) - 1];
/** The stage after `stage`, which play on one of its specs pulls into; none for Done. */
export const lineDownstream = (stage: FactoryLineStage): FactoryLineStage | undefined =>
  FACTORY_LINE_STAGES[FACTORY_LINE_STAGES.indexOf(stage) + 1];

/**
 * The stages whose gate the Factory holds a spec before, after its own work on the stage before is
 * finished: the push and pull request (In review), the merge (Deploying) and calling it done once
 * the merge commit's checks pass (Done).
 */
export const FACTORY_HELD_STAGES = ["factory-review", "factory-deploying", "done"] as const;
export type FactoryHeldStage = (typeof FACTORY_HELD_STAGES)[number];

export const FACTORY_LINE_LIMITS = {
  /** Minutes between two pulls of a system gate. */
  everyMinutes: 1_440,
  /** The most specs a backpressure limit allows in one stage. */
  backpressure: 999,
} as const;

/**
 * Who moves a spec into a stage of the line. `human`: a person, with play on the spec in the stage
 * before. `system`: Code60, one spec every `everyMinutes` minutes, the one that waited longest.
 * With `backpressure` on, the system pulls nothing while the stage holds `limit` specs or more,
 * and a person who pulls past it is warned first. Saved only by a person in the Factory page
 * (SEC-2.4.1).
 */
export const factoryLineGateSchema = z.strictObject({
  control: z.enum(["human", "system"]),
  everyMinutes: z.number().int().min(1).max(FACTORY_LINE_LIMITS.everyMinutes),
  backpressure: z.boolean(),
  limit: z.number().int().min(1).max(FACTORY_LINE_LIMITS.backpressure),
});
export type FactoryLineGate = z.infer<typeof factoryLineGateSchema>;

/** Every stage's gate, for every project's specs on the line. */
export const factoryLineSettingsSchema = z
  .strictObject(
    Object.fromEntries(FACTORY_LINE_STAGES.map((stage) => [stage, factoryLineGateSchema])) as {
      [Stage in FactoryLineStage]: typeof factoryLineGateSchema;
    },
  )
  // A spec enters Intent only when a person makes one.
  .refine((settings) => settings.intent.control === "human", {
    message: "Specs enter Intent only when a person makes one.",
    path: ["intent", "control"],
  });
export type FactoryLineSettings = z.infer<typeof factoryLineSettingsSchema>;

const gate = (control: FactoryLineGate["control"]): FactoryLineGate => ({
  control,
  everyMinutes: 5,
  backpressure: false,
  limit: 5,
});

/**
 * The gates before a person saves any: as the Factory worked before it had gates. A person writes,
 * approves and queues each spec; the Factory builds, reviews and finishes on its own, and merges
 * only where a person turned merging on.
 */
export const FACTORY_LINE_DEFAULTS: FactoryLineSettings = {
  intent: gate("human"),
  requirements: gate("human"),
  design: gate("human"),
  plan: gate("human"),
  ready: gate("human"),
  "factory-queued": gate("human"),
  "factory-building": gate("system"),
  "factory-review": gate("system"),
  "factory-deploying": gate("human"),
  done: gate("system"),
};

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const stageRecord = <Schema extends z.ZodType>(value: Schema) =>
  z.strictObject(
    Object.fromEntries(FACTORY_LINE_STAGES.map((stage) => [stage, value.optional()])) as {
      [Stage in FactoryLineStage]: z.ZodOptional<Schema>;
    },
  );

/** The most gate requests the line keeps a record of; the oldest go first. */
export const FACTORY_GATE_ASKS = 200;

/**
 * A spec that a system gate had the built-in Relay write a step of, still at the revision it was
 * at then: Relay is writing it, declined or made no change. The gate asks about it again only
 * once the spec changes, or a person presses play on it.
 */
export const factoryGateAskSchema = z.strictObject({
  specId: z.string().uuid(),
  revision: counter,
  /** The step Relay was asked to write. */
  step: z.enum(SPEC_STEPS),
  /** The gate that asked: the stage it pulls the spec into. */
  stage: z.enum(FACTORY_LINE_STAGES),
  at: z.string().max(40),
});
export type FactoryGateAsk = z.infer<typeof factoryGateAskSchema>;

/**
 * The line's gates, with how many specs each stage holds now in every known project, when each
 * system gate last pulled, and the specs a gate holds until they change. `revision` is 0 until a
 * person first saves the gates.
 */
export const factoryLineSchema = z.strictObject({
  settings: factoryLineSettingsSchema,
  revision: counter,
  counts: stageRecord(counter),
  pulledAt: stageRecord(z.string().max(40)),
  asked: z.array(factoryGateAskSchema).max(FACTORY_GATE_ASKS),
});
export type FactoryLine = z.infer<typeof factoryLineSchema>;

/** Whether `stage` is at or past its backpressure limit with `count` specs. */
export const lineFull = (gate: FactoryLineGate, count: number): boolean =>
  gate.backpressure && count >= gate.limit;

/** When a system gate may next pull: `everyMinutes` after its last pull, or at once. */
export const lineDueAt = (gate: FactoryLineGate, pulledAt: string | undefined): number => {
  const last = pulledAt ? Date.parse(pulledAt) : Number.NaN;
  return Number.isNaN(last) ? 0 : last + gate.everyMinutes * 60_000;
};

/** Where a spec is on the line. */
export interface FactoryLinePlace {
  stage: FactoryLineStage;
  /** The spec needs attention: its work stopped in this stage and waits for a person. */
  stalled: boolean;
  /** A person started the spec's workflow by hand instead of the Factory. */
  byHand: boolean;
}

/** Where the Factory's work stopped, as a stage of the line. */
const STOPPED_STAGE = {
  build: "factory-building",
  review: "factory-review",
  repair: "factory-review",
  merge: "factory-deploying",
  deploy: "factory-deploying",
} as const satisfies Record<string, FactoryLineStage>;

/** The first step that is not written or is out of date; none once all four stand. */
export const lineStepToWrite = (steps: SpecSteps): SpecStep | undefined =>
  SPEC_STEPS.find((step) => steps[step].status === "empty" || steps[step].outdated === true);

/**
 * The stage a spec is in, from its steps, its task's status and its Factory item. While a draft it
 * is on the first step still to write, or on Plan once all four are written and it waits for
 * approval. A spec that needs attention stays on the stage where its work stopped, marked stalled:
 * where the Factory recorded, else where its pull request shows it got to. A run by hand sits on
 * Building. Steps not read yet place a draft on Intent.
 */
export function factoryLinePlace(
  steps: SpecSteps | undefined,
  status: ProjectTaskStatus | undefined,
  item?:
    | {
        stoppedAt?: keyof typeof STOPPED_STAGE | undefined;
        mergeCommit?: string | undefined;
        pull?: number | undefined;
      }
    | undefined,
): FactoryLinePlace {
  const at = (
    stage: FactoryLineStage,
    flags: Partial<FactoryLinePlace> = {},
  ): FactoryLinePlace => ({
    stage,
    stalled: false,
    byHand: false,
    ...flags,
  });
  switch (status) {
    case undefined:
    case "spec":
      return at(steps ? (lineStepToWrite(steps) ?? "plan") : "intent");
    case "running":
      return at("factory-building", { byHand: true });
    case "factory-attention": {
      const stopped = item?.stoppedAt
        ? STOPPED_STAGE[item.stoppedAt]
        : item?.mergeCommit
          ? "factory-deploying"
          : item?.pull
            ? "factory-review"
            : "factory-building";
      return at(stopped, { stalled: true });
    }
    default:
      return at(status);
  }
}
