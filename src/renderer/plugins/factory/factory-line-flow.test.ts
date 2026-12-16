import { describe, expect, it } from "vitest";
import { TRAJECTORY, type TrajectoryStage } from "../spec-trajectory.js";
import {
  LINE_EDGES,
  LINE_ROW_LENGTH,
  type LineBox,
  lineEdgePath,
  lineEdges,
  linePlace,
} from "./factory-line-flow.js";

const box = (left: number, top: number, right: number, bottom: number): LineBox => ({
  left,
  top,
  right,
  bottom,
});

/** Cards laid out as the wide page places them: two rows of five, 200 wide and 50 apart. */
function laidOut(): Map<TrajectoryStage, LineBox> {
  const boxes = new Map<TrajectoryStage, LineBox>();
  for (const { id } of TRAJECTORY) {
    const { column, row } = linePlace(id);
    const left = (column - 1) * 250;
    const top = (row - 1) * 200;
    boxes.set(id, box(left, top, left + 200, top + 100));
  }
  return boxes;
}

describe("Factory line flowchart", () => {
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

  it("joins each stage to the next, wrapping from Ready down to Queued", () => {
    expect(LINE_EDGES).toHaveLength(TRAJECTORY.length - 1);
    expect(LINE_EDGES.filter((edge) => edge.kind === "wrap")).toEqual([
      { from: "ready", to: "factory-queued", kind: "wrap" },
    ]);
    expect(LINE_EDGES[0]).toEqual({ from: "intent", to: "requirements", kind: "across" });
    expect(LINE_EDGES.at(-1)).toEqual({ from: "factory-deploying", to: "done", kind: "across" });
  });

  it("draws each kind of arrow between the cards' edges", () => {
    // Level cards: straight across.
    expect(lineEdgePath("across", box(0, 0, 200, 100), box(250, 0, 450, 100))).toBe(
      "M200 50 L250 50",
    );
    // Cards of different heights: the arrow turns in the gap between them.
    expect(lineEdgePath("across", box(0, 0, 200, 100), box(250, 0, 450, 200))).toBe(
      "M200 50 L225 50 L225 100 L250 100",
    );
    // From the end of one row down, back along the gap and into the start of the next.
    expect(lineEdgePath("wrap", box(1000, 0, 1200, 100), box(0, 200, 200, 300))).toBe(
      "M1100 100 L1100 150 L100 150 L100 200",
    );
  });

  it("draws every arrow for the wide layout and none when the cards are stacked", () => {
    const edges = lineEdges(laidOut());
    expect(edges.map((edge) => edge.key)).toEqual(
      LINE_EDGES.map((edge) => `${edge.from}-${edge.to}`),
    );
    expect(edges.find((edge) => edge.key === "ready-factory-queued")?.path).toBe(
      "M1100 100 L1100 150 L100 150 L100 200",
    );
    // Stacked in one column: the order alone shows the flow.
    const stacked = new Map<TrajectoryStage, LineBox>();
    TRAJECTORY.forEach(({ id }, index) => {
      stacked.set(id, box(0, index * 120, 300, index * 120 + 100));
    });
    expect(lineEdges(stacked)).toEqual([]);
    // Cards not measured yet: nothing to draw.
    expect(lineEdges(new Map())).toEqual([]);
    const partial = laidOut();
    partial.delete("done");
    expect(lineEdges(partial)).toHaveLength(LINE_EDGES.length - 1);
  });
});
