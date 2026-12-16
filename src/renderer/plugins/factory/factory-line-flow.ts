import { TRAJECTORY, type TrajectoryStage } from "../spec-trajectory.js";

/** The cards in one row of the flowchart: the stages a person writes, then the ones the Factory builds. */
export const LINE_ROW_LENGTH = 5;

/**
 * Where a stage's card sits in the line's flowchart: its grid column and row. Writing the spec
 * (Intent to Ready) is the first row and building it (Queued to Done) the second, each read left
 * to right.
 */
export const linePlace = (stage: TrajectoryStage): { column: number; row: number } => {
  const index = TRAJECTORY.findIndex((entry) => entry.id === stage);
  return { column: (index % LINE_ROW_LENGTH) + 1, row: Math.floor(index / LINE_ROW_LENGTH) + 1 };
};

/**
 * One arrow of the flowchart. `across` joins a stage to the next one in its row, and `wrap` leaves
 * the last stage of a row downward, runs back along the gap between the rows and turns down into
 * the first stage of the next row.
 */
export interface LineEdge {
  from: TrajectoryStage;
  to: TrajectoryStage;
  kind: "across" | "wrap";
}

/** Every arrow of the flowchart, in drawing order: each stage to the one after it. */
export const LINE_EDGES: readonly LineEdge[] = TRAJECTORY.slice(1).map((to, index): LineEdge => {
  const from = TRAJECTORY[index] ?? TRAJECTORY[0];
  return {
    from: from.id,
    to: to.id,
    kind: linePlace(from.id).row === linePlace(to.id).row ? "across" : "wrap",
  };
});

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
  switch (kind) {
    case "across": {
      const fromY = middle(from.top, from.bottom);
      const toY = middle(to.top, to.bottom);
      if (toY === fromY) return `M${from.right} ${fromY} L${to.left} ${toY}`;
      const turn = middle(from.right, to.left);
      return `M${from.right} ${fromY} L${turn} ${fromY} L${turn} ${toY} L${to.left} ${toY}`;
    }
    case "wrap": {
      const fromX = middle(from.left, from.right);
      const toX = middle(to.left, to.right);
      const turn = middle(from.bottom, to.top);
      return `M${fromX} ${from.bottom} L${fromX} ${turn} L${toX} ${turn} L${toX} ${to.top}`;
    }
  }
}

/**
 * The arrows to draw for the cards as laid out, or none when the cards are stacked in one column,
 * as on a narrow page, where the order alone shows the flow.
 */
export function lineEdges(
  boxes: ReadonlyMap<TrajectoryStage, LineBox>,
): { key: string; path: string }[] {
  const first = boxes.get("intent");
  const second = boxes.get("requirements");
  if (!first || !second || second.left < first.right) return [];
  return LINE_EDGES.flatMap(({ from, to, kind }) => {
    const source = boxes.get(from);
    const target = boxes.get(to);
    return source && target
      ? [{ key: `${from}-${to}`, path: lineEdgePath(kind, source, target) }]
      : [];
  });
}
