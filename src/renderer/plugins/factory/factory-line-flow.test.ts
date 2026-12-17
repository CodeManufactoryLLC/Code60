import { describe, expect, it } from "vitest";
import { TRAJECTORY } from "../spec-trajectory.js";
import { LINE_ROW_LENGTH, linePlace } from "./factory-line-flow.js";

describe("Factory line board", () => {
  it("places writing the spec in the first row and building it in the second", () => {
    expect(LINE_ROW_LENGTH).toBe(5);
    expect(TRAJECTORY.map(({ id }) => [id, linePlace(id).row, linePlace(id).column])).toEqual([
      ["intent", 1, 1],
      ["requirements", 1, 2],
      ["design", 1, 3],
      ["plan", 1, 4],
      ["ready", 1, 5],
      ["factory-queued", 2, 1],
      ["factory-building", 2, 2],
      ["factory-review", 2, 3],
      ["factory-deploying", 2, 4],
      ["done", 2, 5],
    ]);
  });
});
