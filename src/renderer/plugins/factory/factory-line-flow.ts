import type { ProjectTaskStatus } from "../../../bridge/index.js";
import type { IconName } from "../../kit.js";

/** Each stage's icon on its card, one of its own per stage. */
export const LINE_ICONS: Readonly<Record<ProjectTaskStatus, IconName>> = {
  spec: "edit",
  ready: "checkmark--outline",
  "factory-queued": "hourglass",
  "factory-building": "industry",
  "factory-review": "view",
  "factory-deploying": "deploy",
  done: "task--complete",
  "factory-attention": "warning--alt",
  running: "play",
};

/** Where a stage's card sits in the line's flowchart: its grid column and rows. */
export const LINE_PLACES: Readonly<Record<ProjectTaskStatus, { column: number; row: string }>> = {
  spec: { column: 1, row: "1" },
  ready: { column: 1, row: "2" },
  "factory-queued": { column: 1, row: "3" },
  "factory-building": { column: 1, row: "4" },
  "factory-review": { column: 1, row: "5" },
  "factory-deploying": { column: 1, row: "6" },
  done: { column: 1, row: "7" },
  // Building, review and deploying can each stop for a person, so it spans their rows.
  "factory-attention": { column: 2, row: "4 / 7" },
  // A Ready spec run by hand skips the queue and the Factory, and lands in Done.
  running: { column: 3, row: "3 / 7" },
};

/**
 * One arrow of the flowchart. `down` joins two stages of the pipeline, `across` leads from a stage
 * to the middle of Needs attention beside it, turning in the gap between them when they are not
 * level, `left` does the same from a stage to the middle of the stage on its left, `out` leaves a
 * stage to the right and turns down into a stage of another column, and `back` leaves a stage
 * downward and turns left into a stage of the pipeline.
 */
export interface LineEdge {
  from: ProjectTaskStatus;
  to: ProjectTaskStatus;
  kind: "down" | "across" | "left" | "out" | "back";
}

const PIPELINE: readonly ProjectTaskStatus[] = [
  "spec",
  "ready",
  "factory-queued",
  "factory-building",
  "factory-review",
  "factory-deploying",
  "done",
];

/** Every arrow of the flowchart, in drawing order. */
export const LINE_EDGES: readonly LineEdge[] = [
  ...PIPELINE.slice(1).map(
    (to, index): LineEdge => ({ from: PIPELINE[index] ?? "spec", to, kind: "down" }),
  ),
  { from: "factory-building", to: "factory-attention", kind: "across" },
  { from: "factory-review", to: "factory-attention", kind: "across" },
  { from: "factory-deploying", to: "factory-attention", kind: "across" },
  { from: "ready", to: "running", kind: "out" },
  // A run by hand lands in Done, or in Needs attention when it fails or is cancelled.
  { from: "running", to: "done", kind: "back" },
  { from: "running", to: "factory-attention", kind: "left" },
];

/** A card's box, relative to the flowchart. */
export interface LineBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const middle = (low: number, high: number) => Math.round((low + high) / 2);

/** The SVG path of an arrow between two cards. */
export function lineEdgePath(kind: LineEdge["kind"], from: LineBox, to: LineBox): string {
  const fromX = middle(from.left, from.right);
  const fromY = middle(from.top, from.bottom);
  switch (kind) {
    case "down":
      return `M${fromX} ${from.bottom} L${fromX} ${to.top}`;
    case "across": {
      const toY = middle(to.top, to.bottom);
      if (toY === fromY) return `M${from.right} ${fromY} L${to.left} ${toY}`;
      const turn = middle(from.right, to.left);
      return `M${from.right} ${fromY} L${turn} ${fromY} L${turn} ${toY} L${to.left} ${toY}`;
    }
    case "left": {
      const toY = middle(to.top, to.bottom);
      if (toY === fromY) return `M${from.left} ${fromY} L${to.right} ${toY}`;
      const turn = middle(to.right, from.left);
      return `M${from.left} ${fromY} L${turn} ${fromY} L${turn} ${toY} L${to.right} ${toY}`;
    }
    case "out": {
      const toX = middle(to.left, to.right);
      return `M${from.right} ${fromY} L${toX} ${fromY} L${toX} ${to.top}`;
    }
    case "back": {
      const toY = middle(to.top, to.bottom);
      return `M${fromX} ${from.bottom} L${fromX} ${toY} L${to.right} ${toY}`;
    }
  }
}

/**
 * The arrows to draw for the cards as laid out, or none when the cards are stacked in one column,
 * as on a narrow page, where the order alone shows the flow.
 */
export function lineEdges(
  boxes: ReadonlyMap<ProjectTaskStatus, LineBox>,
): { key: string; path: string }[] {
  const first = boxes.get("spec");
  const side = boxes.get("factory-attention");
  if (!first || !side || side.left < first.right) return [];
  return LINE_EDGES.flatMap(({ from, to, kind }) => {
    const source = boxes.get(from);
    const target = boxes.get(to);
    return source && target
      ? [{ key: `${from}-${to}`, path: lineEdgePath(kind, source, target) }]
      : [];
  });
}
