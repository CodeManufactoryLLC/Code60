import {
  FACTORY_LINE_LIMITS,
  type FactoryGateAsk,
  type FactoryLine,
  type FactoryLineGate,
  type FactoryLineStage,
  lineDownstream,
  SPEC_STEP_LABELS,
} from "../../../bridge/index.js";
import { trajectoryName } from "../spec-trajectory.js";
import type { LineRow } from "./factory-line.js";

/** A gate in a few words: who moves specs into its stage. */
export const gateWords = (gate: Pick<FactoryLineGate, "control">): string =>
  gate.control === "human" ? "Human-controlled gate" : "System-controlled gate";

/** The gate button's name: who controls it and the stage it opens the settings of. */
export const gateLabel = (stage: FactoryLineStage, gate: FactoryLineGate): string =>
  `${gateWords(gate)} into ${trajectoryName(stage)}: settings`;

/**
 * How many specs a stage holds, in parentheses after its name: with its backpressure limit after a
 * slash while backpressure is on, as in (5/7).
 */
export const lineCountText = (count: number, gate: FactoryLineGate | undefined): string =>
  gate?.backpressure ? `(${count}/${gate.limit})` : `(${count})`;

/** True when one more spec would take a stage past its backpressure limit. */
export const lineAtLimit = (gate: FactoryLineGate | undefined, count: number): boolean =>
  !!gate?.backpressure && count >= gate.limit;

/**
 * The stage play on a spec pulls it into, or none when play leaves it where it is: writing the
 * plan (the spec then waits on Plan for approval) and continuing a spec that needs attention.
 */
export function playTarget(row: Pick<LineRow, "advance"> & { stage: FactoryLineStage }) {
  const action = row.advance?.action;
  if (!action || action.kind === "continue") return undefined;
  if (action.kind === "release") return action.stage;
  if (action.kind === "write" && action.step === "plan") return undefined;
  return lineDownstream(row.stage);
}

/**
 * What a card says while a system gate holds its spec: the gate asked the spec's Work Owner to
 * write a step, and the spec has not changed since. `title` is its hover text.
 */
export function gateAskWords(ask: Pick<FactoryGateAsk, "stage" | "step">): {
  text: string;
  title: string;
} {
  const step = SPEC_STEP_LABELS[ask.step].toLowerCase();
  return {
    text: "Waits for a change",
    title: `The ${trajectoryName(ask.stage)} gate asked the spec's Work Owner to write the ${step}, and the spec has not changed since. The gate asks again once the spec changes. Press play to ask the Work Owner now.`,
  };
}

/** What the backpressure warning says before a person pulls past a stage's limit. */
export function backpressureWarning(stage: FactoryLineStage, count: number, limit: number): string {
  const name = trajectoryName(stage);
  return `${name} holds ${count} of its backpressure limit of ${limit}. Pulling another spec in exceeds it.`;
}

/** The gate settings dialog's fields, numbers as typed. */
export interface GateDraft {
  control: FactoryLineGate["control"];
  everyMinutes: string;
  backpressure: boolean;
  limit: string;
}

export const gateDraft = (gate: FactoryLineGate): GateDraft => ({
  control: gate.control,
  everyMinutes: String(gate.everyMinutes),
  backpressure: gate.backpressure,
  limit: String(gate.limit),
});

const whole = (text: string, max: number): number | undefined => {
  const value = Number(text.trim());
  return Number.isInteger(value) && value >= 1 && value <= max ? value : undefined;
};

/**
 * The gate a draft saves, or the field that is wrong and why. A number only counts while it is in
 * use: the minutes while the system controls the gate, the limit while backpressure is on; one not
 * in use keeps its saved value.
 */
export function parseGateDraft(
  draft: GateDraft,
  saved: FactoryLineGate,
): { gate: FactoryLineGate } | { field: "everyMinutes" | "limit"; message: string } {
  const minutes = whole(draft.everyMinutes, FACTORY_LINE_LIMITS.everyMinutes);
  if (draft.control === "system" && minutes === undefined)
    return {
      field: "everyMinutes",
      message: `Enter a whole number of minutes from 1 to ${FACTORY_LINE_LIMITS.everyMinutes}.`,
    };
  const limit = whole(draft.limit, FACTORY_LINE_LIMITS.backpressure);
  if (draft.backpressure && limit === undefined)
    return {
      field: "limit",
      message: `Enter a whole number from 1 to ${FACTORY_LINE_LIMITS.backpressure}.`,
    };
  return {
    gate: {
      control: draft.control,
      everyMinutes: minutes ?? saved.everyMinutes,
      backpressure: draft.backpressure,
      limit: limit ?? saved.limit,
    },
  };
}

/** What the line read of its gates holds; absent until read. */
export type LineGates = Pick<FactoryLine, "settings" | "revision" | "pulledAt">;
