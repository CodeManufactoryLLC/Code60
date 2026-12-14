import { describe, expect, it } from "vitest";
import type { ProjectTaskStatus } from "../../../bridge/index.js";
import {
  LINE_EDGES,
  LINE_PLACES,
  type LineBox,
  lineEdgePath,
  lineEdges,
} from "./factory-line-flow.js";

const box = (left: number, top: number, right: number, bottom: number): LineBox => ({
  left,
  top,
  right,
  bottom,
});

/** Cards laid out as the wide page places them: the pipeline down column one. */
function laidOut(): Map<ProjectTaskStatus, LineBox> {
  const boxes = new Map<ProjectTaskStatus, LineBox>();
  const pipeline: ProjectTaskStatus[] = [
    "spec",
    "ready",
    "factory-queued",
    "factory-building",
    "factory-review",
    "factory-deploying",
    "done",
  ];
  pipeline.forEach((stage, index) => {
    boxes.set(stage, box(0, index * 100, 400, index * 100 + 60));
  });
  boxes.set("factory-attention", box(450, 300, 650, 560));
  boxes.set("running", box(700, 200, 900, 560));
  return boxes;
}

describe("Factory line flowchart", () => {
  it("places every stage, the pipeline in the first column", () => {
    expect(Object.keys(LINE_PLACES)).toHaveLength(9);
    expect(LINE_PLACES.spec).toEqual({ column: 1, row: "1" });
    expect(LINE_PLACES.done).toEqual({ column: 1, row: "7" });
    expect(LINE_PLACES["factory-attention"].column).toBe(2);
    expect(LINE_PLACES.running.column).toBe(3);
  });

  it("joins the pipeline, leads four stages to Needs attention, and routes Running", () => {
    expect(LINE_EDGES.map((edge) => `${edge.from}>${edge.to}:${edge.kind}`)).toEqual([
      "spec>ready:down",
      "ready>factory-queued:down",
      "factory-queued>factory-building:down",
      "factory-building>factory-review:down",
      "factory-review>factory-deploying:down",
      "factory-deploying>done:down",
      "factory-building>factory-attention:across",
      "factory-review>factory-attention:across",
      "factory-deploying>factory-attention:across",
      "ready>running:out",
      "running>done:back",
      "running>factory-attention:left",
    ]);
  });

  it("draws each kind of arrow between the cards' edges", () => {
    const from = box(0, 0, 400, 60);
    expect(lineEdgePath("down", from, box(0, 100, 400, 160))).toBe("M200 60 L200 100");
    expect(lineEdgePath("across", from, box(450, 0, 650, 60))).toBe("M400 30 L450 30");
    // Not level with Needs attention, the arrow turns in the gap and meets its middle.
    expect(lineEdgePath("across", from, box(450, 0, 650, 200))).toBe(
      "M400 30 L425 30 L425 100 L450 100",
    );
    expect(lineEdgePath("out", from, box(700, 100, 900, 300))).toBe("M400 30 L800 30 L800 100");
    // From Running, leftward into the middle of Needs attention, turning in the gap between them.
    expect(lineEdgePath("left", box(700, 0, 900, 60), box(450, 0, 650, 60))).toBe(
      "M700 30 L650 30",
    );
    expect(lineEdgePath("left", box(700, 0, 900, 60), box(450, 100, 650, 300))).toBe(
      "M700 30 L675 30 L675 200 L650 200",
    );
    expect(lineEdgePath("back", box(700, 0, 900, 300), box(0, 600, 400, 660))).toBe(
      "M800 300 L800 630 L400 630",
    );
  });

  it("draws every arrow for the wide layout and none when the cards are stacked", () => {
    const wide = lineEdges(laidOut());
    expect(wide).toHaveLength(LINE_EDGES.length);
    expect(wide[0]).toEqual({ key: "spec-ready", path: "M200 60 L200 100" });
    // Stacked, Needs attention sits under the pipeline, not beside it.
    const stacked = laidOut();
    stacked.set("factory-attention", box(0, 700, 400, 760));
    expect(lineEdges(stacked)).toEqual([]);
    // Before the cards are measured there is nothing to draw.
    expect(lineEdges(new Map())).toEqual([]);
    // A missing card leaves out only its own arrows.
    const partial = laidOut();
    partial.delete("running");
    expect(lineEdges(partial)).toHaveLength(LINE_EDGES.length - 3);
  });
});
