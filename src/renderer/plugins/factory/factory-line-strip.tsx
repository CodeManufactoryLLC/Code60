import { Tag } from "@carbon/react";
import type { LineProgress, LineSegment, SegmentState } from "./factory-line-progress.js";

/** What each state says in a segment's hover text. */
const SEGMENT_STATE_WORDS: Record<SegmentState, string> = {
  done: "Done",
  working: "In progress",
  waiting: "Waiting for a person",
  held: "Waiting for a build",
  failed: "Failed",
  empty: "Not started",
  outdated: "Out of date",
};

/** A segment's hover text: its name and its state in words. */
export function segmentTitle({ name, state }: Pick<LineSegment, "name" | "state">): string {
  return `${name}: ${SEGMENT_STATE_WORDS[state]}`;
}

/** A timed segment's fill as a CSS width, kept between 0% and 100%. */
export function fillWidth(fill: number): string {
  const clamped = Number.isFinite(fill) ? Math.min(1, Math.max(0, fill)) : 0;
  return `${Math.round(clamped * 1000) / 10}%`;
}

/**
 * A spec's progress through its stage: a segment per step in the look of the workflow stages bar,
 * colored by its state, with the progress's caption and badge to its right. Only `working`
 * segments move. A timed segment fills to its `fill`.
 */
export function FactoryLineStrip({ progress }: { progress: LineProgress }) {
  const { segments, caption, badge, label } = progress;
  const done = segments.filter((segment) => segment.state === "done").length;
  return (
    <div className="factory-line-progress">
      <div
        className="factory-line-strip"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={segments.length}
        aria-valuenow={done}
        aria-label={label}
      >
        {segments.map((segment) => (
          <span
            key={segment.key}
            className="factory-line-segment"
            data-state={segment.state}
            data-timed={segment.fill === undefined ? undefined : ""}
            title={segmentTitle(segment)}
          >
            {segment.fill !== undefined && (
              <span
                className="factory-line-segment-fill"
                style={{ inlineSize: fillWidth(segment.fill) }}
              />
            )}
          </span>
        ))}
      </div>
      {caption && <span className="factory-line-caption">{caption}</span>}
      {badge && (
        <Tag size="sm" type="warm-gray" className="factory-line-badge">
          {badge}
        </Tag>
      )}
    </div>
  );
}
