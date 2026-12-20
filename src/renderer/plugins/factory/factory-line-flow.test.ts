import { describe, expect, it } from "vitest";
import { TRAJECTORY } from "../spec-trajectory.js";
import { LINE_ROW_LENGTH, linePlace } from "./factory-line-flow.js";

describe("Factory line board", () => {
  it("places writing the spec in the first row and building it in the second", () => {
    expect(LINE_ROW_LENGTH).toBe(4);
    expect(TRAJECTORY.map(({ id }) => [id, linePlace(id).row, linePlace(id).column])).toEqual([
      ["intent", 1, 1],
      ["ready", 1, 2],
      ["factory-queued", 1, 3],
      ["factory-building", 1, 4],
      ["factory-review", 2, 1],
      ["factory-deploying", 2, 2],
      ["done", 2, 3],
    ]);
  });
});
