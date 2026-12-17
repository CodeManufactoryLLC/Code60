import { TRAJECTORY, type TrajectoryStage } from "../spec-trajectory.js";

/** The cards in one row of the board: the stages a person writes, then the ones the Factory builds. */
export const LINE_ROW_LENGTH = 5;

/**
 * Where a stage's card sits in the line's board: its grid column and row. Writing the spec
 * (Intent to Ready) is the first row and building it (Queued to Done) the second, each read left
 * to right.
 */
export const linePlace = (stage: TrajectoryStage): { column: number; row: number } => {
  const index = TRAJECTORY.findIndex((entry) => entry.id === stage);
  return { column: (index % LINE_ROW_LENGTH) + 1, row: Math.floor(index / LINE_ROW_LENGTH) + 1 };
};
